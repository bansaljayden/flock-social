import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { flushSync } from 'react-dom';
import { useTheme } from './context/ThemeContext';
// An ES import, not a require() down by the providers: a require marked every
// export of the package used, so GoogleLogin and one-tap shipped with it.
import { GoogleOAuthProvider } from '@react-oauth/google';
import useKeyboardInset from './hooks/useKeyboardInset';
import useScrollBoxKeyboard from './hooks/useScrollBoxKeyboard';
import useSheetDrag from './hooks/useSheetDrag';
import { getCurrentUser, logout, isLoggedIn, getFlocks, getFlock, reconfirmFlock as apiReconfirmFlock, createFlock as apiCreateFlock, getMessages, addReaction, removeReaction, sendMessage as apiSendMessage, searchVenues, searchUsers, getSuggestedUsers, sendFriendRequest, checkVenueClaim, getVenueDetails, getDMConversations, getDMs, sendDM as apiSendDM, getDmVenueVotes, getDmPinnedVenue, markDmRead, BASE_URL, inviteToFlock, acceptFlockInvite, declineFlockInvite, unsendFlockMessage, unsendDm, markFlockRead, markFlockOpened, markDmOpened, getFriends, acceptFriendRequest, declineFriendRequest, getPendingRequests, getOutgoingRequests, getFriendSuggestions, addFriendByCode, getMyFriendCode, findFriendsByPhone, getTrustedContacts, addTrustedContact, updateTrustedContact, deleteTrustedContact, sendEmergencyAlert, cancelEmergencyAlert, shareLocationWithContacts, getUserStats, getCrowdPrediction, getCrowdBatch, getCrowdAlternatives, getWeather, uploadProfileImage, saveProfileImageUrl, removeProfileImage, getBudgetStatus, getBillSplit, getFeaturedEvents, searchEvents, sendAiChat, getWeatherForecast, getAdminAnalytics, getAdminCosts, getVenueProfile, updateVenueProfile, getVenuePromotions, getVenueEvents, getIncomingFlocks, getVenueReviews, getPublicReviews, getPublicPromotions, getPublicEvents, exportMyData, getVenueBusyNow, updateVenueBusyNow, clearVenueBusyNow, getVenueThisWeek, requestVenueVerification, getUserProfile, setPhoneDiscovery, pinDmVenue, unpinDmVenue as apiUnpinDmVenue, pinFlockMessage as apiPinFlockMessage, unpinFlockMessage as apiUnpinFlockMessage, markReachable, isOffline as isDeviceOffline, grantBirdieConsent, withdrawBirdieConsent, userMessage } from './services/api';
// The address book lives behind one service, so nothing in this file has to know which
// platform it is on or which API answers.
import { contactsAvailable, contactsPermissionState, syncContacts } from './services/contacts';
import { cancelFriendRequest, getFriendshipStatus, getFriendByCode } from './services/api';
// A friend's code in every shape it arrives in, the code waiting through a
// sign-in, and the share sheet that carries it. See lib/friendCode.js.
import { friendCodeFrom, friendCodeLink, friendQrText, rememberFriendCode, pendingFriendCode, forgetFriendCode, shareFriendCode } from './lib/friendCode';
// The sheet a friend's /add/ link raises: who the code is for, and one button.
import FriendCodeSheet from './components/FriendCodeSheet';
import { hapticTap, hapticSuccess, hapticLocked, hapticSelection, hapticRefused, hapticAlarm } from './services/haptics';
import { setStatusBarOverDark, screenTopIsNavy } from './services/systemBars';
// Location goes through this shim, never the browser API directly.
import { geolocationAvailable, getCurrentPosition, watchPosition, clearWatch } from './services/geolocation';
import { connectSocket, disconnectSocket, getSocket, joinFlock, leaveFlock, sendMessage as socketSendMessage, startTyping, stopTyping, onNewMessage, onUserTyping, onUserStoppedTyping, emitLocation, stopSharingLocation as socketStopSharing, onLocationUpdate, onMemberStoppedSharing, socketSendDm, onNewDm, dmStartTyping, dmStopTyping, onDmUserTyping, onDmUserStoppedTyping, onDmReactionAdded, onDmReactionRemoved, onDmNewVote, dmShareLocation, dmStopSharingLocation, onDmLocationUpdate, onDmMemberStoppedSharing, dmPinVenue, onDmVenuePinned, onFlockInviteReceived, onFlockInviteResponded, onFriendRequestReceived, onFriendRequestResponded, onBudgetUpdated, onBudgetLocked, onBudgetReminder, onBillCreated, onShareSettled, onShareUnsettled, onBillTally, onBillFullySettled, onBillReminder, onGhostCommitted, onNewVote, onVenueSelected, onFlockReactionAdded, onFlockReactionRemoved, onFlockDeleted, onFlockUpdated, onFlockReconfirmOpened, onFlockReconfirmed, onFlockMemberLeft, onReliabilityUpdated, onFlockMessageUnsent, onDmMessageUnsent, onGuestRsvp, onSafetyAlert, onSafetyAlertCancelled, sendDmAck, sendDmOpen, sendFlockAck, sendFlockOpen, onDmDelivered, onDmOpened, onFlockRead, onFlockPinsChanged, onSocketDisconnect } from './services/socket';
import { syncPushRegistration, readNotificationPermission, pushSetupStatus, onForegroundMessage, onPushNavigate, unregisterPushToken, watchPendingNavigation, safetyIntentIsFor, noteSafetyStandDown, safetyAlarmWasStoodDown, standDownCovers, forgetDeliveredNotifications } from './services/firebase';
import { hasVenueIntent } from './services/venueIntent';
import { resendVerificationEmail, trackPurchaseCompleted, hasRenewableSession, renewSession, primeBootReads, takeBootRead, currentAccount } from './services/api';
// The reasoning, and everything the token has to survive, is in the service.
import { redeemPendingInvite, openJoinedFlock, rememberInvite, storedGuestTokens, pendingInvite } from './services/inviteHandoff';
import { setAvailability, clearAvailability, getMyAvailability, getFriendsAvailability, getSensorCurrent, getSensorHistory, getSensorStatus, getSensorTables, getSensorTableHours, getSensorTableStats, getSensorTableCameraLooks, getSensorTableWaits, getSensorTableIncoming, getSensorTableSettings, checkInManual, getNfcCheckin, getCalendarEvents, createCalendarEvent, deleteCalendarEvent } from './services/api';
import { joinVenueRoom, leaveVenueRoom, joinVenueContentRoom, leaveVenueContentRoom, onVenueSensorUpdate, onVenueCheckin, onSessionRevoked, onSocketError, onAvailabilityUpdated, onBlockedBy, onUnblockedBy, onContentRemoved, onContentRestored } from './services/socket';
import { pullSettings, queueSync, sameAsAccount, latestPull } from './services/userSettings';
import { liftReaders } from './services/flockReaders';
// html5-qrcode is NOT imported here on purpose.
import LoginScreen from './components/auth/LoginScreen';
import SignupScreen from './components/auth/SignupScreen';
// The venue door is behind a link on the consumer login, and the report sheet is behind a
// long-press on somebody else's content.
import ErrorBoundary from './components/ErrorBoundary';
import { isChunkLoadError, CHUNK_ERROR_TITLE, CHUNK_ERROR_BODY } from './components/ErrorBoundary';
// What those two fallbacks say once the boundary has found the site on a newer
// build than this tab, when only a reload brings the screen back.
import { NEWER_BUILD_NOTE } from './lib/staleBuild';
// "Send this to Flock" on the two screen-level crash fallbacks below, the same
// button the app-wide one carries (components/CrashReportButton.js).
import CrashReportButton, { CRASH_REPORT_NOTE, worthReporting } from './components/CrashReportButton';
import EmergencySheet from './components/safety/EmergencySheet';
import { createSosFollowUp } from './services/sosFollowUp';
// deliverExport is NOT imported here.
import { onVenuePhotoError } from './lib/venuePhoto';
// Google's attribution, for the Nest's plan cards (they name their venues).
import { GoogleMapsMark } from './components/ui/GoogleCredit';
import { lsGet, lsSet, lsRemove } from './lib/storage';
import { blankVenueOnboarding, readVenueDraft, saveVenueDraft, VENUE_ONBOARDING_LAST_STEP } from './lib/venueOnboardingDraft';
import { glideFabHome, stopFabGlide } from './lib/fabGlide';
import { AVATAR_EDGE, AVATAR_REFIT_MARKER_KEY, encodeAvatar, dataUrlToBlob, needsAvatarRefit, refitAvatar } from './lib/avatarImage';
// `process.env.REACT_APP_PURCHASES !== 'off'` below is whether this build
// sells Flock Pro at all (off: no purchase surface), and the same test with
// `&& process.env.REACT_APP_PURCHASES !== 'iap'` is whether it sells on the web
// (Stripe, /pro, Roost's billing), which the App Store build (iap) never does.
import { LOCATION_EMIT_MS, withoutFlockPins, withoutPersonPin, withoutStalePins } from './lib/livePins';
// How old the position Birdie is sent is, when it is a device fix.
import { birdieLocationAgeSec } from './lib/birdieLocation';
import { foldSensorReading } from './lib/sensorHistory';
import { freshCrowdReadFor } from './lib/crowdReadInHand';
import { forgetTables, nextIncomingState, nextTablesState, nextWaitsState, rememberTables, startTableCameraLooksReading, startTableHoursReading, startTableIncomingReading, startTableSettingsReading, startTableStatsReading, startTableWaitsReading, startTablesReading, tablesRemembered } from './lib/venueTablesReading';
// Whether the viewer's own Tonight pulse is still on. See lib/pulse.js.
import { livePulse, pulseEndsAt, pulseTapAction, friendsDownLine, mergePlanFriends } from './lib/pulse';
import { socketRefusalToShow } from './lib/socketRefusals';
import { advancePlanHandOffs, planDmSends, planFormReopened, tapPlanHandOff } from './lib/planAsDm';
import { cameraErrorCopy } from './lib/cameraErrorCopy';
// PaywallSheet is NOT imported here; it is fetched, at the lazy block below.
import { trackScreenView, trackLocationError, trackEmailVerified, trackFlockMessageSent, trackDmSent, getEntitlements, getVenueIntelligence, getVenueStrip, getFlockVotes, voteForVenue, clearVenueVote, getBlockedUsers, unblockUser, blockUser, saveFlockVenue, setFlockStatus, setFlockEventTime, getUserCard, getFlockHistory, rerunFlock, getProStatus, confirmProCheckout, confirmVenueCheckout, syncProFromStore } from './services/api';
import { readProReturn, settleProCheckout } from './lib/proReturn';
// One message's reactions, re-read when a second device's tap turns out to have
// been beaten by the first (see addReactionToMessage).
import { getFlockMessageReactions } from './services/api';
import { takeReturnAfterSignIn } from './lib/returnAfterSignIn';
import { readVenueBillingReturn, settleVenueCheckout } from './lib/venueBillingReturn';
// Whether this is the native app, the one answer every surface that sells
// asks. Here it keeps Roost's price off every screen inside the app.
import { isNativeShell } from './lib/nativeShell';
import { DRINK_DEAL_LINE_PROMO, DRINK_EVENT_LINE } from './lib/drinkDeals';
import { parseEventDay, eventPickerBounds } from './lib/venueEvents';
import { PROMO_CUSTOM, PROMO_CUSTOM_MAX, splitPromoChoice, joinPromoChoice } from './lib/promoChoice';
// AnimatePresence is NOT imported here any more. Its last mount in this file
// was the presence wrapper around the venue card on Discover, and that went to
// screens/ExploreScreen.js on 2026-09-13, which imports it for itself.
import { MotionConfig, LazyMotion } from 'framer-motion';
// BirdNote is the shared shape every bird-carrying empty and error state uses
// (bird plus title, body and an optional action, stacked or in a row). From
// the TestFlight build 26 pass: "Birds on empty and error states. Yes. It should be
// everywhere." The old rule that a bird marked genuine-empty ONLY is retired by
// that instruction; what survives is the honesty half of it, which is that the
// bird decorates a state and never relabels one. Error copy still says the load
// failed. WARM_BIRD is imported here; the cobalt BIRDIE is imported by
// screens/VenueDashboard.js, which held the last reading of it in this file.
import { BirdieStill, BirdNote, WARM_BIRD } from './components/ui/BirdieBird';
// The crash screens inside the app carry the same game the root crash net and the 404 do.
import FloppyBird from './components/ui/FloppyBird';
import Icons from './components/ui/Icons';
import MapsChooserHost, { openMapsChooser, closeMapsChooser } from './components/ui/MapsChooser';
import { SessionBootSkeleton, VenueDashboardSkeleton, NestHeroSkeleton, RosterSkeleton, SkeletonBar, SkeletonCircle } from './components/ui/Skeleton';
// The measurement is in the header of the file it moved to.

// The measurement is in the header of the file it moved to.
import { owedOn } from './lib/billShares';
// How a budget answer lands on the status, shared with the chat screen's own
// answer buttons for the reason owedOn is shared: see lib/budgetStatus.js.
import { mergeBudgetUpdate } from './lib/budgetStatus';
import { nestAsksHowItWas } from './lib/planNight';
import { askedMemberIds } from './lib/planAsked';
import { tablePartyForFlockId } from './lib/tableSummaries';
import { nestAsks, nestRows, owesOnBill } from './lib/nestAsks';
// The Nest's own pieces (components/nest/). Module components fed by props,
// mounted as JSX: HomeScreen is called, not mounted, so it cannot hold a hook,
// and a piece that needs one (the day line's clock) keeps it to itself.
import NestDayLine from './components/nest/NestDayLine';
import NestHero from './components/nest/NestHero';
import NestRows from './components/nest/NestRows';
import NestPulse from './components/nest/NestPulse';
import NestComingUp, { NestStillOpen } from './components/nest/NestComingUp';
import NestBirdieSection from './components/nest/NestBirdieSection';
import { BAND_GAP } from './components/nest/nestBand';
import NestDock, { NEST_DOCK_EXTRA, contentBelow } from './components/nest/NestDock';
import { birdieChips, fullChatChips, BUSY_NOW, SPOT_TONIGHT, HEAD_OUT, BILL } from './lib/birdieChips';
import { pickHero, whenLine, shortWhen, alsoLine, comingGroups, stillOpen, showComingLabels, cardTime } from './lib/nestTime';
import { inDayOrder } from './lib/planDay';
import { heroAction, heroFaces, heroNames, heroStatus, placeLine, planChip } from './lib/nestHero';





import NewDmModal from './components/NewDmModal';
import VerifyEmailSheet from './components/VerifyEmailSheet';
// The confirm line as drawn.
import EmailConfirmLineView from './components/EmailConfirmLine';
// The one-sentence bar at the top of the app, which makes room for itself.
import NoticeBar from './components/NoticeBar';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from './components/ui/SupportAddress';
// What a "did not load" sheet adds when the site is on a newer build than
// this tab (see chunkFallback).
import NewerBuildNote from './components/ui/NewerBuildNote';
import { useStableFn } from './components/chat/useStableFn';
import { localeDate, localeDateTime, localeTime } from './lib/localeFormat';
import { asWaiting, canGoWithRequest, dropWaiting, firstMessageOutcome, foldWaiting } from './lib/firstMessage';
import { isTextEntryField, isCoarsePointer } from './lib/textEntry';
import { nextKeyGaps, searchWaitMs } from './lib/searchCadence';
import { formatDistance } from './lib/distance';
import { categorizeVenueTypes } from './lib/categoryGlyph';
import { COMMITTED_FIT_RADIUS_KM } from './lib/fitResults';

/* Module scope, not state: restoring is a layout write on attach and re-rendering the app
   to remember a number would be worse than the problem. */
// The recording build sets this flag (codemagic.yaml, ios-review-recording) and
// the banner stays out of the take; production never sets it and keeps the
// banner, which is the truth a person should see. Nothing else changes: the
// error state, the retry and the fallback venues all still happen.
const REVIEW_HIDE_LOCATION_BANNER = process.env.REACT_APP_REVIEW_HIDE_LOCATION_BANNER === 'true';

const TAB_SCROLL = new Map();
// The engine is fetched by `import('maplibre-gl')` inside MapLibreMapView, so
// it costs a user nothing until a map is built. Its stylesheet was a static
// import on this line, which put it in App.js's chunk GROUP: 69,505 bytes of
// CSS, every byte of it a `.maplibregl-` selector, in a chunk webpack's css
// runtime blocks the group's promise on. `import('./App')` could not resolve
// until a stylesheet for a widget that was not on screen, and for most people
// never would be, had been downloaded and parsed. On venue wifi that is dead
// time in front of a blank app. It is loaded next to the engine now. Both of
// those calls, and the note at them, are in components/map/MapLibreMapView.js
// since 2026-09-13, which is where the map went; this line stays because a
// static import here is what the regression looks like. See
// `__tests__/bundleWeightManifest.test.js`, which fails if it comes back.

// The screen crash boundary catches the rejection and offers "Try again". With
// a single lazy that button could never work: reset re-renders, the payload is
// still rejected, it throws again instantly, and the owner is back on the same
/* The boot path gets the saving and the screens keep their instant open. */
let AddFriends = React.lazy(() => import('./screens/AddFriends'));
let ChatDetail = React.lazy(() => import('./screens/ChatDetail'));
let CreateScreen = React.lazy(() => import('./screens/CreateScreen'));
let DmDetail = React.lazy(() => import('./screens/DmDetail'));
let FlockDetail = React.lazy(() => import('./screens/FlockDetail'));
let PastFlocksScreen = React.lazy(() => import('./screens/PastFlocksScreen'));
let ProfileSettings = React.lazy(() => import('./screens/ProfileSettings'));
let VenueOnboarding = React.lazy(() => import('./screens/VenueOnboarding'));

let CalendarScreen = React.lazy(() => import('./screens/CalendarScreen'));

/* And the messages tab, which followed the Plans tab on the same day and by the same
   argument. */
let ChatListScreen = React.lazy(() => import('./screens/ChatListScreen'));

/* And the discover tab, the last screen in this file to move out and the one with the
   strongest case against a lazy, which turns out not to hold. */
let exploreChunkRejected = false;
const loadExploreScreen = () => import('./screens/ExploreScreen')
  .catch((err) => {
    exploreChunkRejected = true;
    throw err;
  });
let ExploreScreen = React.lazy(loadExploreScreen);

const rearmExploreScreen = () => {
  if (!exploreChunkRejected) return;
  exploreChunkRejected = false;
  ExploreScreen = React.lazy(loadExploreScreen);
};

/* THE SCREEN, AS THE LAYER MOUNTS IT. A wrapper rather than the lazy binding
   itself, for the reason the map inside it goes through MapLibreMapView
   below: the re-arm above rebinds a NAME, and a name is not what is in the
   tree. The Discover boundary's "Try again" is a setState on the boundary and
   nothing else, so it re-renders the children it was handed at the shell's
   last render, and that element's type is whatever ExploreScreen was at the
   time, which after a failed download is the lazy that remembers the
   rejection. Rebound or not, the boundary rethrows the stored error, and the
   button does nothing until something unrelated happens to re-render the
   shell. This wrapper reads the binding when IT renders, which is after the
   button has run the re-arm, so the fresh lazy is the one that mounts. And
   its own type is a const, so a shell re-render that re-armed nothing
   reconciles the same lazy in place and the permanent mount keeps its map
   and its camera exactly as it did before the wrapper existed.
*/
const EXPLORE_HIDDEN_IGNORES = new Set(['BottomNav', 'SafetyButton', 'renderConsumerVenueCard', 'startNewDmWithUser']);
const exploreLayerUnchanged = (prev, next) => {
  if (prev.isExploreVisible || next.isExploreVisible) return false;
  if (prev.activeVenue || next.activeVenue) return false;
  const keys = Object.keys(next);
  if (keys.length !== Object.keys(prev).length) return false;
  return keys.every((k) => EXPLORE_HIDDEN_IGNORES.has(k) || Object.is(prev[k], next[k]));
};
const ExploreScreenView = React.memo((props) => <ExploreScreen {...props} />, exploreLayerUnchanged);

const chunkFallback = (Sheet, chunkError) => {
  const WithChunkError = (props) => <Sheet {...props} chunkError={chunkError} />;
  WithChunkError.displayName = `ChunkFallback(${Sheet.name || 'Sheet'})`;
  return WithChunkError;
};

/* The wrap-up sheet, and the first lazy thing in this file that is not a screen. */
const loadAttendanceModal = () => import('./components/overlays/AttendanceModal')
  .catch((err) => {
    console.warn('Attendance sheet chunk did not load', err);
    return { default: chunkFallback(AttendanceSheetUnavailable, err) };
  });
let AttendanceModal = React.lazy(loadAttendanceModal);

/* Re-arming just this one, for the reason the event overlay, the pay sheets, the results
   list, the venue sheet and Birdie below each have a narrow helper of their own. */
const rearmAttendanceModal = () => {
  AttendanceModal = React.lazy(loadAttendanceModal);
};

/* THE EVENT DETAIL SCREEN, the second lazy thing in this file that is not a
   screen in screens/. It is the full-bleed overlay a tap on "Details" on an
   event card opens, 132 lines of JSX nothing else in the app can reach, so
   inline it was boot weight in every session that never taps Details. It lives
   in components/EventDetailOverlay.js and arrives the first time eventDetail
   holds an event.
*/
const loadEventDetailOverlay = () => import(/* webpackChunkName: "overlays" */ './components/EventDetailOverlay')
  .catch((err) => {
    console.warn('Event detail chunk did not load', err);
    return { default: chunkFallback(EventDetailUnavailable, err) };
  });
let EventDetailOverlay = React.lazy(loadEventDetailOverlay);

/* A failed overlay chunk is a different situation. */
const rearmEventDetailOverlay = () => {
  EventDetailOverlay = React.lazy(loadEventDetailOverlay);
};

/* The friend-code scanner, a full-screen camera that only a tap on "Scan a friend's code"
   ever opens. */
const loadQrScanner = () => import('./components/QrScanner')
  .catch((err) => {
    console.warn('Scanner chunk did not load', err);
    return { default: chunkFallback(QrScannerUnavailable, err) };
  });
let QrScanner = React.lazy(loadQrScanner);

const rearmQrScanner = () => {
  QrScanner = React.lazy(loadQrScanner);
};

/* The two money sheets, the third lazy thing in this file that is not a screen. */
const loadPaymentSheets = () => import('./components/PaymentSheets')
  .catch((err) => {
    console.warn('Payment sheets chunk did not load', err);
    return { default: chunkFallback(PaymentSheetsUnavailable, err) };
  });
let PaymentSheets = React.lazy(loadPaymentSheets);

/* Re-arming just this one, for the same reason the event overlay has its own narrow
   helper. */
const rearmPaymentSheets = () => {
  PaymentSheets = React.lazy(loadPaymentSheets);
};

/* THE FULL-SCREEN SEARCH RESULTS LIST, the fourth lazy thing in this file that
   is not a screen. It is the 232-line panel behind "See All Results" under the
   search dropdown and the "All N results" pill on the map: the search field,
   the Map button, the three sort chips and a card per venue. showSearchResults
   starts false and only those two taps set it true, so inline those lines were
   boot weight in every session that never asks for the whole list. They live in
   components/SearchResultsOverlay.js and arrive the first time somebody does.
*/
const loadSearchResultsOverlay = () => import('./components/SearchResultsOverlay')
  .catch((err) => {
    console.warn('Search results chunk did not load', err);
    return { default: chunkFallback(SearchResultsUnavailable, err) };
  });
let SearchResultsOverlay = React.lazy(loadSearchResultsOverlay);

/* Re-arming just this one, for the same reason the event overlay and the pay sheets have
   their own narrow helpers. */
const rearmSearchResultsOverlay = () => {
  SearchResultsOverlay = React.lazy(loadSearchResultsOverlay);
};

/* THE VENUE DETAIL SHEET, the fifth lazy thing in this file that is not a
   screen and the largest of them by a wide margin. It is the 427-line overlay
   behind a tap on a venue: the photo carousel, the stats row, the crowd
   reality check, the deals, the Flock Reviews list, the review form, and the
   footer carrying Get Directions and Add to Flock. Inline it was 38,471 raw
   bytes of the blocking boot chunk, the biggest single overlay on the way to
   first paint, and nothing can reach it until somebody taps a venue, a map
   pin, a venue card in a chat or a venue deep link. It lives in
   components/overlays/VenueDetailSheet.js and arrives the first time
   venueDetailModal turns truthy.

   ITS OWN CHUNK, not the "overlays" chunk the event detail overlay named. At
   38 KB it pays for its own round trip several times over, and sharing a chunk
   name with a 1.5 KB overlay would make a tap on Details drag this sheet down
   with it, which is the opposite of what either split is for.
*/
const loadVenueDetailSheet = () => import('./components/overlays/VenueDetailSheet')
  .catch((err) => {
    console.warn('Venue detail chunk did not load', err);
    return { default: chunkFallback(VenueDetailUnavailable, err) };
  });
let VenueDetailSheet = React.lazy(loadVenueDetailSheet);

/* Re-arming just this one, for the same reason the three overlays above have their own
   narrow helpers, and with more to lose than any of them. */
const rearmVenueDetailSheet = () => {
  VenueDetailSheet = React.lazy(loadVenueDetailSheet);
};

/* BIRDIE'S PANEL, the sixth lazy thing in this file that is not a screen, and
   the only one of the six that is not an overlay over a screen. It is the
   assistant surface behind the Nest's Ask Birdie section (its consent
   question and its thread drawn in the page, 'inline') and the Ask Birdie
   tile in the chat composer: the panel and the fullscreen sheet, the
   transcript, the cards a turn can stage, the suggestion chips and the
   composer. aiChatMode starts at 'bubble' and nothing reads a stored value or
   a URL into it, so there is no first-paint path into any of it, which is what
   makes this a real React.lazy candidate rather than a file split. It lives in
   components/birdie/BirdiePanel.js and arrives the first time somebody asks
   for Birdie.

   ITS OWN CHUNK, not the "overlays" chunk the event detail overlay named. At
   40 KB raw it pays for its own round trip several times over, and sharing a
   chunk name with a 1.5 KB overlay would make a tap on Details drag the whole
   assistant down with it.
*/
const loadBirdiePanel = () => import('./components/birdie/BirdiePanel')
  .catch((err) => {
    console.warn('Birdie panel chunk did not load', err);
    return { default: chunkFallback(BirdiePanelUnavailable, err) };
  });
let BirdiePanel = React.lazy(loadBirdiePanel);

/* Re-arming just this one, for the same reason the four overlays above have their own
   narrow helpers. */
const rearmBirdiePanel = () => {
  BirdiePanel = React.lazy(loadBirdiePanel);
};

/* Mounted unconditionally, a lazy sheet fetches its chunk during boot and buys nothing. */
const loadModerationSheet = () => import('./components/ModerationSheet')
  .catch((err) => {
    console.warn('Report sheet chunk did not load', err);
    return { default: chunkFallback(ModerationSheetUnavailable, err) };
  });
let ModerationSheet = React.lazy(loadModerationSheet);

/* Re-arming just this one, for the same reason the overlays above have their own narrow
   helpers. */
const rearmModerationSheet = () => {
  ModerationSheet = React.lazy(loadModerationSheet);
};

/* THE FLOCK PRO PAYWALL, the second of the three. It is the upgrade sheet the
   Birdie meter and Settings open, and it is DORMANT: the whole consumer
   subscription sits behind PAYWALL_ENABLED, which is unset in production, so
   in every session shipping today this is a sheet no control can reach at all.
*/
const loadPaywallSheet = process.env.REACT_APP_PURCHASES === 'off'
  ? () => Promise.resolve({ default: () => null })
  : () => import('./components/PaywallSheet')
    .catch((err) => {
      console.warn('Paywall sheet chunk did not load', err);
      return { default: chunkFallback(PaywallSheetUnavailable, err) };
    });
let PaywallSheet = React.lazy(loadPaywallSheet);

const rearmPaywallSheet = () => {
  PaywallSheet = React.lazy(loadPaywallSheet);
};

/*
   The venue sign-in, the third, and the only one of the three that is a whole screen.

   THE CATCH IS LOAD-BEARING HERE TOO, for a reason the sheets above do not
   have. Nothing is mounted behind this screen, so a rejected chunk rethrown
   from render lands in index.js's app-root boundary and replaces the product's
   paid front door with the generic reload card. An owner who came from the
   website's venue card would be looking at a crash screen instead of a sign-in
   form. Resolving to a panel that says the download failed keeps the venue
   door looking like the venue door and puts a way back to the consumer sign-in
   on it.
*/
const loadVenueLoginScreen = () => import('./components/auth/VenueLoginScreen')
  .catch((err) => {
    console.warn('Venue sign-in chunk did not load', err);
    return { default: chunkFallback(VenueLoginUnavailable, err) };
  });
let VenueLoginScreen = React.lazy(loadVenueLoginScreen);

const rearmVenueLoginScreen = () => {
  VenueLoginScreen = React.lazy(loadVenueLoginScreen);
};

/* ?venue=true is read by the authScreen initialiser on the very first render, so on that
   path this chunk is wanted immediately. */
try {
  if (typeof window !== 'undefined'
    && new URLSearchParams(window.location.search || '').get('venue') === 'true') {
    loadVenueLoginScreen();
  }
} catch { /* a search string this cannot parse is not a venue arrival */ }

/* What an owner sees if the venue sign-in chunk cannot be fetched, the other half of
   loadVenueLoginScreen's catch. */
const VenueLoginUnavailable = ({ onSwitchToUserLogin, chunkError }) => {
  const back = () => { rearmVenueLoginScreen(); onSwitchToUserLogin?.(); };
  return (
    <div className="auth-root">
      <div className="auth-col">
        <div role="alert" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '380px', boxSizing: 'border-box', margin: '0 auto' }}>
          <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h1>
          <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
            The venue sign-in could not be downloaded, so you are not signed in. Check your connection and try again.
          </p>
          <NewerBuildNote error={chunkError} />
          <button className="hit44" onClick={back} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Back to sign in</button>
        </div>
      </div>
    </div>
  );
};

/*
   activeVenue is null at boot and nothing sets it until a tap, so none of that is on the
   first paint path.

   A PLAIN LAZY, not the load/catch pair the six above use, because the card
   mounts inside a screen rather than beside the root tree: a rejected chunk is
   rethrown into the screen ErrorBoundary, which already has a "Try again" that
   calls rearmLazyScreens, and the re-arm line there is what makes that button
   able to work. Same `let` and the same reason as the screens above. */
let ConsumerVenueCard = React.lazy(() => import('./components/venue/ConsumerVenueCard'));

/* AND THE DISCOVER MAP, the eighth thing in this file that is fetched rather
   than shipped and the largest of all of them. It is the MapLibre view behind
   the Discover tab and behind the venue dashboard Map tab: the basemap, the
   pins and their photos, the crowd heat, the blue dot and the map controls,
   about 1,530 lines with the constants and pin helpers it is the only reader
   of. It lives in components/map/MapLibreMapView.js and arrives the first time
   somebody opens Discover; the full reasoning is at the top of that file.

   AND THE FLAG IS WHAT MAKES THE RE-ARM SAFE. Every other lazy in this file is
   rebuilt unconditionally by rearmLazyScreens, because the surface behind it
   is either already crashed or closed. This one is neither: once Discover has
   been visited the map layer is mounted for the rest of the session and only
   hidden, so a fresh React.lazy is a fresh element type, and a fresh element
   type unmounts the MapLibre instance and takes the camera with it. That must
   not happen because some unrelated screen crashed and its "Try again" ran the
   blanket re-arm. React.lazy only ever NEEDS re-arming when it is remembering
   a rejection, so the flag records whether it is, and a map that downloaded is
   left alone. */
let mapChunkRejected = false;
const loadMapLibreMapView = () => import(/* webpackChunkName: "maplibre-view" */ './components/map/MapLibreMapView')
  .catch((err) => {
    mapChunkRejected = true;
    throw err;
  });
let MapLibreMapChunk = React.lazy(loadMapLibreMapView);

const rearmMapLibreMapView = () => {
  if (!mapChunkRejected) return;
  mapChunkRejected = false;
  MapLibreMapChunk = React.lazy(loadMapLibreMapView);
};

/* webpack caches a module once any import() for it resolves, so these calls are what make
   the lazies above resolve from memory instead of over the network. */
/* Save-data on, or a 2g-class link. */
const onMeteredConnection = () => {
  const c = typeof navigator !== 'undefined'
    && (navigator.connection || navigator.mozConnection || navigator.webkitConnection);
  return !!(c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || '')));
};
const warmScreenChunks = () => {
  /* On save-data or 2g the lazy simply fetches on tap. */
  if (onMeteredConnection()) return;

  const go = () => {
    import('./screens/ChatListScreen').catch(() => {});
    /* Chat and the DM thread next, behind the Messages list above them and nothing else,
       and the order is load-bearing. */
    import('./screens/ChatDetail').catch(() => {});
    import('./screens/DmDetail').catch(() => {});
    import('./screens/FlockDetail').catch(() => {});
    import('./screens/ProfileSettings').catch(() => {});
    import('./screens/CreateScreen').catch(() => {});
    import('./screens/AddFriends').catch(() => {});
    /* The plans tab, behind the six screens above it and ahead of past flocks. */
    import('./screens/CalendarScreen').catch(() => {});
    import('./screens/ExploreScreen').catch(() => {});
    /* Past flocks is the smallest chunk of the nine and the least opened, so it must not
       compete for the connection with chat, the DM thread or flock detail. */
    import('./screens/PastFlocksScreen').catch(() => {});
    import('./components/overlays/AttendanceModal').catch(() => {});
    /* AND THE EVENT DETAIL OVERLAY, warmed for a reason the sheet above does
       not have. Its Suspense fallback is null and everything that makes the
       overlay dismissible travelled into the chunk, so until it resolves there
       is no Back button and no Escape binding: an unwarmed chunk is a tap on
       Details that does nothing for a round trip. Same chunk name as the lazy
       above, so this is the same request rather than a second one. */
    import(/* webpackChunkName: "overlays" */ './components/EventDetailOverlay').catch(() => {});
    import('./components/PaymentSheets').catch(() => {});
    import('./components/SearchResultsOverlay').catch(() => {});
    /* AND THE VENUE SHEET, after every screen and both sheets above it and
       deliberately that late. It is the most tapped overlay in the product,
       which argues for warming it early, and it is the biggest download in
       this list but the map's, which decides it: the numbers above were
       measured with chat and the DM thread winning the connection, and a
       request this size issued alongside them takes bandwidth share from the
       two that were measured. Since 2026-11-06 the sheet draws the map card's
       crowd forecast (CrowdForecastPanel, exported from the card's module),
       so this import fetches the card's chunk, framer-motion's and
       lib/crowd's with the sheet's own: about 100 KB minified where the sheet
       alone was 31 KB (measured on that day's build: sheet 32.7, card 50.3,
       framer-motion 11.6, lib/crowd 6.0). A sheet opened before this warm-up
       has run (the return from checkout at boot, a deep link, a notification
       tap) waits for all four on the web; the iPhone app reads them from its
       own bundle. Warmed at all because openVenueDetail puts a loading card in
       state in the tap's own commit, so an unwarmed chunk replaces that card
       with a bare scrim for the length of a round trip on the busiest control
       in Discover. */
    import('./components/overlays/VenueDetailSheet').catch(() => {});
    /* And the venue card, the chunk a pin tap needs, the most common interaction on
       Discover. */
    import('./components/venue/ConsumerVenueCard').catch(() => {});
    /* And the discover map, the last surface on the core loop and ahead of Birdie only. */
    import(/* webpackChunkName: "maplibre-view" */ './components/map/MapLibreMapView').catch(() => {});
    /* And birdie, last in this list, because he is the one surface here that is not a
       screen and not an overlay over one: nothing on the core loop waits on him. */
    import('./components/birdie/BirdiePanel').catch(() => {});
  };
  // requestIdleCallback's timeout is a CEILING, not a delay: the callback runs at the
  // first idle moment or at the timeout, whichever comes first.
  const idle = typeof window !== 'undefined' && window.requestIdleCallback;
  if (idle) idle(go, { timeout: 1000 });
  else setTimeout(go, 400);
};

// error with no way to the dashboard short of force-quitting the app. Dead
// button, on the paid product, and house rules H5 says a reviewer finding one
// is a rejection reason. So the fallback arms a new lazy before it resets, and
// the new one has no memory of the failed fetch. Webpack clears its own failed
// chunk entry on error, so the retry is a real second request rather than a
// replay of the first.
let VenueDashboard = React.lazy(() => import('./screens/VenueDashboard'));

// The admin costs and revenue console is the far end of the same scale the
// flock chat screen sits at the near end of. It is 1,387 lines behind role
// admin, opened by one account, and almost nobody loads it, so it is its own
// chunk fetched the first time an admin opens it and costs everyone else
// nothing. Same `let` and same re-arm reason as the dashboard above: React.lazy
// remembers a failed chunk fetch forever, so the crash fallback's "Try again"
// only works if the lazy is rebuilt first. The full reasoning, and the reason
// its state stayed behind in FlockAppInner, is at the top of the file it moved
// to.
let RevenueScreen = React.lazy(() => import('./screens/RevenueScreen'));

// Called by both ways out of the screen crash fallback. "Try again" calls it
// directly, before reset. "Go to Nest" gets it through leaveCrashedScreen,
// because a remembered rejection outlives the screen: walk away without
// re-arming and the next tap on the dashboard, minutes later and back on wifi,
// throws the stored error before it asks for anything, so the screen stays
// broken for the life of the page.
const rearmLazyScreens = () => {
  VenueDashboard = React.lazy(() => import('./screens/VenueDashboard'));
  RevenueScreen = React.lazy(() => import('./screens/RevenueScreen'));
  // The nine that joined them. All eleven, because "Try again" cannot know
  // which chunk failed and a fresh lazy for a module already in the cache
  // costs one element type and no request.
  AddFriends = React.lazy(() => import('./screens/AddFriends'));
  CalendarScreen = React.lazy(() => import('./screens/CalendarScreen'));
  ChatListScreen = React.lazy(() => import('./screens/ChatListScreen'));
  ChatDetail = React.lazy(() => import('./screens/ChatDetail'));
  CreateScreen = React.lazy(() => import('./screens/CreateScreen'));
  DmDetail = React.lazy(() => import('./screens/DmDetail'));
  FlockDetail = React.lazy(() => import('./screens/FlockDetail'));
  PastFlocksScreen = React.lazy(() => import('./screens/PastFlocksScreen'));
  ProfileSettings = React.lazy(() => import('./screens/ProfileSettings'));
  VenueOnboarding = React.lazy(() => import('./screens/VenueOnboarding'));
  // The wrap-up sheet is here for a slightly different reason than the ten screens.
  rearmAttendanceModal();
  // And the event detail overlay, for the same reason as the sheet above: its
  // loader RESOLVES, to the "did not load" panel, rather than rejecting, so
  // without a re-arm the next tap on Details would paint that panel again
  // without asking the network. Through the narrow helper, so that this one
  // line cannot quietly become the thing that remounts a live screen.
  rearmEventDetailOverlay();
  // Through their own narrow helper, so this line cannot become the thing that unmounts a
  // live chat.
  rearmPaymentSheets();
  // Through its own narrow helper, so this line cannot become the thing that remounts a
  // list somebody is reading.
  rearmSearchResultsOverlay();
  rearmVenueDetailSheet();
  // Through his own narrow helper, which is also what keeps a remount of an open panel to
  // one findable line rather than a side effect of a screen crash.
  rearmBirdiePanel();
  rearmQrScanner();
  // And the venue card a pin opens.
  ConsumerVenueCard = React.lazy(() => import('./components/venue/ConsumerVenueCard'));
  // And the Discover map, through a helper that is a NO-OP unless the chunk
  // actually failed to download. The lines above rebuild unconditionally
  // because nothing they touch is on screen when this runs. The map is: it is
  // mounted permanently and only hidden once Discover has been visited, so an
  // unconditional rebuild here would hand React a new element type and remount
  // MapLibre - losing the city, the zoom and the open pin - every time some
  // other screen's "Try again" was tapped. See loadMapLibreMapView.
  rearmExploreScreen();
  rearmMapLibreMapView();
};

/* What the host sees if the wrap-up chunk cannot be fetched, which is the other half of
   loadAttendanceModal's catch. */
const AttendanceSheetUnavailable = ({ DialogBehavior, setShowAttendanceModal, chunkError }) => {
  const close = () => { rearmAttendanceModal(); setShowAttendanceModal(false); };
  return (
    <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60, padding: '16px' }}>
      <DialogBehavior onClose={close} label="Attendance did not load" />
      <div role="alert" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '340px', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          The attendance sheet could not be downloaded, so nobody has been marked yet. Close this, check your connection and tap Mark it again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

/* What a tap on details shows if the overlay chunk cannot be fetched, the other half of
   loadEventDetailOverlay's catch. */
const EventDetailUnavailable = ({ DialogBehavior, setEventDetail, chunkError }) => {
  const close = () => { rearmEventDetailOverlay(); setEventDetail(null); };
  return (
    <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: '16px' }}>
      <DialogBehavior onClose={close} label="Event did not load" />
      <div role="alert" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '340px', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          The event page could not be downloaded. Close this, check your connection and tap Details again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

/* What the payer sees if the pay sheets chunk cannot be fetched, the other half of
   loadPaymentSheets's catch. */
const PaymentSheetsUnavailable = ({ DialogBehavior, setShowPaymentPicker, setPaymentFallback, chunkError }) => {
  const close = () => { rearmPaymentSheets(); setShowPaymentPicker(false); setPaymentFallback(null); };
  return (
    <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 9999, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }} onClick={close}>
      <DialogBehavior onClose={close} label="Payment options did not load" />
      <div role="alert" onClick={e => e.stopPropagation()} style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg) var(--r-lg) 0 0', padding: '20px', width: '100%', maxWidth: '420px', boxSizing: 'border-box', paddingBottom: 'calc(20px + var(--safe-bottom))' }}>
        <h3 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h3>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          The payment options could not be downloaded, so nothing has been paid and nothing has been marked. Close this, check your connection and tap Settle Up again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

/* What the searcher sees if the results chunk cannot be fetched, the other half of
   loadSearchResultsOverlay's catch. */
const SearchResultsUnavailable = ({ DialogBehavior, setShowSearchResults, chunkError }) => {
  const close = () => { rearmSearchResultsOverlay(); setShowSearchResults(false); };
  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'var(--bg-primary)', padding: '16px' }}>
      <DialogBehavior modal={false} onClose={close} label="Results did not load" />
      <div role="alert" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '340px', boxSizing: 'border-box', border: '1px solid var(--border-default)' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          The full list of results could not be downloaded. The map behind this still has every pin on it, so go back, check your connection and ask for the list again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Back to map</button>
      </div>
    </div>
  );
};

/* What a tap on a venue shows if the sheet chunk cannot be fetched, the other half of
   loadVenueDetailSheet's catch. */
const VenueDetailUnavailable = ({ DialogBehavior, setVenueDetailModal, chunkError }) => {
  const close = () => { rearmVenueDetailSheet(); setVenueDetailModal(null); };
  return (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.85)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <DialogBehavior onClose={close} label="Venue did not load" />
      <div role="alert" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '340px', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          The venue page could not be downloaded. Close this, check your connection and tap the venue again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

/* What a tap on the bubble shows if birdie's chunk cannot be fetched, the other half of
   loadBirdiePanel's catch. */
const BirdiePanelUnavailable = ({ DialogBehavior, closeAiChat, chunkError }) => {
  const close = () => { rearmBirdiePanel(); closeAiChat(); };
  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 50, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.5)', padding: '16px' }} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <DialogBehavior onClose={close} label="Birdie did not load" />
      <div role="alert" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '340px', boxSizing: 'border-box', marginBottom: '24px' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          Birdie could not be downloaded, so nothing was asked and nothing was sent. Close this, check your connection and tap him again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

/* What somebody reporting sees if the report sheet chunk cannot be fetched, the other
   half of loadModerationSheet's catch. */
const ModerationSheetUnavailable = ({ onClose, chunkError }) => {
  const close = () => { rearmModerationSheet(); onClose?.(); };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 200, backgroundColor: 'var(--modal-backdrop)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <DialogBehavior onClose={close} label="Report did not load" />
      <div role="alert" style={{ width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '22px 20px calc(22px + var(--safe-bottom))', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          The report options could not be downloaded, so nothing has been reported and nobody has been blocked. Close this, check your connection and try again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

/* WHAT THE UPGRADE TAP SHOWS IF THE PAYWALL CHUNK CANNOT BE FETCHED, the other
   half of loadPaywallSheet's catch. Same shape and the same reason as the
   report sheet above, and the fact it states is the one that matters about a
   paywall: nothing was charged. */
const PaywallSheetUnavailable = ({ onClose, chunkError }) => {
  const close = () => { rearmPaywallSheet(); onClose?.(); };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 200, backgroundColor: 'var(--modal-backdrop)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <DialogBehavior onClose={close} label="Flock Pro did not load" />
      <div role="alert" style={{ width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '22px 20px calc(22px + var(--safe-bottom))', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>This did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
          Flock Pro could not be downloaded, so nothing has been bought and nothing has been charged. Close this, check your connection and try again.
        </p>
        <NewerBuildNote error={chunkError} />
        <button className="hit44" onClick={close} style={{ width: '100%', padding: '13px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

const SearchResultsSkeleton = () => (
  <div style={{ position: 'absolute', inset: 0, zIndex: 100, display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg-primary)' }}>
    <p className="sr-only" role="status">Loading results.</p>
    <div style={{ backgroundColor: 'var(--bg-card-solid)', flexShrink: 0, boxShadow: '0 2px 12px rgba(0,0,0,0.06)', padding: '10px 12px' }}>
      <div className="skeleton" style={{ height: '44px', borderRadius: 'var(--r-md)' }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px' }}>
        <div className="skeleton" style={{ width: '54px', height: '20px', borderRadius: 'var(--r-sm)' }} />
        <div style={{ flex: 1 }} />
        <div className="skeleton" style={{ width: '72px', height: '22px', borderRadius: 'var(--r-sm)' }} />
        <div className="skeleton" style={{ width: '88px', height: '22px', borderRadius: 'var(--r-sm)' }} />
      </div>
    </div>
    <div style={{ flex: 1, overflow: 'hidden', padding: '4px 12px 80px' }}>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} style={{ display: 'flex', gap: '12px', padding: '12px', marginBottom: '10px', borderRadius: 'var(--r-lg)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)' }}>
          <div className="skeleton" style={{ width: '72px', height: '72px', borderRadius: 'var(--r-sm)', flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0, paddingTop: '4px' }}>
            <div className="skeleton" style={{ width: '60%', height: '14px', borderRadius: '4px', marginBottom: '8px' }} />
            <div className="skeleton" style={{ width: '40%', height: '11px', borderRadius: '4px', marginBottom: '10px' }} />
            <div className="skeleton" style={{ width: '80%', height: '10px', borderRadius: '4px' }} />
          </div>
        </div>
      ))}
    </div>
  </div>
);


// What stands in while the admin console chunk arrives.
const RevenueScreenSkeleton = ({ colors }) => (
  <div style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
    <p className="sr-only" role="status">Loading the admin console.</p>
    <div style={{ padding: '16px', background: colors.navyBg, flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)', flexShrink: 0 }} />
        <div style={{ width: '44px', height: '44px', borderRadius: 'var(--r-md)', backgroundColor: 'rgba(255,255,255,0.2)', flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ width: '55%', height: '16px', borderRadius: '4px', backgroundColor: 'rgba(255,255,255,0.2)', marginBottom: '8px' }} />
          <div style={{ width: '40%', height: '11px', borderRadius: '4px', backgroundColor: 'rgba(255,255,255,0.14)' }} />
        </div>
      </div>
      <div style={{ marginTop: '12px', height: '38px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(255,255,255,0.12)' }} />
    </div>
    <div style={{ display: 'flex', gap: '8px', padding: '10px 16px', flexShrink: 0, borderBottom: '1px solid var(--border-default)' }}>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="skeleton" style={{ flex: 1, height: '28px', borderRadius: 'var(--r-sm)' }} />
      ))}
    </div>
    <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', padding: '16px' }}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="skeleton" style={{ width: '100%', height: '104px', borderRadius: 'var(--r-lg)', marginBottom: '12px' }} />
      ))}
    </div>
  </div>
);

// Offline screen with a playable minigame.
/* The offline game's bird is the real mascot, not a canvas ellipse. */
/* Missing input counts as movement, so a first fix always lands. */
const movedAtLeast = (prev, next, metres) => {
  if (!prev || !next) return true;
  const latRad = (prev.lat * Math.PI) / 180;
  const dLat = (next.lat - prev.lat) * 111320;
  const dLng = (next.lng - prev.lng) * 111320 * Math.cos(latRad);
  return (dLat * dLat + dLng * dLng) >= metres * metres;
};

const GAME_SPRITES = (() => {
  if (typeof Image === 'undefined') return { perch: null, flap: null };
  const load = (src) => { const img = new Image(); img.src = src; return img; };
  return { perch: load('/birdie/game-perch.png'), flap: load('/birdie/game-flap.png') };
})();
const spriteReady = (img) => !!img && img.complete && img.naturalWidth > 0;

const FlockBirdGame = () => {
  const canvasRef = React.useRef(null);
  const wrapRef = React.useRef(null);
  const [best, setBest] = useState(() => parseInt(localStorage.getItem('flockBirdBest') || '0', 10));

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const W = 320, H = 400;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    const rr = (x, y, w, h, r) => {
      // roundRect with fallback for older WebViews
      if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
      ctx.rect(x, y, w, h);
    };

    const CREAM = '#f1ede0', NAVY = '#16283d', NAVY_2 = '#1d3049', DIM = 'rgba(241,237,224,0.35)';
    const GROUND_H = 18, BIRD_X = 70;

    // ---- tuning (feel first: strong gravity, sharp flap, lagged tilt) ----
    const GRAVITY = 1380, FLAP = -395, PIPE_W = 56;
    const speedFor = (s) => Math.min(140 + s * 3.5, 205);   // ramps with score
    const gapFor = (s) => Math.max(152 - s * 1.2, 126);     // narrows with score

    let phase = 'ready'; // ready | play | dying | over
    let birdY = H / 2, vy = 0, tilt = 0, squash = 1;
    let pipes = [], score = 0, newBest = false;
    let groundX = 0, hitStopUntil = 0, flash = 0, shake = 0, diedAt = 0, scorePop = 1;
    let last = performance.now(), raf;

    // mascot sprite One scale for both frames so the bird does not change size
    // mid-wingbeat.
    const SPRITE_SCALE = 0.42;          // 96px flap frame -> ~40px on canvas
    const FLAP_FRAME_MS = 150;          // one wingbeat, not a flicker
    const MAX_DRAW_TILT = 0.44;         // ~25deg; a photo past this looks broken
    let flapFrameUntil = 0;

    // ---- backdrop: fixed stars + parallax skyline (0.35x speed) ----
    const stars = Array.from({ length: 24 }, (_, i) => ({
      x: (i * 97) % W, y: (i * 53) % (H - 160), r: (i % 3) * 0.4 + 0.5,
    }));
    const skyline = Array.from({ length: 12 }, (_, i) => ({
      x: i * 58, w: 34 + (i * 29) % 26, h: 34 + (i * 47) % 52,
    }));
    let skyX = 0;

    // ---- tiny synth (created on first user gesture; fails silently) ----
    let ac = null;
    const beep = (type, f0, f1, dur, vol) => {
      try {
        if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, ac.currentTime);
        o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), ac.currentTime + dur);
        g.gain.setValueAtTime(vol, ac.currentTime);
        g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + dur);
        o.connect(g).connect(ac.destination);
        o.start();
        o.stop(ac.currentTime + dur);
      } catch (_) { /* audio is garnish */ }
    };
    const sFlap = () => beep('square', 440, 620, 0.07, 0.05);
    const sScore = () => { beep('sine', 660, 660, 0.06, 0.06); setTimeout(() => beep('sine', 880, 880, 0.08, 0.06), 70); };
    const sHit = () => beep('sawtooth', 220, 60, 0.22, 0.09);

    const reset = () => { birdY = H / 2; vy = 0; tilt = 0; pipes = []; score = 0; newBest = false; };

    const flap = () => {
      const now = performance.now();
      if (phase === 'over') {
        if (now - diedAt > 500) { reset(); phase = 'ready'; }
        return;
      }
      if (phase === 'dying') return;
      if (phase === 'ready') phase = 'play';
      vy = FLAP;
      tilt = -0.38;      // snap nose-up on flap; gravity eases it back down
      squash = 0.82;     // quick squash, springs back
      flapFrameUntil = now + FLAP_FRAME_MS; // wings open for one beat
      sFlap();
    };

    const die = () => {
      phase = 'dying';
      hitStopUntil = performance.now() + 70;  // hit-stop: the world blinks
      flash = 0.55;
      shake = 9;
      sHit();
      const prevBest = parseInt(localStorage.getItem('flockBirdBest') || '0', 10);
      if (score > prevBest) {
        localStorage.setItem('flockBirdBest', String(score));
        setBest(score);
        newBest = true;
      }
    };

    // The original vector bird. Still the fallback for the first frame, and
    // for a cold offline start where neither PNG made it into the cache.
    const drawVectorBird = () => {
      ctx.scale(1 / squash, squash); // squash-and-stretch on flap
      ctx.fillStyle = CREAM;
      ctx.beginPath();
      ctx.ellipse(0, 0, 14, 11, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = NAVY;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      const w = vy < -60 ? -6 : 3; // wing up while rising
      ctx.beginPath();
      ctx.moveTo(-8, 0); ctx.quadraticCurveTo(-2, w, 5, 0);
      ctx.stroke();
      ctx.fillStyle = NAVY;
      ctx.beginPath(); ctx.arc(6, -3.5, 1.8, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.moveTo(13, -2); ctx.lineTo(19, 0); ctx.lineTo(13, 2); ctx.closePath(); ctx.fill();
    };

    const drawBird = (now) => {
      const wantFlap = now < flapFrameUntil;
      const img = wantFlap && spriteReady(GAME_SPRITES.flap)
        ? GAME_SPRITES.flap
        : (spriteReady(GAME_SPRITES.perch) ? GAME_SPRITES.perch : null);

      ctx.save();
      ctx.translate(BIRD_X, birdY);
      // Nose up while rising, nose down while falling, clamped so the photo
      // never reads as broken even in the death dive.
      ctx.rotate(Math.max(-MAX_DRAW_TILT, Math.min(MAX_DRAW_TILT, tilt)));

      if (!img) {
        drawVectorBird();
        ctx.restore();
        return;
      }

      // Half the squash of the vector bird: a photograph shows the stretch,
      // a flat shape hides it.
      const s = 1 + (squash - 1) * 0.5;
      ctx.scale(1 / s, s);
      const w = img.naturalWidth * SPRITE_SCALE;
      const h = img.naturalHeight * SPRITE_SCALE;
      // Both frames are tight crops, so they are placed by their centre.
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();
    };

    const tick = (now) => {
      const dt = Math.min((now - last) / 1000, 0.033);
      last = now;
      const frozen = now < hitStopUntil;
      const speed = speedFor(score);

      if (!frozen) {
        squash += (1 - squash) * Math.min(1, dt * 14);
        scorePop += (1 - scorePop) * Math.min(1, dt * 10);

        if (phase === 'play' || phase === 'dying') {
          vy += GRAVITY * dt;
          birdY += vy * dt;
          // tilt lags velocity: floats level, then noses into the dive
          const target = phase === 'dying' ? 1.5 : Math.max(-0.38, Math.min(1.1, vy / 520));
          tilt += (target - tilt) * Math.min(1, dt * (phase === 'dying' ? 6 : 9));
          if (birdY < 8) { birdY = 8; vy = Math.max(vy, 0); } // ceiling clamps, never kills
        }

        if (phase === 'play') {
          groundX = (groundX - speed * dt) % 24;
          skyX = (skyX - speed * 0.35 * dt) % (12 * 58);
          const spacing = 185 + speed * 0.25; // constant distance apart as speed ramps
          if (!pipes.length || pipes[pipes.length - 1].x < W - spacing) {
            const gap = gapFor(score);
            const gapY = 60 + Math.random() * (H - GROUND_H - 120 - gap);
            pipes.push({ x: W + PIPE_W, gapY, gap, passed: false });
          }
          for (const p of pipes) {
            p.x -= speed * dt;
            if (!p.passed && p.x + PIPE_W < BIRD_X - 14) { p.passed = true; score++; scorePop = 1.45; sScore(); }
            // forgiving hitbox: ~80% of the visual bird
            if (p.x < BIRD_X + 10 && p.x + PIPE_W > BIRD_X - 10) {
              if (birdY - 7 < p.gapY || birdY + 7 > p.gapY + p.gap) die();
            }
          }
          pipes = pipes.filter(p => p.x > -PIPE_W);
          if (birdY > H - GROUND_H - 10) die();
        } else if (phase === 'dying') {
          if (birdY > H - GROUND_H - 8) { birdY = H - GROUND_H - 8; phase = 'over'; diedAt = now; }
        } else if (phase === 'ready') {
          birdY = H / 2 + Math.sin(now / 300) * 7;
          tilt = Math.sin(now / 300 + 1) * 0.06;
          groundX = (groundX - 40 * dt) % 24;
        }
        shake = Math.max(0, shake - dt * 34);
        flash = Math.max(0, flash - dt * 2.2);
      }

      // ================= draw =================
      ctx.save();
      if (shake > 0.5) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);

      ctx.fillStyle = NAVY;
      ctx.fillRect(-12, -12, W + 24, H + 24);
      ctx.fillStyle = DIM;
      for (const s of stars) { ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill(); }
      // parallax skyline silhouette
      ctx.fillStyle = NAVY_2;
      for (const b of skyline) {
        const bx = ((b.x + skyX) % (12 * 58) + 12 * 58) % (12 * 58) - 58;
        ctx.fillRect(bx, H - GROUND_H - b.h, b.w, b.h);
      }
      // pipes
      ctx.fillStyle = CREAM;
      for (const p of pipes) {
        ctx.beginPath();
        rr(p.x, -8, PIPE_W, p.gapY + 8, [0, 0, 7, 7]);
        rr(p.x, p.gapY + p.gap, PIPE_W, H - p.gapY - p.gap - GROUND_H, [7, 7, 0, 0]);
        ctx.fill();
        // lip on each pipe mouth gives them dimension
        ctx.fillRect(p.x - 3, p.gapY - 9, PIPE_W + 6, 9);
        ctx.fillRect(p.x - 3, p.gapY + p.gap, PIPE_W + 6, 9);
      }
      // scrolling ground with motion notches
      ctx.fillStyle = CREAM;
      ctx.fillRect(-12, H - GROUND_H, W + 24, GROUND_H + 12);
      ctx.fillStyle = 'rgba(22,40,61,0.22)';
      for (let x = groundX - 24; x < W + 24; x += 24) {
        ctx.beginPath();
        ctx.moveTo(x, H - GROUND_H); ctx.lineTo(x + 12, H - GROUND_H);
        ctx.lineTo(x + 6, H - GROUND_H + 6); ctx.closePath(); ctx.fill();
      }
      drawBird(now);
      // score with pop
      if (phase !== 'ready') {
        ctx.save();
        ctx.translate(W / 2, 52);
        ctx.scale(scorePop, scorePop);
        ctx.fillStyle = CREAM;
        ctx.font = "600 34px 'Fraunces', Georgia, serif";
        ctx.textAlign = 'center';
        ctx.fillText(String(score), 0, 0);
        ctx.restore();
      }
      if (phase === 'ready') {
        ctx.fillStyle = CREAM;
        ctx.font = "600 15px 'Hanken Grotesk', sans-serif";
        ctx.textAlign = 'center';
        ctx.fillText('Tap to fly', W / 2, H / 2 + 74);
      } else if (phase === 'over') {
        ctx.textAlign = 'center';
        ctx.fillStyle = CREAM;
        ctx.font = "600 17px 'Hanken Grotesk', sans-serif";
        ctx.fillText(newBest ? 'New best!' : `${score} pillar${score === 1 ? '' : 's'}`, W / 2, H / 2 - 10);
        ctx.font = "500 13px 'Hanken Grotesk', sans-serif";
        ctx.fillStyle = DIM;
        ctx.fillText('Tap to go again', W / 2, H / 2 + 14);
      }
      // death flash
      if (flash > 0) {
        ctx.fillStyle = `rgba(241,237,224,${flash})`;
        ctx.fillRect(-12, -12, W + 24, H + 24);
      }
      ctx.restore();
      raf = requestAnimationFrame(tick);
    };

    const onKey = (e) => { if (e.code === 'Space') { e.preventDefault(); flap(); } };
    const wrap = wrapRef.current;
    wrap.addEventListener('pointerdown', flap);
    window.addEventListener('keydown', onKey);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      wrap.removeEventListener('pointerdown', flap);
      window.removeEventListener('keydown', onKey);
      try { if (ac) ac.close(); } catch (_) { /* already closed */ }
    };
  }, []);

  return (
    <div ref={wrapRef} style={{ touchAction: 'manipulation', cursor: 'pointer', userSelect: 'none', WebkitUserSelect: 'none' }}>
      <canvas ref={canvasRef} style={{ width: '320px', height: '400px', maxWidth: '86vw', borderRadius: 'var(--r-lg)', display: 'block' }} />
      {best > 0 && (
        <p style={{ textAlign: 'center', fontSize: 'var(--t-meta)', color: 'rgba(241,237,224,0.5)', margin: '10px 0 0', fontWeight: '500' }}>Best: {best}</p>
      )}
    </div>
  );
};

const OfflineGate = () => {
  const [offline, setOffline] = useState(() => isDeviceOffline());
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const goOnline = () => setOffline(false);
    const goOffline = () => setOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  if (!offline) return null;

  const retry = async () => {
    setChecking(true);
    try {
      // it throws before sending whenever navigator.onLine is false, which is
      // exactly the state this button exists to disprove; it turns a 401 into
      // a thrown error, so the one response that best proves the network is
      // alive would read as "still offline"; and it attaches the stored token,
      // so a probe that happened to run on an expired session would trip the
      // session-expiry teardown and sign the user out of a tap on "Try again".
      await fetch(`${BASE_URL}/api/auth/me`, { cache: 'no-store' });
      markReachable();
      setOffline(false);
    } catch (_) {
      // still offline — the game is right there
    } finally {
      setChecking(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 99999, backgroundColor: '#16283d', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '18px', padding: '24px', fontFamily: "'Hanken Grotesk', -apple-system, sans-serif" }}>
      <div style={{ textAlign: 'center' }}>
        <h1 style={{ fontFamily: 'var(--font-display, Georgia)', fontSize: 'var(--t-display)', fontWeight: '600', color: '#f1ede0', margin: '0 0 6px', letterSpacing: '-0.005em' }}>You're offline</h1>
        <p style={{ fontSize: 'var(--t-body)', color: 'rgba(241,237,224,0.55)', margin: 0 }}>Your plans are safe. Flock reconnects on its own.</p>
      </div>
      {/* The one thing this screen must never cover. */}
      <a className="hit44" href="tel:911" style={{ display: 'inline-block', padding: '12px 28px', borderRadius: 'var(--r-md)', backgroundColor: '#c8372d', color: '#ffffff', fontSize: 'var(--t-body)', fontWeight: '600', textDecoration: 'none' }}>Call 911</a>
      <FlockBirdGame />
      <button className="hit44"
        onClick={retry}
        disabled={checking}
        style={{ padding: '12px 28px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#f1ede0', color: '#16283d', fontSize: 'var(--t-body)', fontWeight: '600', cursor: checking ? 'wait' : 'pointer', opacity: checking ? 0.7 : 1 }}
      >
        {checking ? 'Checking...' : 'Try again'}
      </button>
    </div>
  );
};


// `money` has never been passed to this component; the banknote artwork is a
// marketing-site plate, drawn by website/LandingPage.js at a fixed size from
// the -400 files directly, with no srcSet and so no 2x. Its 2x pair was
// therefore downloaded by nobody and carried by everybody: 2,088,033 bytes of
// PNG and 141,310 of WebP inside every Capacitor build. Both are deleted.
const EmptyMark = ({ name, height = 160, style }) => (
  <picture style={{ display: 'contents' }}>
    <source type="image/webp" srcSet={`/marks/mark-${name}-400.webp 1x, /marks/mark-${name}.webp 2x`} />
    <img
      src={`/marks/mark-${name}-400.png`}
      srcSet={`/marks/mark-${name}-400.png 1x, /marks/mark-${name}.png 2x`}
      alt=""
      aria-hidden="true"
      loading="lazy"
      draggable="false"
      style={{ display: 'block', height: `${height}px`, width: 'auto', maxWidth: '100%', objectFit: 'contain', ...style }}
    />
  </picture>
);


// A stored venue_card whose photo_url is not a string (an object from an older
// sender shape) used to throw here and take the whole chat list down with it.
const resolveVenuePhoto = (u) => (typeof u === 'string' && u.startsWith('/api/') ? `${BASE_URL}${u}` : u || null);

// The venue detail hero painted a navy gradient over itself instead.
/* Both moved to src/lib/venuePhoto.js so the chat module can reach the
   placeholder too. Imported above. */

// escapeHtml moved to components/map/MapLibreMapView.js on 2026-09-13, with
// the two raw HTML sinks it existed for. It escaped a user-derived string
// before it was interpolated into innerHTML, and the only sinks in this file
// were the MapLibre marker label and the member popup, both of which went with
// the component. A helper whose last reader leaves is boot weight for a
// surface that is no longer here.

// Four values in this file are third-party URLs that arrive over the API and go
// straight into a navigation sink: a venue's `website`, `menu_url` and
// `google_maps_url` (Google Places) and an event's `url` (Ticketmaster). None of
// them was checked. React strips a `javascript:` href with a warning, but
// `window.open('javascript:…')` is NOT React's to strip — it runs in this
// origin — and that is the sink the Tickets button uses.
const httpUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);

// The same link, opened without a handle back to this window.
const openExternal = (u) => {
  const url = httpUrl(u);
  if (!url || typeof window === 'undefined' || typeof window.open !== 'function') return false;
  window.open(url, '_blank', 'noopener,noreferrer');
  return true;
};

// Chat photos travel INSIDE the message body as a data: URL, on whichever transport is
// up.
const CHAT_IMAGE_MAX_EDGE = 1600;
const CHAT_IMAGE_MAX_CHARS = 700 * 1024;
// What a PICKED file may weigh before it is read.
const PICKED_PHOTO_MAX_MB = 25;
const PICKED_PHOTO_MAX_BYTES = PICKED_PHOTO_MAX_MB * 1024 * 1024;
const PICKED_PHOTO_TOO_BIG = `That photo is too big. Pick one under ${PICKED_PHOTO_MAX_MB} MB.`;
// What the in-chat viewfinder asks its track for. Module scope so the hook
// that uses it keeps a stable dependency list.
const CAMERA_RES = { width: { ideal: 2560 }, height: { ideal: 1440 } };
const CHAT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const dataUrlMime = (u) => (typeof u === 'string' ? ((/^data:([^;,]+)[;,]/.exec(u) || [])[1] || '') : '');

// The small twin prepareChatImage's output gets at SEND time.
const CHAT_THUMB_MAX_EDGE = 360;
const CHAT_THUMB_MAX_CHARS = 88 * 1024;
const makeChatThumb = (dataUrl) => new Promise((resolve) => {
  try {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) { resolve(null); return; }
    const img = new Image();
    img.onload = () => {
      try {
        const longest = Math.max(img.naturalWidth, img.naturalHeight);
        if (!longest) { resolve(null); return; }
        const scale = Math.min(1, CHAT_THUMB_MAX_EDGE / longest);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) { resolve(null); return; }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        let out = canvas.toDataURL('image/jpeg', 0.6);
        if (out.length > CHAT_THUMB_MAX_CHARS) out = canvas.toDataURL('image/jpeg', 0.45);
        resolve(out.length > CHAT_THUMB_MAX_CHARS ? null : out);
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  } catch { resolve(null); }
});

const prepareChatImage = (dataUrl) => new Promise((resolve) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    resolve({ error: "That photo couldn't be read. Try another one." });
    return;
  }
  const mime = dataUrlMime(dataUrl);
  // Already small enough and already a format the server accepts: leave it
  // alone. Re-encoding a photo that does not need it only costs quality.
  if (dataUrl.length <= CHAT_IMAGE_MAX_CHARS && CHAT_IMAGE_TYPES.includes(mime)) {
    resolve({ dataUrl });
    return;
  }
  // An animated GIF is refused server-side on purpose.
  if (mime === 'image/gif') {
    resolve({ error: 'That GIF is too big to send. Try one under 1 MB.' });
    return;
  }
  const img = new Image();
  img.onload = () => {
    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    if (!longest) {
      resolve({ error: "That photo couldn't be read. Try another one." });
      return;
    }
    const scale = Math.min(1, CHAT_IMAGE_MAX_EDGE / longest);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      resolve({ error: "That photo couldn't be prepared. Try another one." });
      return;
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let out = canvas.toDataURL('image/jpeg', 0.82);
    // Step down in small increments rather than in thirds.
    for (let q = 0.74; out.length > CHAT_IMAGE_MAX_CHARS && q >= 0.4; q -= 0.08) {
      out = canvas.toDataURL('image/jpeg', q);
    }
    if (out.length > CHAT_IMAGE_MAX_CHARS) {
      resolve({ error: 'That photo is too big to send. Try a smaller one.' });
      return;
    }
    resolve({ dataUrl: out });
  };
  img.onerror = () => resolve({ error: "That photo couldn't be read. Try another one." });
  img.src = dataUrl;
});

// Does this optimistic bubble (or pending send) describe the row the server just echoed
// back?
const sameSend = (local, server) => {
  if (!local || !server) return false;
  const localImage = local.image_url || local.image || null;
  const trim = (v) => (typeof v === 'string' ? v.trim() : '');
  // PRESENCE, not equality. The server strips EXIF and tEXt and re-encodes
  // when it removes anything, so an already-compressed photo comes back as
  // different bytes than were sent. The echo then matched nothing: the photo
  // rendered twice, and thirty seconds later the first copy said "Didn't send.
  const serverHasImage = !!(server.image_url || server.thumb_url || server.thumb || null);
  return trim(local.text) === trim(server.message_text)
    && (local.message_type || 'text') === (server.message_type || 'text')
    && !!localImage === serverHasImage;
};

// Message and DM primary keys are SERIAL, i.e. int4.
const SERVER_ID_MAX = 2147483647;
const isServerId = (id) => typeof id === 'number' && Number.isInteger(id) && id > 0 && id <= SERVER_ID_MAX;

// This send's own name, minted once per send and handed to both transports.
const newClientId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

// Does this echo belong to this pending send or bubble?
const echoMatches = (local, server) => {
  const echoId = server && typeof server.client_id === 'string' && server.client_id ? server.client_id : null;
  if (echoId) return !!local && local.clientId === echoId;
  return sameSend(local, server);
};

// The newest row the server has issued among these, 0 when there is none.
const newestServerId = (messages) => {
  let newest = 0;
  for (const m of messages || []) if (isServerId(m.id) && m.id > newest) newest = m.id;
  return newest;
};

// Matching text is the same words whichever bubble it settles; a matching photo row is
// not the same picture.
const sendLandedAs = (bubble, row) => {
  const own = bubble.senderId != null && row.senderId != null
    ? String(row.senderId) === String(bubble.senderId)
    : row.sender === 'You';
  if (!own) return false;
  if (bubble.clientId != null && row.clientId != null) return row.clientId === bubble.clientId;
  // A bubble from before this field existed has no mark, and keeps the old
  // content match, narrowed to the caller's own rows.
  if (typeof bubble.afterId === 'number' && !(row.id > bubble.afterId)) return false;
  if (bubble.image_url || bubble.image || bubble.message_type === 'image') {
    return bubble.clientId != null && row.clientId === bubble.clientId;
  }
  return sameSend(bubble, {
    message_text: row.text,
    message_type: row.message_type,
    image_url: row.image_url || row.image || null,
    thumb: row.thumb || row.thumb_url || null,
  });
};

// The unsettled bubbles a history has accounted for, as a Set of the bubbles.
const landedSends = (bubbles, history, heldIds) => {
  const landed = new Set();
  const claimed = new Set(heldIds || []);
  for (const b of bubbles || []) {
    for (const h of history || []) {
      if (!isServerId(h.id) || claimed.has(h.id) || !sendLandedAs(b, h)) continue;
      claimed.add(h.id);
      landed.add(b);
      break;
    }
  }
  return landed;
};

// The on-screen order is the server's order, once two rows both have ids.
const orderByServerId = (messages) => {
  if (!Array.isArray(messages) || messages.length < 2) return messages;
  let last = 0;
  let inOrder = true;
  for (const m of messages) {
    if (!isServerId(m.id)) continue;
    if (m.id < last) { inOrder = false; break; }
    last = m.id;
  }
  if (inOrder) return messages;
  const lead = [];
  const runs = [];
  for (const m of messages) {
    if (isServerId(m.id)) runs.push({ id: m.id, rows: [m] });
    else if (runs.length > 0) runs[runs.length - 1].rows.push(m);
    else lead.push(m);
  }
  runs.sort((a, b) => a.id - b.id);
  return [...lead, ...runs.flatMap((r) => r.rows)];
};

// `kind` keeps flock ids and DM ids apart, since the two tables number independently; a
// block is kind-less, because it covers both.
const retractedSince = (log, since, kind) => {
  let ids = null;
  let senders = null;
  for (const e of log || []) {
    if (!(e.seq > since)) continue;
    if (e.senderId != null) (senders || (senders = new Set())).add(String(e.senderId));
    else if (e.kind === kind && e.messageId != null) (ids || (ids = new Set())).add(String(e.messageId));
  }
  return ids || senders ? { ids: ids || new Set(), senders: senders || new Set() } : null;
};

// The ids among these rows that a retraction covers: named outright, or sent
// by somebody blocked since the read began.
const retractedIdsIn = (rows, drop) => {
  const gone = new Set(drop ? drop.ids : []);
  if (!drop) return gone;
  for (const r of rows || []) {
    if (r && r.senderId != null && drop.senders.has(String(r.senderId))) gone.add(String(r.id));
  }
  return gone;
};

// Is this quote (or pin) of something said by one of these senders?
const saidByAny = (senderId, senders) => senderId != null && senders.has(String(senderId));

// A live row minus its quote when the quoted words are somebody's who is blocked.
const withoutBlockedQuote = (row, blocked) => (row && row.reply_to && saidByAny(row.reply_to.senderId, blocked)
  ? { ...row, reply_to: null }
  : row);

// Those rows gone, and every quote of them emptied, the way a takedown or an unsend
// clears them live.
const dropRetracted = (rows, drop) => {
  if (!drop || !Array.isArray(rows) || rows.length === 0) return rows;
  const gone = retractedIdsIn(rows, drop);
  if (gone.size === 0 && drop.senders.size === 0) return rows;
  let touched = false;
  const kept = [];
  for (const r of rows) {
    if (gone.has(String(r.id))) { touched = true; continue; }
    if (r.reply_to && (gone.has(String(r.reply_to.id)) || saidByAny(r.reply_to.senderId, drop.senders))) {
      touched = true;
      kept.push({ ...r, reply_to: null });
      continue;
    }
    kept.push(r);
  }
  return touched ? kept : rows;
};

const dropRetractedPins = (pins, gone, drop) => {
  if (!drop || !Array.isArray(pins) || pins.length === 0) return pins;
  const kept = pins.filter(p => !gone.has(String(p.messageId != null ? p.messageId : p.id))
    && !saidByAny(p.senderId, drop.senders));
  return kept.length === pins.length ? pins : kept;
};

// One retraction into that log: { kind, messageId } for an unsend or a takedown, {
// senderId } for a block.
const noteRetraction = (ref, entry) => {
  const r = ref.current;
  r.seq += 1;
  r.log.push({ ...entry, seq: r.seq });
  if (r.log.length > 200) r.log.splice(0, r.log.length - 200);
};

// 1. Sends the server never confirmed. Carry those forward — otherwise
//    stepping out of a chat and back in silently deletes a failed photo and
//    the retry attached to it — minus any the history now contains, which is
//    the case where the send actually landed while the client was giving up on
//    it. (This was `keepUnsettled`.)
const mapDmRow = (m, myId) => ({
  id: m.id,
  sender: String(m.sender_id) === String(myId) ? 'You' : (m.sender_name || 'Unknown'),
  senderId: m.sender_id,
  text: m.message_text,
  time: localeTime(new Date(m.created_at), [], { hour: 'numeric', minute: '2-digit' }),
  // Raw instant beside the formatted time: the day separators need a date,
  // and a formatted "9:41 PM" cannot say which night it belongs to.
  sentAt: m.created_at || null,
  message_type: m.message_type || 'text',
  venue_data: m.venue_data,
  image_url: m.image_url,
  thumb_url: m.thumb_url || null,
  reactions: m.reactions || [],
  // `senderId` is the quoted author's, as on mapFlockRow's quote, so a block can empty a
  // quote of their words (withoutBlockedQuote).
  reply_to: m.reply_to
    ? { id: m.reply_to.id, text: m.reply_to.message_text, sender: m.reply_to.sender_name, senderId: m.reply_to.sender_id != null ? m.reply_to.sender_id : null }
    : null,
  // The receipt (migration 065), carried through verbatim and never invented.
  status: m.status || null,
  // The id this account's own app gave the send. The server keeps it on the
  // row and returns it on the reader's own rows only; it is what ties a bubble
  // still waiting for its echo to the row it became (sendLandedAs).
  ...(m.client_id ? { clientId: m.client_id } : {}),
});

// The bubble for a first message the server is holding on a friend request, as
// GET /api/dm names it (lib/firstMessage.js foldWaiting).
const waitingBubble = (w, myId) => asWaiting({
  id: `temp-first-${w.userId}`,
  sender: 'You',
  senderId: myId,
  text: w.message,
  time: localeTime(new Date(w.sentAt), [], { hour: 'numeric', minute: '2-digit' }),
  sentAt: w.sentAt || null,
  message_type: 'text',
  venue_data: null,
  image_url: null,
  reactions: [],
  reply_to: null,
  ...(w.clientId ? { clientId: w.clientId } : {}),
}, Date.now());

const mapFlockRow = (m, myId) => ({
  id: m.id,
  sender: String(m.sender_id) === String(myId) ? 'You' : (m.sender_name || 'Unknown'),
  senderId: m.sender_id,
  senderImage: m.sender_image || null,
  time: localeTime(new Date(m.created_at), [], { hour: 'numeric', minute: '2-digit' }),
  sentAt: m.created_at || null,
  text: m.message_text,
  message_type: m.message_type || 'text',
  venue_data: m.venue_data || null,
  thumb: m.thumb_url || null,
  // Keep the whole reaction row, not just its emoji.
  reactions: m.reactions || [],
  // The flock twin of the DM receipt, plus the one thing a group has that a one-to-one
  // thread does not: WHO.
  status: m.status || null,
  openedBy: m.openedBy || null,
  // The id this account's own app gave the send. The server keeps it on the
  // row and returns it on the reader's own rows only; it is what ties a bubble
  // still waiting for its echo to the row it became (sendLandedAs).
  ...(m.client_id ? { clientId: m.client_id } : {}),
  // WHICH plan event this row records (migration 067), when it records one.
  system_kind: m.system_kind || null,
  // The quote, flattened to the same three names mapDmRow uses so MessageRow draws a
  // flock reply and a DM reply through one code path.
  reply_to: m.reply_to
    ? {
      id: m.reply_to.id,
      text: m.reply_to.message_text,
      sender: m.reply_to.sender_name,
      senderId: m.reply_to.sender_id != null ? m.reply_to.sender_id : null,
      message_type: m.reply_to.message_type || 'text',
    }
    : null,
  ...(m.image_url ? { image: m.image_url } : {}),
});

// Put an older page in front of what is on screen, dropping anything already
// there. The cursor is exclusive server-side, so an overlap can only come from
// a row that arrived between the two reads, which belongs where it already is.
const prependOlder = (current, older) => {
  const have = new Set((current || []).map(m => m.id));
  const fresh = (older || []).filter(m => !have.has(m.id));
  return fresh.length === 0 ? current : [...fresh, ...(current || [])];
};

// The oldest row on screen that the server actually gave us an id for. Pending
// and failed bubbles carry temp string ids and can never be a cursor.
const oldestServerId = (messages) => {
  let oldest = null;
  for (const m of messages || []) {
    if (!isServerId(m.id)) continue;
    if (oldest === null || m.id < oldest) oldest = m.id;
  }
  return oldest;
};

// What both message routes return when no `limit` is given.
const DM_PAGE_SIZE = 50;

const heldServerIds = (messages) => {
  const held = new Set();
  for (const m of messages || []) if (!m.pending && !m.failed && isServerId(m.id)) held.add(m.id);
  return held;
};

// 'whole': the server sent less than a full page, so it has nothing older.
const pageAgainstHeld = (history, held) => {
  if (!held) return null;
  const rows = history || [];
  if (rows.length < DM_PAGE_SIZE) return 'whole';
  return rows.some((h) => held.has(h.id)) ? 'joins' : 'gap';
};

// A conversation the snapshot does not have held nothing then.
const heldBeforeDrop = (snapshot, { flockId = null, dmId = null } = {}) => {
  if (!snapshot) return new Set();
  const conv = flockId != null
    ? (snapshot.flocks || []).find((f) => f.id === flockId)
    : (snapshot.dms || []).find((d) => d.userId === dmId);
  return heldServerIds(conv && conv.messages);
};

// `reach` is what point 3 measures the page against, `held` unless the caller knows
// better (heldBeforeDrop).
const mergeHistory = (local, history, { keepOlder = false, drop = null, held = null, reach = held } = {}) => {
  const hist = dropRetracted(history || [], drop);
  const mine = local || [];
  // A first message waiting on a friend request is no more settled than one
  // still sending: the server holds it, and not in the conversation.
  const settled = (m) => !m.pending && !m.failed && !m.waiting;
  // Point 1 above, decided by sendLandedAs: the caller's own row, issued after
  // the send began, one row per send, never a row already on screen.
  const waiting = mine.filter((m) => !settled(m));
  const landed = landedSends(waiting, hist, mine.filter((m) => settled(m) && isServerId(m.id)).map((m) => m.id));
  const unsettled = waiting.filter((m) => !landed.has(m));

  let oldestId = null;
  let newestId = null;
  for (const h of hist) {
    if (!isServerId(h.id)) continue;
    if (oldestId === null || h.id < oldestId) oldestId = h.id;
    if (newestId === null || h.id > newestId) newestId = h.id;
  }
  // An empty history says nothing about ordering, so nothing is positioned against it.
  if (newestId === null) {
    let newestHeld = null;
    for (const id of held || []) if (newestHeld === null || id > newestHeld) newestHeld = id;
    const since = held
      ? mine.filter((m) => settled(m) && isServerId(m.id) && (newestHeld === null || m.id > newestHeld))
      : [];
    return [...hist, ...since, ...unsettled];
  }

  // Point 3: scrollback stays only under a page that reaches it.
  const place = pageAgainstHeld(history, reach);
  const older = keepOlder && (place === null || place === 'joins')
    ? mine.filter((m) => settled(m) && isServerId(m.id) && m.id < oldestId)
    : [];
  // Point 2: newer than the page, and not on screen when the read went out.
  const newer = mine.filter((m) => settled(m) && isServerId(m.id) && m.id > newestId && !(held && held.has(m.id)));
  return [...older, ...hist, ...newer, ...unsettled];
};

// On a phone a reload is the ordinary case, not an unusual one: the tab refreshes, iOS
// evicts the web view, the person closes Flock and reopens it.
const FAILED_MSG_KEY = 'flock_failed_msgs';
const readFailedStore = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(FAILED_MSG_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
};
const writeFailedStore = (store) => {
  try { localStorage.setItem(FAILED_MSG_KEY, JSON.stringify(store)); } catch { /* quota or blocked storage: the failed bubble still lives in state this session */ }
};
const readFailedFlockMessages = (flockId) => {
  const list = readFailedStore()[String(flockId)];
  return Array.isArray(list) ? list : [];
};
const writeFailedFlockMessages = (flockId, list) => {
  const store = readFailedStore();
  if (list && list.length) store[String(flockId)] = list;
  else delete store[String(flockId)];
  writeFailedStore(store);
};
const persistFailedFlockMessage = (flockId, msg) => {
  const list = readFailedFlockMessages(flockId).filter((m) => m.id !== msg.id);
  list.push(msg);
  writeFailedFlockMessages(flockId, list);
};
const removeFailedFlockMessage = (flockId, id) => {
  writeFailedFlockMessages(flockId, readFailedFlockMessages(flockId).filter((m) => m.id !== id));
};

// How often the socket's liveness is sampled, and how close together two
// history reads of the SAME conversation are allowed to be. See the reconnect
// catch-up in App for why liveness is polled rather than subscribed to.
const SOCKET_SAMPLE_MS = 2000;
const CATCHUP_MIN_GAP_MS = 12000;

// The typist says "typing" again every TYPING_REFRESH_MS while they keep going, and a
// name nobody has refreshed for TYPING_EXPIRE_MS comes off the screen on its own.
const TYPING_REFRESH_MS = 3000;
// The flock chat's typing label from the names the listener holds:
// "Sam", "Sam and Alex", "Sam and 2 others", or '' when nobody is typing.
const typingLabel = (names) => (names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : names.length > 2 ? `${names[0]} and ${names.length - 1} others` : '');
// What the Plans calendar is handed for plans while Plans is not the tab.
const NO_FLOCK_EVENTS = [];
const TYPING_EXPIRE_MS = 6000;

// One-line summary of a message for the places that can only show one line: the
// conversation list, the reply bar, a quoted reply.
const messagePreview = (m) => {
  if (!m) return '';
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  if (text) return text;
  if (m.message_type === 'venue_card' || m.venue_data) return 'Venue';
  // A thumbnail counts: a live row and a history row both carry a photo as its
  // thumbnail alone, with image_url null.
  if (m.message_type === 'image' || m.image_url || m.image || m.thumb_url || m.thumb || m.hadContent) return 'Photo';
  return '';
};

const NOT_CONNECTED_HINT = /connected with/i;

// The highest server id among messages somebody ELSE sent.
const withVenueCrowd = (list, placeId, score, label) => {
  let changed = false;
  const next = list.map((v) => {
    if (v.place_id !== placeId) return v;
    const nextLabel = label || v.crowdLabel;
    if (v.crowd === score && v.crowdLabel === nextLabel) return v;
    changed = true;
    return { ...v, crowd: score, crowdLabel: nextLabel };
  });
  return changed ? next : list;
};

// A device fix, stamped with when it arrived (see deviceFixRef in the app).
const stampFix = (lat, lng) => ({ lat, lng, at: Date.now() });
// How old that fix may be and still start a live location share without asking
// for a new one. A minute: past that, the person may well be somewhere else.
const SHARE_FIX_FRESH_MS = 60 * 1000;

// Roost's own advice for a slow night is one fixed reason to come in every
// Monday, and the menu could not say it: a Monday quiz night posted as
// "Weekdays" or went under Custom. They are worded like Weekdays and Weekends,
// so the deal line reads "Quiz night · All Day · Mondays". The server takes
// them as it takes any days (free text, 60 characters), and the drink-deal
// rule reads them like any other words: a day's name is never a drink word.
const PROMO_TIME_SLOTS = ['Happy Hour', 'Late Night', 'Weekend Brunch', 'All Day'];
const PROMO_DAYS = ['Daily', 'Weekdays', 'Weekends', 'Fri-Sun', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

const newestFromOthers = (messages) => {
  let newest = null;
  for (const m of messages || []) {
    if (!m || m.sender === 'You') continue;
    if (!isServerId(m.id)) continue;
    if (newest === null || m.id > newest) newest = m.id;
  }
  return newest;
};

// One clock for every conversation row.
const conversationStamp = (value) => {
  if (!value) return '';
  const then = new Date(value);
  if (Number.isNaN(then.getTime())) return '';
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (then >= midnight) return localeTime(then, [], { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(midnight.getTime() - 24 * 60 * 60 * 1000);
  if (then >= yesterday) return 'Yesterday';
  return localeDate(then, [], { month: 'short', day: 'numeric' });
};

// Reporting needs the number, because POST /api/reports validates content_id as an
// integer.
const guestRsvpId = (g) => {
  const raw = g?.guest_id != null
    ? g.guest_id
    : String(g?.id ?? g?.guestId ?? '').replace(/^guest:/, '');
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// A NAME IS NOT WHO YOU ARE. A names array was read as "the one that matches
// my display name is me", and names are not unique: with two members called
// Alex, the other Alex's vote came back as 'You', "needs your vote" cleared
// for somebody who had not voted, and the quick vote refused that venue
// because the row already said You. The server now says which row holds the
// reader's own vote (`mine`, backend routes/venues.js tailorVotes), so on a
// names row exactly one matching name becomes 'You', and only on that row;
// a second Alex on the same row stays Alex. The name match is kept only for a
// payload without `mine`, which is a server from before it.
//
// THE COUNT ON A ROW IS THE SERVER'S. vote_count is the member votes plus the
// guest-link votes as the server WEIGHS them: a venue's guest votes count for
// at most the number of member votes cast on the whole plan, and a tie breaks
// toward the venue the members picked (routes/venues.js collectVoteRows and
// tailorVotes). This dropped vote_count and voteTotal added the names to the
// RAW guest_count instead, so three members on one venue and four link RSVPs
// on another read 3 to 4 here while the server had them level with the
// members' pick on top. One person holding the share link outvoted the whole
// roster on every screen that shows a leader, which is the thing the cap
// exists to stop. guest_count stays raw on the row because it is a headcount
// ("and 4 guests"), not a weight.
const normalizeVotes = (raw, me, previous = []) => {
  if (!Array.isArray(raw)) return Array.isArray(previous) ? previous : [];
  const myId = me?.id != null ? String(me.id) : null;
  const myName = me?.name || null;
  return raw
    .map((v) => {
      const venue = v.venue || v.venue_name || '';
      const prior = (Array.isArray(previous) ? previous : []).find((p) => p.venue === venue);
      let meLeft = typeof v.mine === 'boolean' ? (v.mine ? 1 : 0) : null;
      const voters = (v.voters || []).map((p) => {
        if (typeof p === 'string') {
          if (!myName || p !== myName || meLeft === 0) return p;
          if (meLeft !== null) meLeft -= 1;
          return 'You';
        }
        if (!p || typeof p !== 'object') return '';
        if (myId != null && String(p.id) === myId) return 'You';
        return p.name || '';
      }).filter(Boolean);
      const guestCount = Number(v.guest_count ?? v.guestCount ?? 0) || 0;
      const counted = v.vote_count == null ? NaN : Number(v.vote_count);
      const deal = v.deal && typeof v.deal === 'object' && typeof v.deal.title === 'string' && v.deal.title.trim()
        ? v.deal
        : null;
      return {
        venue,
        type: v.type || prior?.type || 'Venue',
        place_id: v.place_id || v.venue_id || prior?.place_id || null,
        voters,
        guestCount,
        unnamedVotes: Number.isFinite(counted) ? Math.max(0, counted - voters.length) : guestCount,
        ...(deal ? { deal } : {}),
      };
    })
    .filter((v) => v.venue);
};

// Rank by this with a STABLE sort and nothing else.
const voteTotal = (v) => (v?.voters?.length || 0) + (v?.unnamedVotes ?? (v?.guestCount || 0));

// Has the person reading this screen already voted in this flock?
const hasCastMyVote = (flock) => (flock?.votes || []).some(v => (v?.voters || []).includes('You'));

// "1 members" was on screen in three places. One label, counted once.
const memberCountLabel = (flock) => {
  const n = (Array.isArray(flock?.members) && flock.members.length) || flock?.memberCount || flock?.member_count || 0;
  return `${n} member${n === 1 ? '' : 's'}`;
};

/*
   WHEN. The create screen and the flock "Details" panel both pick a day
   from a relative chip ("Tonight", "This Weekend") and an hour from a
   chip ("9 PM"). Neither of those is a timestamp, and for a long time
   neither of them was sent: every flock landed with event_time NULL,
   which is why they all read "TBD" and never reached the Plans calendar.
*/
/* The two plan-time choice lists went to components/ui/FormBits.js with the
   form primitives, for the same reason and to the same two readers. */

const parseHourChoice = (label) => {
  const m = /^\s*(\d{1,2})\s*(AM|PM)\s*$/i.exec(String(label || ''));
  if (!m) return 21;
  const h = parseInt(m[1], 10) % 12;
  return /pm/i.test(m[2]) ? h + 12 : h;
};

// Money for a card: whole dollars stay whole, cents print as cents ($39.50,
// not $39.5).
const fmtMoney = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(2));

const resolveEventTime = (dayLabel, hourLabel, now = new Date()) => {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parseHourChoice(hourLabel), 0, 0, 0);
  switch (dayLabel) {
    case 'Tomorrow':
      d.setDate(d.getDate() + 1);
      break;
    case 'This Weekend': {
      const day = d.getDay(); // 0 Sun … 6 Sat
      if (day === 6 || day === 0) {
        // Already the weekend. Keep today unless that hour is behind us: then
        // Sunday from a Saturday, and the next Saturday from a Sunday.
        if (d <= now) d.setDate(d.getDate() + (day === 6 ? 1 : 6));
      } else {
        d.setDate(d.getDate() + ((6 - day + 7) % 7));
      }
      break;
    }
    case 'Next Week':
      d.setDate(d.getDate() + 7);
      break;
    case 'Tonight':
    default:
      // A "tonight" slot that has already gone by means tomorrow night.
      if (d <= now) d.setDate(d.getDate() + 1);
      break;
  }
  return d;
};

// One label for a flock's time, used by every surface that shows one.
const formatEventTime = (iso) => {
  if (!iso) return 'TBD';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'TBD';
  // Weekday alone is ambiguous past one week: a Next Week plan read "Wed 9:00 PM"
  // everywhere, identical to tonight's Wednesday.
  if (d.getTime() - Date.now() > 6 * 24 * 3600 * 1000) {
    return localeDateTime(d, [], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  return localeDateTime(d, [], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
};

/* The momentum meter's stages and their picker (MOMENTUM_STAGES and
   momentumStageKey) lived here, and were the only reader of a score the
   server still sends as flock.momentum. The meter left the chat header on
   2026-09-05 and the plan screen on 2026-11-06, where its stage word read
   "Ready" beside a "Planning" badge and each of its signals repeated a fact
   the screen already showed (screens/FlockDetail.js, "EACH FACT ONCE"). With
   no meter anywhere the two went too. flock.momentum stays on the flock:
   App.js still reads momentum.accepted for the going count. */

/* List skeleton Three cards in the shape of the rows they stand in for. */
const ListSkeleton = ({ count = 3, thumb = 46, thumbRadius = 'var(--r-md)', label = 'Loading' }) => (
  <div role="status" aria-label={label}>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} style={{ display: 'flex', gap: '12px', padding: '12px', marginBottom: '10px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)' }}>
        <div className="skeleton" style={{ width: `${thumb}px`, height: `${thumb}px`, borderRadius: thumbRadius, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0, paddingTop: '4px' }}>
          <div className="skeleton" style={{ width: '60%', height: '14px', borderRadius: '4px', marginBottom: '8px' }} />
          <div className="skeleton" style={{ width: '40%', height: '11px', borderRadius: '4px', marginBottom: '10px' }} />
          <div className="skeleton" style={{ width: '80%', height: '10px', borderRadius: '4px' }} />
        </div>
      </div>
    ))}
  </div>
);

/* Chat skeleton The same argument as ListSkeleton, one screen further in. */
const ChatSkeleton = ({ label = 'Loading messages' }) => (
  <div role="status" aria-label={label} style={{ padding: '4px 0' }}>
    {[
      { mine: false, w: '62%' },
      { mine: true, w: '48%' },
      { mine: false, w: '72%' },
      { mine: true, w: '38%' },
    ].map((row, i) => (
      <div key={i} style={{ display: 'flex', gap: '10px', marginBottom: '14px', flexDirection: row.mine ? 'row-reverse' : 'row' }}>
        <div className="skeleton" style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', flexShrink: 0 }} />
        <div className="skeleton" style={{ width: row.w, height: '38px', borderRadius: 'var(--r-lg)' }} />
      </div>
    ))}
  </div>
);

/* The name and the state in the header are bars, because the name is exactly what has not
   arrived. */
export const OpeningScreenSkeleton = ({ kind, label, colors, onBack }) => {
  if (kind === 'plan') {
    // screens/FlockDetail.js: the round back button, the name and host lines,
    // the status pill and the time pill (the time in full, so the wider of
    // the two), then the Going card in the scroll area.
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
        <div style={{ background: colors.navyBg, padding: '16px', paddingTop: '20px', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
            <button className="hit44 plan-head-control" aria-label="Back to your plans" onClick={onBack} style={{ width: '36px', height: '36px', borderRadius: '50%', background: 'rgba(255,255,255,0.16)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft('white', 16)}</button>
            <div aria-hidden="true" style={{ flex: 1, minWidth: 0 }}>
              <SkeletonBar dark width="55%" height={18} radius="var(--r-xs)" style={{ margin: '2px 0 3px' }} />
              <SkeletonBar dark width="40%" height={13} style={{ margin: '5px 0 1px' }} />
            </div>
          </div>
          <div aria-hidden="true" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <SkeletonBar dark width={78} height={24} radius="var(--r-pill)" />
            <SkeletonBar dark width={150} height={24} radius="var(--r-pill)" />
          </div>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', padding: '14px' }}>
          <div style={{ backgroundColor: 'var(--bg-card)', borderRadius: 'var(--r-lg)', padding: '12px 16px', boxShadow: 'var(--card-shadow)', border: 'var(--card-border)' }}>
            <SkeletonBar width={92} height={16} style={{ margin: '0 0 14px' }} />
            <RosterSkeleton label={label} />
          </div>
        </div>
      </div>
    );
  }
  // screens/ChatDetail.js's header, and DmDetail.js's with the face beside the name: the
  // back arrow, the name (and for a plan its state line), the round menu button.
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-card-solid)' }}>
      <div style={{ padding: '6px 10px 5px 4px', background: colors.navyBg, flexShrink: 0, boxShadow: '0 2px 10px rgba(0,0,0,0.1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button aria-label="Back" className="hit44" onClick={onBack} style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', background: 'none', border: 'none', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft('white', 20)}</button>
          {kind === 'dm' ? <SkeletonCircle dark size={34} /> : null}
          <div aria-hidden="true" style={{ flex: 1, minWidth: 0, padding: '0 2px' }}>
            {kind === 'dm' ? (
              <SkeletonBar dark width="45%" height={17} radius="var(--r-xs)" style={{ margin: '4px 0' }} />
            ) : (
              <>
                <SkeletonBar dark width="50%" height={17} radius="var(--r-xs)" style={{ margin: '3px 0' }} />
                <SkeletonBar dark width="38%" height={10} style={{ margin: '5px 0 2px' }} />
              </>
            )}
          </div>
          <SkeletonCircle dark size={34} />
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', padding: '12px' }}>
        <ChatSkeleton label={label} />
      </div>
    </div>
  );
};

/* In practice almost never seen: warmScreenChunks fetches these on idle, so a tap
   normally resolves from the module cache with no suspend at all. */
const ScreenChunkFallback = ({ chat = false }) => (
  <div
    role="status"
    aria-label="Loading"
    style={{
      height: '100%',
      backgroundColor: chat ? 'var(--bg-card-solid)' : 'var(--bg-primary)',
      padding: chat ? '12px' : 0,
    }}
  >
    {chat ? <ChatSkeleton /> : null}
  </div>
);

/* Flock tile The 46px square next to a flock in the Messages list. */
const FLOCK_TILE_SWATCHES = [
  { bg: '#1e293b', fg: '#f1ede0' }, // navy
  { bg: '#2d5a87', fg: '#f1ede0' }, // steel
  { bg: '#e8e0d5', fg: '#1e293b' }, // cream
  { bg: '#c8b696', fg: '#1e293b' }, // sand
];

const flockTileSwatch = (flockId) => {
  const seed = String(flockId || '');
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return FLOCK_TILE_SWATCHES[hash % FLOCK_TILE_SWATCHES.length];
};

const flockTileInitial = (name) => {
  const ch = String(name || '').trim().charAt(0);
  return ch ? ch.toUpperCase() : '?';
};

// backend/services/crowdEngine.js getLabel() owns these five bands and these
// cut points. This file used to carry FIVE different local ladders, most of
// them three bands, so the same score of 65 read "Moderate" in the venue
// sheet, "Busy" in the search row and "Very Busy" in the alternatives list,
// while the website called it "Busy". Same story for the colour: a 65 was red
// on the site and amber in the app because the app's threshold was 70.
const CROWD_FRESH_MS = 5 * 60 * 1000;
const CROWD_SCORE_TTL_MS = 30 * 60 * 1000;
const lockedCrowdPrediction = (placeId, at) => ({ placeId, score: null, label: null, crowdLocked: true, fetchedAt: at });
// An owner's live reading carries its expiry; a list row must not print
// the owner's number past it (Explore audit, 2026-09-05).
const ownerReportShown = (prediction) => prediction?.confidenceBasis === 'owner_report'
  && !!prediction?.ownerReport
  && (!prediction.ownerReport.expiresAt || Date.parse(prediction.ownerReport.expiresAt) > Date.now());
/* Moved to src/lib/crowd.js so the chat module can share it. Imported above. */
// Two hours closer together than this cannot be ordered by anything Flock
// has: on within-night hour pairs the model orders 62.7% right and the
// popular-times curve alone orders the same pairs 63.1% right, and inside ten
// points it is a coin flip (backend/scripts/ml/HOUR-RANKING-EVAL.md). Every
// server-side "which hour is better" decision refuses below this number, so
// any client that draws its own comparison has to refuse at the same one, or
// the card publishes a direction the sentence beside it declines to publish.
const HOUR_ORDERING_MIN_GAP = 10;

const crowdBandFor = (score) => {
  if (!Number.isFinite(score)) return null;
  if (score > 84) return 'red';
  if (score > 39) return 'amber';
  return 'green';
};

// The standard weight. `c` is the theme palette when a caller has it.
const crowdColorFor = (score, c) => {
  const band = crowdBandFor(score);
  if (!band) return null;
  if (band === 'red') return (c && c.red) || '#EF4444';
  if (band === 'amber') return (c && c.amber) || '#F59E0B';
  return '#22C55E';
};

// Words and percentages take these; the swatch beside them keeps the hue.
const crowdInkFor = (score, c) => {
  const band = crowdBandFor(score);
  if (!band) return null;
  if (band === 'red') return (c && c.redText) || 'var(--accent-red-text)';
  if (band === 'amber') return (c && c.amberText) || 'var(--accent-amber-text)';
  return 'var(--accent-green-text)';
};

// mapEase moved to components/map/MapLibreMapView.js on 2026-09-13, with the
// camera it was written for. It is the reduced-motion guard on flyTo, the one
// animation the global stylesheet cannot reach, and every call site it ever
// had was inside that component.

// The heavy weight, for a surface that fills a large area with the colour
// rather than tinting a dot or a word with it. The crowd scale above has
// exactly one shade per band, and a card-width block of #EF4444 reads as an
// alarm rather than a measurement, so the deep end comes from the accent
// tokens the app already uses to write the same three readings in text
// (`--accent-red-text` on "Projected busier than you tonight" is the same
// number in the same colour, two cards down). No new hex, and both themes are
// already resolved: the dark palette lightens these on purpose, because on a
// dark card the deep end of a hue is the unreadable one.
const crowdColorDeepFor = (score) => {
  const band = crowdBandFor(score);
  if (!band) return null;
  if (band === 'red') return 'var(--accent-red-text)';
  if (band === 'amber') return 'var(--accent-amber-text)';
  return 'var(--accent-green-text)';
};

// A score of 100 draws 55px at the chart's scale, so 60 is the smallest number that no
// projection can overflow.
const WEEK_BAR_WELL_PX = 60;

// The faint end of the week's ramp.
const WEEK_BAR_WEIGHT_MIN = 0.72;

// "Today, Hour by Hour" has the same well, for the same reason the week chart grew one.
const HOUR_BAR_WELL_PX = 50;

// The server owning the cap is the point; this half only has to stay inside it.
const AI_CHAT_MAX_MESSAGES = 24;
const AI_CHAT_MAX_MESSAGE_CHARS = 4000;

// The last `max` turns. The SAME array comes back when nothing had to go, so
// the ordinary short conversation allocates nothing.
const trimAiHistory = (messages, max = AI_CHAT_MAX_MESSAGES) => {
  if (!Array.isArray(messages)) return [];
  const limit = Number.isInteger(max) && max > 0 ? max : AI_CHAT_MAX_MESSAGES;
  return messages.length > limit ? messages.slice(-limit) : messages;
};

// Where Birdie's memory starts, as an index into the transcript on screen: the oldest
// message that will still be in the window after the visitor sends one more.
const aiMemoryCutIndex = (count, max = AI_CHAT_MAX_MESSAGES) => {
  const limit = Number.isInteger(max) && max > 0 ? max : AI_CHAT_MAX_MESSAGES;
  if (!Number.isInteger(count) || count < limit) return 0;
  return count - (limit - 1);
};

// When the box a reply closed opens again.
const aiResetsAtFromReply = (reply) => (reply && reply.remaining === 0
  && typeof reply.resetsAt === 'string' && Number.isFinite(Date.parse(reply.resetsAt)) ? reply.resetsAt : null);

// How long the timer that opens Birdie's box waits before it reads the meter: until just
// past the reset time, and once that has passed, half a minute.
const AI_RESET_RECHECK_MS = 30000;
const AI_RESET_MAX_WAIT_MS = 5 * 60 * 1000;
const aiResetWaitMs = (resetsAt, nowMs) => {
  const ms = Date.parse(resetsAt) - nowMs;
  return ms > 0 ? Math.min(ms + 1000, AI_RESET_MAX_WAIT_MS) : AI_RESET_RECHECK_MS;
};

// What actually goes on the wire: {role, text}.
const withoutFailedTry = (messages, text) => {
  const list = Array.isArray(messages) ? messages : [];
  const n = list.length;
  if (n < 2) return list;
  const last = list[n - 1];
  const asked = list[n - 2];
  if (!last || !last.error || last.retryOf !== text) return list;
  if (!asked || asked.role !== 'user' || asked.text !== text) return list;
  return list.slice(0, n - 2);
};

const toAiWireMessages = (messages) => (Array.isArray(messages) ? messages : []).filter((m) => !m?.error).map((m) => {
  let text = typeof m?.text === 'string' ? m.text : '';
  if (m?.role === 'assistant' && Array.isArray(m.venues) && m.venues.length > 0) {
    const fold = (value) => (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, 120)
      .split('[').join('(').split(']').join(')').split('"').join("'");
    const hours = (v) => (v.is_open === true ? 'open' : v.is_open === false ? 'closed' : 'hours unknown');
    text += '\n[Venues shown: ' + m.venues.map(v => `${fold(v.name)} (${fold(v.crowd_label) || 'crowd unknown'}, ${hours(v)})`).join(', ') + ']';
  }
  return {
    role: m?.role,
    text: text.length > AI_CHAT_MAX_MESSAGE_CHARS ? text.slice(0, AI_CHAT_MAX_MESSAGE_CHARS) : text,
  };
});

// Where the user is in the app, as Birdie's context goes on the wire.
const AI_CONTEXT_NAME_CHARS = 120;
const aiContextName = (value) => (typeof value === 'string' ? Array.from(value).slice(0, AI_CONTEXT_NAME_CHARS).join('') : value);
const toAiWireContext = (ctx) => {
  const c = ctx || {};
  const out = { screen: c.currentScreen, tab: c.currentTab };
  if (c.flock) {
    out.flock = {
      name: aiContextName(c.flock.name || c.flock.title),
      venue: c.flock.venue && c.flock.venue !== 'TBD' ? aiContextName(c.flock.venue) : null,
      status: c.flock.status || null,
    };
    // A saved flock's id only: a plan still being created has none, and goes without.
    if (Number.isInteger(c.flock.id) && c.flock.id > 0) out.flock.id = c.flock.id;
  }
  if (c.activeVenue) {
    out.venue = {
      name: aiContextName(c.activeVenue.name),
      place_id: c.activeVenue.place_id || null,
    };
  }
  return out;
};

// The venues birdie already carded, sent back with the next question (backend
// utils/birdieGrounding.js THE CARDS ALREADY SHOWN).
const AI_CARDED_MAX = 4;
const AI_CARDED_TYPES_MAX = 5;
const AI_CARDED_TYPE_CHARS = 60;
const AI_CARDED_DEAL_TITLE_CHARS = 80;
const AI_CARDED_DEAL_WHEN_CHARS = 60;
const AI_CARDED_PLACE_ID_CHARS = 200;
const aiCut = (value, n) => (typeof value === 'string' ? Array.from(value).slice(0, n).join('') : null);
const toAiCardedVenue = (v) => {
  const name = aiCut(v?.name, AI_CONTEXT_NAME_CHARS);
  if (!name || !name.trim()) return null;
  const out = { name };
  if (typeof v.place_id === 'string' && v.place_id && v.place_id.length <= AI_CARDED_PLACE_ID_CHARS) out.place_id = v.place_id;
  if (Array.isArray(v.types)) {
    out.types = v.types.filter((t) => typeof t === 'string' && t).slice(0, AI_CARDED_TYPES_MAX).map((t) => aiCut(t, AI_CARDED_TYPE_CHARS));
  }
  if (Number.isInteger(v.price_level) && v.price_level >= 0 && v.price_level <= 4) out.price_level = v.price_level;
  if (typeof v.rating === 'number' && Number.isFinite(v.rating) && v.rating >= 0 && v.rating <= 5) out.rating = v.rating;
  if (v.deal && typeof v.deal === 'object' && typeof v.deal.title === 'string' && v.deal.title.trim()) {
    out.deal = {
      title: aiCut(v.deal.title, AI_CARDED_DEAL_TITLE_CHARS),
      time_slot: aiCut(v.deal.time_slot, AI_CARDED_DEAL_WHEN_CHARS),
      days: aiCut(v.deal.days, AI_CARDED_DEAL_WHEN_CHARS),
    };
  }
  return out;
};
const toAiCarded = (messages) => {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (m?.role !== 'assistant' || m.error || !Array.isArray(m.venues) || m.venues.length === 0) continue;
    return m.venues.slice(0, AI_CARDED_MAX).map(toAiCardedVenue).filter(Boolean);
  }
  return [];
};


// How long the app has to disappear before we conclude the wallet app never opened.
const PAYMENT_HANDOFF_MS = 1500;

// One `methods` element reduced to what the UI can actually do with it.
const paymentRoutes = (method) => {
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const appUrl = str(method?.deepLink);
  const webUrl = str(method?.webLink);
  const instructions = str(method?.instructions);
  return {
    appUrl,
    webUrl,
    instructions,
    // A row with none of the three has nothing to do when it is tapped, so it is never
    // rendered as a control.
    actionable: !!(appUrl || webUrl || instructions),
  };
};

// "venmo.com", for the button that offers the web route by name. Anything that
// is not a parseable absolute URL has no name to show and gets none.
const paymentWebHost = (webUrl) => {
  if (typeof webUrl !== 'string' || !webUrl) return null;
  try {
    const host = new URL(webUrl).host.replace(/^www\./, '');
    return host || null;
  } catch (err) {
    return null;
  }
};

function attemptPaymentHandoff(method, options = {}) {
  const {
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null,
    timeoutMs = PAYMENT_HANDOFF_MS,
    onInstructions = () => {},
    onNoHandoff = () => {},
  } = options;

  const routes = paymentRoutes(method);
  const { appUrl, webUrl, instructions } = routes;
  const noop = () => {};
  if (!win || typeof win.open !== 'function') return noop;

  // No app to hand off to. Whatever is left IS the route, and it is taken
  // inside the tap rather than raced against anything.
  if (!appUrl) {
    if (webUrl) {
      win.open(webUrl, '_blank', 'noopener,noreferrer');
      return noop;
    }
    if (instructions) onInstructions(routes);
    return noop;
  }

  win.open(appUrl, '_blank');

  let settled = false;
  let timer = null;

  const cleanup = () => {
    if (timer !== null && typeof win.clearTimeout === 'function') win.clearTimeout(timer);
    timer = null;
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', onBackgrounded);
    }
    if (typeof win.removeEventListener === 'function') {
      win.removeEventListener('pagehide', onBackgrounded);
    }
  };

  function onBackgrounded(event) {
    if (settled) return;
    // visibilitychange fires on the way back too. Only the hidden edge means
    // something replaced the app on screen.
    if (event && event.type === 'visibilitychange' && doc && doc.visibilityState !== 'hidden') return;
    settled = true;
    cleanup();
  }

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onBackgrounded);
  }
  if (typeof win.addEventListener === 'function') {
    win.addEventListener('pagehide', onBackgrounded);
  }

  if (typeof win.setTimeout === 'function') {
    timer = win.setTimeout(() => {
      timer = null;
      if (settled) return;
      settled = true;
      const stillOnScreen = !doc || doc.visibilityState !== 'hidden';
      cleanup();
      if (stillOnScreen) onNoHandoff(routes);
    }, timeoutMs);
  }

  return () => {
    if (settled) return;
    settled = true;
    cleanup();
  };
}

// THE DISCOVER MAP moved to components/map/MapLibreMapView.js on 2026-09-13,
// and the basemap constants, the overlay layer builders and the pin helpers
// that lived under this banner went with it, because nothing outside the map
// ever read one of them. Same move and the same reason as the form primitives
// in components/ui/FormBits.js, with more weight behind it than any other
// block taken out of this file: 1,229 lines of component and 310 of map
// helpers, boot chunk for every user, for a surface that is not mounted until
// somebody opens Discover.

// Module scope on purpose: the map component opens on this, and FlockAppInner loads
// venues around it, and those two must never be able to drift to different cities.
const NO_LOCATION_VIEW = { lat: 39.9526, lng: -75.1652, zoom: 11.5, label: 'Philadelphia' };

/* THE GROUND A MAP IS PAINTED ON BEFORE IT HAS ONE. While
   `import('maplibre-gl')` and the first tiles land, the component's own
   loading panel fills its box with the land colour of the theme's basemap and
   nothing else, no spinner (MAP_GROUND in components/map/MapLibreMapView.js:
   the app's paper in light, #0b1220 in dark). The chunk fetch in front of that
   paints the same ground from the same theme answer, so Discover and the venue
   dashboard's Map tab open on one colour that the map then draws over. It was
   a fixed #1a2a3a, a dark box before every map in light mode. aria-hidden and
   no role, because the loading panel behind it is the one that announces
   itself and two live regions for one wait is two announcements. */
const MapChunkFallback = () => {
  const { isDark } = useTheme();
  return <div aria-hidden="true" style={{ position: 'absolute', inset: 0, backgroundColor: isDark ? '#0b1220' : 'var(--bg-primary)' }} />;
};

/* A wrapper rather than the lazy binding itself, for three reasons that all point the
   same way. */
const MapLibreMapView = (props) => (
  <React.Suspense fallback={<MapChunkFallback />}>
    <MapLibreMapChunk
      {...props}
      resolveVenuePhoto={resolveVenuePhoto}
      NO_LOCATION_VIEW={NO_LOCATION_VIEW}
    />
  </React.Suspense>
);

// Brand Colors
// Base colors (light mode defaults — used outside components too)
const colorsLight = {
  navy: '#1e293b',
  navyBg: '#1e293b',
  navyLight: '#1a3a5c',
  navyMid: '#2d5a87',
  navyMidBg: '#2d5a87',
  skyBlue: '#4a7ba7',
  cream: '#f1ede0',
  creamDark: '#e8e0d5',
  steel: '#2d5a87',   // brand accent (renamed from 'teal' 2026-07 — the color IS steel navy; old name was a trap)
  amber: '#F59E0B',
  red: '#EF4444',
  food: '#F97316',
  nightlife: '#1a3a5c',
  music: '#2d5a87',
  sports: '#22C55E',
  // Was #64748b (4.06:1 on paper, 3.64:1 on --bg-tertiary) and #94a3b8 (2.19:1 / 1.96:1).
  textSecondary: '#455263',
  textTertiary: '#586376',
  borderDefault: '#e5e7eb',
  bgHover: '#f3f4f6',
  bgTertiary: '#e8e0d5',
  disabled: '#e5e7eb',
  // WCAG 1.4.3, and the reason these are separate keys rather than a change to
  // `red`/`amber`/`food` above: those three are correct as FILL.
  redText: '#b91c1c',    // 6.47 white / 5.52 paper
  amberText: '#92400e',  // 7.09 / 6.05 / 5.42 on --bg-tertiary
  foodText: '#9a3412',   // 7.31 / 6.24
};

const colorsDark = {
  navy: '#f1ede0',
  navyBg: '#1e3a5c',
  navyLight: '#94a3b8',
  navyMid: '#64748b',
  navyMidBg: '#2d5a87',
  skyBlue: '#38bdf8',
  cream: '#0f172a',
  creamDark: '#1e3a5c',
  steel: '#6d9ac3',   // brand accent (renamed from 'teal' 2026-07)
  amber: '#F59E0B',
  red: '#EF4444',
  food: '#F97316',
  nightlife: '#94a3b8',
  music: '#64748b',
  sports: '#22C55E',
  // Was #94a3b8 (4.51:1 on --bg-hover #1e3a5c, borderline) and #64748b
  // (3.75 / 3.07 / 2.43 — failed on every dark surface). Lightened in place.
  textSecondary: '#c2ccd9',
  textTertiary: '#a7b3c4',
  borderDefault: '#1e3a5c',
  bgHover: '#1e3a5c',
  bgTertiary: '#1e3a5c',
  disabled: '#2d5a87',
  // Dark mode fails in the other direction: the saturated hues are bright enough on
  // #0f172a but land on --bg-hover #1e3a5c too, where #EF4444 is under 4:1.
  redText: '#fca5a5',    // 7.71 on a card / 6.10 on --bg-hover
  amberText: '#fbbf24',  // 10.69 / 8.76 / 6.93
  foodText: '#fb923c',   // 7.89 / 6.46 / 5.11
};

// Static fallback for outside-component usage (loading screen)
// eslint-disable-next-line no-unused-vars
const colors = colorsLight;

/* Declared here, not inside the component, and this file already states the rule: "Call
   functions directly instead of JSX to prevent component recreation". */
// Toggle Component role="switch" + aria-checked is the only thing that makes an
// unlabelled 44x24 pill announce as a control with a state.
/* So the split is on whether the request reached anyone at all. */
const servedReason = (err) => (
  err && err.status && typeof err.message === 'string' && err.message.trim()
    ? err.message
    : null
);
const intelFailure = (err) => ({
  available: false,
  code: 'load_failed',
  reason: servedReason(err)
    || 'The forecast request did not come back. Check your connection and try again.',
});

const birdieRefusalText = (err) => (
  [400, 403, 429].includes(Number(err?.status)) && err?.userFacing === true
    && typeof err?.message === 'string' && err.message.trim().length > 12
    ? err.message.trim()
    : null
);

/* `pendingOn` carries that value from a caller that can pass it. */
const PendingSwitchesContext = React.createContext(null);
const PHONE_DISCOVERY_SWITCH = 'Let friends find me by my phone number';
const BIRDIE_CONSENT_SWITCH = "Let Birdie use Google's Gemini";

const Toggle = ({ on, onChange, label, pendingOn }) => {
  const pendingByLabel = React.useContext(PendingSwitchesContext);
  const pending = typeof pendingOn === 'boolean' ? pendingOn
    : (pendingByLabel && typeof pendingByLabel[label] === 'boolean' ? pendingByLabel[label] : null);
  const saving = pending !== null;
  const shown = saving ? pending : !!on;
  return (
    <button className="hit44" role="switch" aria-checked={shown} aria-label={label} aria-busy={saving || undefined} onClick={saving ? undefined : onChange} style={{ width: '44px', height: '24px', flexShrink: 0, borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: shown ? 'var(--toggle-on)' : 'var(--toggle-off)', cursor: saving ? 'wait' : 'pointer', opacity: saving ? 0.6 : 1, position: 'relative', transition: 'background-color 0.2s, opacity 0.2s' }}>
      <div style={{ width: '20px', height: '20px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-card-solid)', position: 'absolute', top: '2px', left: shown ? '22px' : '2px', transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)' }} />
    </button>
  );
};

// The glyph beside each of the full chat's suggestions (lib/birdieChips.js
// fullChatChips), by its words.
const FULL_CHAT_CHIP_ICON = { [BUSY_NOW]: Icons.activity, [SPOT_TONIGHT]: Icons.mapPin, [HEAD_OUT]: Icons.clock, [BILL]: Icons.dollar };

const NAV_ICONS = { home: Icons.nest, explore: Icons.discover, calendar: Icons.plans, chat: Icons.messages, profile: Icons.you };
const NAV_ICONS_SELECTED = { home: Icons.nestFilled, explore: Icons.discoverFilled, calendar: Icons.plansFilled, chat: Icons.messagesFilled, profile: Icons.youFilled };
const NavIcon = ({ id, selected }) => {
  const color = 'currentColor';
  const draw = (selected ? NAV_ICONS_SELECTED : NAV_ICONS)[id];
  return draw ? draw(color, 24) : null;
};

// Venues have two plans (VENUE-PRICING.md section 4): a free account, and
// Roost at $99 a month per location, stored as tier 'pro'. That is the only
// key here. The $35 middle plan was retired with its gates, so there is no
// second price to print.
const VENUE_PLAN_PRICE = { pro: 99 };
// No price at all in a build that does not sell on the web (REACT_APP_PURCHASES
// off, or iap, the App Store one; lib/purchasesBuild.js), and none inside the
// app in any build: Roost is sold on the website only (screens/VenueDashboard.js
// says why, at `native`).
const venuePlanPriceLabel = (tier, per = 'mo') =>
  (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') && !isNativeShell() && VENUE_PLAN_PRICE[tier] ? `$${VENUE_PLAN_PRICE[tier]}/${per}` : null;

// The NFC check-in screen. Mounted (not called) by the screen slot, so its
// hooks live in a component of their own.
const NfcCheckinView = ({ placeId, sig, onViewVenue, onOpenApp }) => {
  const [status, setStatus] = useState('loading'); // 'loading' | 'ok' | 'error'
  const [checkedInAt, setCheckedInAt] = useState(null);
  const [venueName, setVenueName] = useState(null);
  const [failure, setFailure] = useState(null); // { status, message, offline }
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!placeId) { setStatus('error'); setFailure({ status: 400, message: 'This link has no venue on it.' }); return undefined; }
    let cancelled = false;
    setStatus('loading');
    setFailure(null);
    getNfcCheckin(placeId, sig)
      .then((res) => {
        if (cancelled) return;
        setCheckedInAt(res?.checked_in_at || new Date().toISOString());
        setVenueName(res?.venue_name || null);
        setStatus('ok');
      })
      .catch((err) => {
        if (cancelled) return;
        // Keep what the server said. One screen used to cover every failure
        // with "Try tapping the tag again", which is wrong advice for an
        // unknown tag (404) and a rate limit (429), and the only action left
        // for the website.
        setFailure({
          status: err?.status || 0,
          message: userMessage(err, ''),
          offline: !!(err?.isOffline || err?.isNetworkError || err?.isTimeout),
        });
        setStatus('error');
      });
    return () => { cancelled = true; };
  }, [placeId, sig, attempt]);

  const failureText = (() => {
    if (!failure) return 'Check-in failed.';
    if (failure.offline) return "You're offline. Tap the tag again when you have signal.";
    if (failure.status === 404) return 'This tag is not on Flock\u2019s map. Tell the venue.';
    if (failure.status === 429) return failure.message || 'Too many check-ins. Try again later.';
    return failure.message || 'Check-in failed. Try tapping the tag again.';
  })();
  const canRetry = !failure || failure.offline || failure.status === 0 || failure.status >= 500;

  const btn = { padding: '14px 32px', borderRadius: 'var(--r-md)', border: 'none', background: '#1e293b', color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' };
  const ghost = { padding: '12px 28px', background: 'none', border: 'none', color: 'rgba(241,237,224,0.7)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' };

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 100,
      backgroundColor: '#0f172a',
      display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center',
      padding: '32px 24px', textAlign: 'center',
      color: '#f1ede0', fontFamily: "'Hanken Grotesk', system-ui, -apple-system, sans-serif",
    }}>
      <div style={{ marginBottom: '32px' }}>
        <div style={{ fontSize: 'var(--t-display)', fontWeight: '600', letterSpacing: '-1px', color: '#f1ede0' }}>Flock</div>
      </div>

      {status === 'loading' && (
        <div role="status" aria-label="Checking you in" style={{ width: '32px', height: '32px', border: '3px solid rgba(255,255,255,0.15)', borderTopColor: '#6d9ac3', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
      )}

      {status === 'ok' && (
        <>
          <div style={{ width: '64px', height: '64px', borderRadius: '50%', backgroundColor: 'rgba(16,185,129,0.18)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '20px' }}>
            <span style={{ fontSize: 'var(--t-display)', color: '#10b981', lineHeight: 1 }}>{'\u2713'}</span>
          </div>
          <h1 style={{ fontSize: 'var(--t-display)', fontWeight: '600', margin: '0 0 8px', color: '#f1ede0', letterSpacing: '-0.4px' }}>You're checked in{venueName ? ` at ${venueName}` : ''}</h1>
          <p style={{ fontSize: 'var(--t-label)', color: 'rgba(241,237,224,0.6)', margin: '0 0 28px' }}>{localeDateTime(new Date(checkedInAt), [], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</p>
          <button className="hit44" onClick={() => onViewVenue(placeId)} style={btn}>View venue in Flock</button>
        </>
      )}

      {status === 'error' && (
        <>
          <BirdieStill size={96} eager style={{ margin: '0 0 12px' }} />
          <h1 style={{ fontSize: 'var(--t-display)', fontWeight: '600', margin: '0 0 8px', color: '#f1ede0' }}>Not checked in</h1>
          <p role="alert" style={{ fontSize: 'var(--t-label)', color: 'rgba(241,237,224,0.6)', margin: '0 0 24px', maxWidth: '320px', lineHeight: 1.5 }}>{failureText}</p>
          {canRetry && <button className="hit44" onClick={() => setAttempt(n => n + 1)} style={btn}>Try again</button>}
          <button className="hit44" onClick={onOpenApp} style={{ ...ghost, marginTop: canRetry ? '8px' : 0 }}>Open Flock</button>
        </>
      )}
    </div>
  );
};

const isFullBleedNow = () => (typeof window !== 'undefined') && (
  (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ||
  (window.matchMedia && window.matchMedia('(max-width: 500px)').matches)
);
const makeStyles = (c, isDark, fullBleed = isFullBleedNow()) => ({
  // It is fixed, it sits at the top of the stacking order, and it publishes its own
  // height as --cb-height.
  phoneContainer: fullBleed ? {
    width: '100%',
    maxWidth: '100%',
    height: '100dvh',
    paddingBottom: 'var(--cb-height, 0px)',
    boxSizing: 'border-box',
    margin: 0,
    borderRadius: 0,
    border: 'none',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: 'var(--bg-primary)',
    position: 'relative',
  } : {
    // Now it is the window less the wrapper's padding (20px each side, and the notice
    // bar's height on top while one is up), and still no taller than a phone.
    width: '375px',
    maxWidth: '375px',
    height: 'calc(100vh - 40px - var(--notice-h, 0px))',
    maxHeight: '812px',
    paddingBottom: 'var(--cb-height, 0px)',
    boxSizing: 'border-box',
    margin: '0 auto',
    borderRadius: 'var(--r-frame)',
    border: `6px solid ${isDark ? '#1e293b' : colorsLight.navy}`,
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: 'var(--bg-card-solid)',
    boxShadow: isDark
      ? '0 25px 80px -12px rgba(0,0,0,0.7), 0 10px 30px rgba(0,0,0,0.4)'
      : '0 25px 80px -12px rgba(0, 0, 0, 0.4), 0 10px 30px rgba(13,40,71,0.10), inset 0 1px 0 rgba(255,255,255,0.1)',
    position: 'relative',
  },
  // The admin console in a desktop browser.
  consoleContainer: {
    width: 'min(1240px, calc(100vw - 40px))',
    height: 'calc(100vh - 40px - var(--notice-h, 0px))',
    paddingBottom: 'var(--cb-height, 0px)',
    boxSizing: 'border-box',
    margin: '0 auto',
    borderRadius: 'var(--r-lg)',
    border: `1px solid ${isDark ? '#1e293b' : 'rgba(13,40,71,0.18)'}`,
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: 'var(--bg-primary)',
    position: 'relative',
  },
  // Full-bleed: the fake notch becomes a real safe-area spacer so content
  // clears the actual status bar / Dynamic Island (viewport-fit=cover).
  notch: fullBleed ? {
    // Status-bar / Dynamic Island spacer.
    height: 'var(--safe-top)',
    backgroundColor: 'var(--bg-primary)',
    flexShrink: 0,
  } : {
    height: '28px',
    backgroundColor: isDark ? '#1e293b' : colorsLight.navy,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  notchInner: fullBleed ? { display: 'none' } : {
    width: '120px',
    height: '24px',
    backgroundColor: 'black',
    borderRadius: 'var(--r-pill)',
  },
  content: {
    flex: 1,
    overflow: 'hidden',
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
  },
  bottomNav: {
    display: 'flex',
    justifyContent: 'space-around',
    // Safe area — DO NOT REPLACE THIS SHORTHAND The trailing var(--safe-bottom) is the
    // iPhone home-indicator inset (see the SAFE-AREA CONTRACT block in index.css).
    padding: '10px 8px calc(12px + var(--safe-bottom))',
    backgroundColor: 'var(--bg-nav)',
    borderTop: 'var(--nav-border)',
    flexShrink: 0,
  },
  navItem: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '2px',
    padding: '6px 12px',
    borderRadius: 'var(--r-md)',
    border: 'none',
    cursor: 'pointer',
    backgroundColor: 'transparent',
  },
  gradientButton: {
    background: isDark
      ? '#2d5a87'
      : colorsLight.navy,
    color: 'white',
    border: 'none',
    borderRadius: 'var(--r-md)',
    padding: '14px 24px',
    fontWeight: '600',
    fontSize: 'var(--t-body)',
    cursor: 'pointer',
    width: '100%',
    boxShadow: isDark
      ? '0 4px 15px rgba(0,0,0,0.4)'
      : '0 4px 15px rgba(13,40,71,0.10), 0 2px 4px rgba(0,0,0,0.1)',
    transition: 'opacity 0.2s ease',
    letterSpacing: '0.3px',
    position: 'relative',
    overflow: 'hidden',
  },
  card: {
    backgroundColor: 'var(--bg-card)',
    borderRadius: 'var(--r-lg)',
    padding: '16px',
    marginBottom: '12px',
    boxShadow: 'var(--card-shadow)',
    border: 'var(--card-border)',
    transition: 'transform 0.2s ease, box-shadow 0.2s ease',
  },
  input: {
    width: '100%',
    padding: '14px 16px',
    borderRadius: 'var(--r-md)',
    border: `2px solid var(--border-color)`,
    fontSize: 'var(--t-body)',
    outline: 'none',
    boxSizing: 'border-box',
    transition: 'opacity 0.2s ease',
    backgroundColor: 'var(--bg-input)',
    color: 'var(--text-primary)',
    fontWeight: '500',
  },
});

// Isolated modal components These manage their own local state so typing doesn't
// re-render the parent.

// Two spellings, both read, and that is not belt-and-braces.
const isModerationHidden = (row) =>
  row?.hidden_by_moderation === true || row?.is_hidden === true;

// What the owner is told, said once.
const MODERATION_HIDDEN_COPY = {
  promotion: 'Removed by moderation. It is not being shown to anyone and it cannot be edited. Delete it and post a new one.',
  event: 'Removed by moderation. It cannot be edited. Delete it and create a new one.',
};

// Deliberately not colour alone: the words carry it, so it survives a colourblind reader,
// a screenshot, and dark mode.
const ModerationHiddenNotice = ({ kind }) => (
  <div
    style={{
      marginTop: '8px',
      padding: '8px 10px',
      borderRadius: 'var(--r-sm)',
      backgroundColor: 'var(--accent-red-bg)',
      border: '1px solid var(--accent-red-text)',
    }}
  >
    <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--accent-red-text)', margin: 0, lineHeight: 1.45 }}>
      {MODERATION_HIDDEN_COPY[kind]}
    </p>
  </div>
);

/* backend/routes/admin.js emits 'content_removed' (and 'content_restored' for an un-hide)
   the moment a moderator acts, carrying { contentType, contentId, flockId }. */

// Ids cross the socket as JSON numbers and sit in state as numbers or, for an
// unsent bubble, as a 'temp-…' string. One spelling of the comparison.
const sameContentId = (a, b) => a != null && b != null && String(a) === String(b);

// Every contentType admin.js's TAKEDOWN_TARGETS can emit for, and what this client does
// with it.
const TAKEDOWN_HANDLED = {
  flock_message: 'flocks',        // drop the bubble out of the flock thread
  guest_rsvp: 'flocks',           // drop the guest out of the roster
  dm: 'dms',                      // drop the bubble out of the DM thread
  venue_promotion: 'ownerRow',    // keep it listed, mark it removed
  venue_event: 'ownerRow',        // same
  venue_review: 'venueReviews',   // drop it from the venue card's review list
  venue_reply: 'venueReviews',    // clear the owner's reply, keep the review
  // Stories have no UI in this client at all: no story state, no story screen, and the
  // story reader in services/api.js has zero callers anywhere.
  story: 'none',
};

// A flock_message or a guest_rsvp, out of the flock list.
const applyTakedownToFlocks = (flocks, ev) => {
  if (!Array.isArray(flocks) || !ev) return flocks;
  const { contentType, contentId, flockId } = ev;
  if (contentId == null) return flocks;
  if (contentType !== 'flock_message' && contentType !== 'guest_rsvp') return flocks;
  let touched = false;
  const next = flocks.map((flock) => {
    if (flockId != null && !sameContentId(flock.id, flockId)) return flock;
    // THE PIN IS A THIRD COPY (migration 068): the bar over the chat quotes a
    // pinned message too. Taken off first, so every return below carries it.
    const pins = contentType === 'flock_message' && Array.isArray(flock.pins) ? flock.pins : null;
    const keptPins = pins && pins.filter((p) => !sameContentId(p.messageId != null ? p.messageId : p.id, contentId));
    const f = keptPins && keptPins.length !== pins.length ? { ...flock, pins: keptPins } : flock;
    if (f !== flock) touched = true;
    if (contentType === 'flock_message') {
      const msgs = f.messages || [];
      // Two removals, not one, since migration 066.
      const quoting = msgs.some((m) => m.reply_to && sameContentId(m.reply_to.id, contentId));
      const kept = msgs.filter((m) => !sameContentId(m.id, contentId));
      if (kept.length === msgs.length && !quoting) return f;
      touched = true;
      // Null rather than a tombstone: the bubble simply loses its quote block,
      // which is exactly what a reply loaded after the takedown looks like.
      const cleaned = quoting
        ? kept.map((m) => (m.reply_to && sameContentId(m.reply_to.id, contentId) ? { ...m, reply_to: null } : m))
        : kept;
      // Nothing else has to move: the flock list row reads its preview and its
      // unread dot off this array, so both correct themselves.
      return { ...f, messages: cleaned };
    }
    const guests = f.guests || [];
    // guestId is the plain guest_rsvps row id; `id` is the namespaced
    // "guest:12" string the roster is keyed on. content_id is the number.
    const kept = guests.filter((g) => !sameContentId(g.guestId, contentId));
    if (kept.length === guests.length) return f;
    touched = true;
    // Leaving memberCount alone would print "5 going" over four faces, which is the
    // mismatch that makes someone go looking for the fifth.
    const goingRemoved = guests.filter(
      (g) => sameContentId(g.guestId, contentId) && g.status === 'accepted'
    ).length;
    return { ...f, guests: kept, memberCount: Math.max(0, (f.memberCount || 0) - goingRemoved) };
  });
  return touched ? next : flocks;
};

// A dm, out of the conversation list.
const applyTakedownToDms = (conversations, ev) => {
  if (!Array.isArray(conversations) || !ev || ev.contentType !== 'dm') return conversations;
  const { contentId } = ev;
  if (contentId == null) return conversations;
  let touched = false;
  const next = conversations.map((d) => {
    const msgs = d.messages || [];
    const quoting = msgs.some((m) => m.reply_to && sameContentId(m.reply_to.id, contentId));
    const kept = msgs.filter((m) => !sameContentId(m.id, contentId));
    if (kept.length === msgs.length && !quoting) return d;
    touched = true;
    // Null rather than a tombstone: the bubble simply loses its quote block, which is
    // exactly what a reply loaded from the server after the takedown looks like.
    const cleaned = quoting
      ? kept.map((m) => (m.reply_to && sameContentId(m.reply_to.id, contentId) ? { ...m, reply_to: null } : m))
      : kept;
    if (cleaned.length > 0) return { ...d, messages: cleaned };
    return { ...d, messages: cleaned, lastMessage: '', lastMessageTime: null, lastMessageIsYou: false };
  });
  return touched ? next : conversations;
};

// The row fades and says Unsending under it on the tap (MessageRow, StatusLine), rather
// than sitting unchanged for the round trip and then vanishing.
const markUnsending = (threads, messageId, on) => {
  if (!Array.isArray(threads) || messageId == null) return threads;
  let touched = false;
  const next = threads.map((t) => {
    const msgs = t.messages || [];
    const at = msgs.findIndex((m) => sameContentId(m.id, messageId));
    if (at === -1 || !!msgs[at].unsending === on) return t;
    touched = true;
    const row = { ...msgs[at] };
    if (on) row.unsending = true;
    else delete row.unsending;
    const copy = msgs.slice();
    copy[at] = row;
    return { ...t, messages: copy };
  });
  return touched ? next : threads;
};

// The undo half of the request handlers that answer on the tap.
const withRowAt = (list, at, row) => {
  if (!row || !Array.isArray(list) || list.some((r) => r.id === row.id)) return list;
  const i = Math.max(0, Math.min(at, list.length));
  return [...list.slice(0, i), row, ...list.slice(i)];
};

// How many messages a plan's pin bar holds, as backend routes/messages.js MAX_PINS has
// it.
const FLOCK_PIN_SEATS = 3;

// A venue promotion or venue event: MARKED, not removed.
const setModerationHidden = (rows, contentId, hidden) => {
  if (!Array.isArray(rows) || contentId == null) return rows;
  let touched = false;
  const next = rows.map((r) => {
    if (!sameContentId(r.id, contentId)) return r;
    if (isModerationHidden(r) === hidden) return r;
    touched = true;
    return { ...r, hidden_by_moderation: hidden, is_hidden: hidden };
  });
  return touched ? next : rows;
};

// routes/admin.js also emits into `venue_content:{placeId}`, the room this
// client joins for as long as a venue card is showing that venue's reviews,
// deals and events, so the recipient is usually a stranger who simply has the
// card open.
const dropContentById = (rows, contentId) => {
  if (!Array.isArray(rows) || contentId == null) return rows;
  const kept = rows.filter((r) => !sameContentId(r.id, contentId));
  return kept.length === rows.length ? rows : kept;
};

const markReplyModeration = (data, contentId, hidden) => {
  if (!data || !Array.isArray(data.reviews) || contentId == null) return data;
  let changed = false;
  const reviews = data.reviews.map((r) => {
    if (!r || !sameContentId(r.id, contentId) || !!r.reply_hidden_by_moderation === hidden) return r;
    changed = true;
    return { ...r, reply_hidden_by_moderation: hidden };
  });
  return changed ? { ...data, reviews } : data;
};

// A venue owner's reply lives on its review's row (migration 114), so taking
// the reply down clears it from that row and leaves the review standing.
const dropReplyById = (rows, contentId) => {
  if (!Array.isArray(rows) || contentId == null) return rows;
  let changed = false;
  const next = rows.map((r) => {
    if (!r || !sameContentId(r.id, contentId) || r.venue_reply == null) return r;
    changed = true;
    return { ...r, venue_reply: null };
  });
  return changed ? next : rows;
};

// A DOUBLE TAP ON CREATE USED TO POST THE DEAL (OR THE EVENT) TWICE. onSave
// awaits the network and the parent closes the modal only once it resolves, so
// for the whole round trip Create stayed enabled over the same form, and both
// routes are a plain INSERT with nothing unique behind them: a second tap, or a
// retap on a slow request, was a second public promotion. The Post Deal button
// fixed this for itself by clearing its box; a form cannot clear itself, so
// these hold the button while a save is in flight. The ref is the guard, read
// synchronously on every tap; the state is only what greys the button out, and
// it is released on a refusal so the owner can fix the text and try again.
function useSaveInFlight(onSave) {
  const inFlight = React.useRef(false);
  const [saving, setSaving] = React.useState(false);
  const save = React.useCallback(async (form) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      await onSave(form);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [onSave]);
  return [saving, save];
}

// The description an edit starts from.
export const promoEditDescription = (editing) => {
  const desc = (editing && (editing.description || editing.desc)) || '';
  // The same test both lists use to hide it, so what the form drops is
  // exactly what they were already not showing.
  return desc && desc === editing.title ? '' : desc;
};

export const PromoModal = React.memo(function PromoModal({ editing, onSave, onCancel, colors }) {
  const [form, setForm] = React.useState(() => {
    // A NEW deal starts in All Day, not Happy Hour. The server shows a deal in
    // the Happy Hour slot only to people it knows are 21 (lib/drinkDeals.js),
    // so a default of Happy Hour would quietly hide every food deal an owner
    // did not think to move. A stored deal with no slot opens on All Day for
    // the same reason: opening it on Happy Hour and pressing Save made it a
    // drink deal nobody asked for.
    const time = splitPromoChoice(editing ? (editing.time_slot || editing.time) : '', PROMO_TIME_SLOTS, 'All Day');
    const days = splitPromoChoice(editing ? editing.days : '', PROMO_DAYS, 'Daily');
    return {
      title: editing ? (editing.title || '') : '',
      desc: editing ? promoEditDescription(editing) : '',
      time: time.choice,
      timeCustom: time.custom,
      days: days.choice,
      daysCustom: days.custom,
    };
  });
  const [saving, save] = useSaveInFlight(onSave);
  // The form is its own scroll box, so the field being typed in comes up
  // above the keyboard.
  const boxRef = React.useRef(null);
  const roomRef = React.useRef(null);
  useScrollBoxKeyboard(boxRef, roomRef);
  // Custom chosen with nothing typed is not a time or a day, so it does not
  // save. The server would take the empty string as "leave it alone" on an
  // edit and store nothing on a new deal, neither of which is what was asked.
  const timeValue = joinPromoChoice(form.time, form.timeCustom);
  const daysValue = joinPromoChoice(form.days, form.daysCustom);
  const canSave = !saving && !!form.title.trim() && !!timeValue && !!daysValue;

  const input = { width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-label)', boxSizing: 'border-box', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)' };
  const label = { fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' };

  return (
    <div ref={boxRef} data-kb-scroll="" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', zIndex: 50, padding: '16px', overflowY: 'auto', boxSizing: 'border-box' }}>
      {/* The Upgrade sheet and the Hours modal on this same screen both do
          this; these two were the only modals on the venue dashboard that did
          not, so Escape did nothing and Tab walked straight out of the dialog
          into the dashboard behind it. */}
      <DialogBehavior onClose={onCancel} label={editing ? 'Edit promotion' : 'New promotion'} />
      {/* Centred by a wrapper, not by the box: in a flex box the room for the
          keyboard would be squeezed back to nothing. */}
      <div style={{ minHeight: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div data-kb-keep="" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '20px', width: '100%', maxWidth: '320px', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '0 0 16px', textAlign: 'center' }}>{editing ? 'Edit Promotion' : 'New Promotion'}</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div><label style={label}>Title</label>
            <input aria-label="Deal title" type="text" value={form.title} onChange={(e) => setForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g., Half-Price Apps" style={input} autoFocus /></div>
          <div><label style={label}>Description</label>
            <input aria-label="Deal description" type="text" value={form.desc} onChange={(e) => setForm(f => ({ ...f, desc: e.target.value }))} placeholder="e.g., 50% off all appetizers" style={input} /></div>
          <div><label style={label} htmlFor="promo-time-slot">Time Slot</label>
            {/* Every slot the dashboard's quick-deal chips save is offered here.
                One was not, once: a quick deal opened in Edit showing Happy
                Hour, the select's first option, and choosing Happy Hour then
                changed nothing because the select already claimed it (venue
                audit 2026-10-03). Anything else a deal can carry, a quick
                deal's custom time and a "Weekend" saved before that slot was
                dropped included, opens under Custom with its words in the box
                below, never as whatever comes first. */}
            <select id="promo-time-slot" value={form.time} onChange={(e) => setForm(f => ({ ...f, time: e.target.value }))} style={input}>
              <option value="Happy Hour">Happy Hour (4-7pm)</option>
              <option value="Late Night">Late Night (10pm-close)</option>
              <option value="Weekend Brunch">Weekend Brunch (10am-2pm)</option>
              <option value="All Day">All Day</option>
              <option value={PROMO_CUSTOM}>Custom</option>
            </select>
            {form.time === PROMO_CUSTOM && (
              <input aria-label="Custom time slot" type="text" maxLength={PROMO_CUSTOM_MAX} value={form.timeCustom} onChange={(e) => setForm(f => ({ ...f, timeCustom: e.target.value }))} placeholder="e.g., 5 to 7pm" style={{ ...input, marginTop: '8px' }} />
            )}</div>
          <div><label style={label} htmlFor="promo-days-active">Days Active</label>
            <select id="promo-days-active" value={form.days} onChange={(e) => setForm(f => ({ ...f, days: e.target.value }))} style={input}>
              <option value="Daily">Daily</option>
              <option value="Weekdays">Weekdays</option>
              <option value="Weekends">Weekends</option>
              <option value="Fri-Sun">Fri-Sun</option>
              <option value="Mondays">Mondays</option>
              <option value="Tuesdays">Tuesdays</option>
              <option value="Wednesdays">Wednesdays</option>
              <option value="Thursdays">Thursdays</option>
              <option value="Fridays">Fridays</option>
              <option value="Saturdays">Saturdays</option>
              <option value="Sundays">Sundays</option>
              <option value={PROMO_CUSTOM}>Custom</option>
            </select>
            {form.days === PROMO_CUSTOM && (
              <input aria-label="Custom days" type="text" maxLength={PROMO_CUSTOM_MAX} value={form.daysCustom} onChange={(e) => setForm(f => ({ ...f, daysCustom: e.target.value }))} placeholder="e.g., Tuesday to Thursday" style={{ ...input, marginTop: '8px' }} />
            )}</div>
        </div>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '14px 0 0', lineHeight: 1.45 }}>{DRINK_DEAL_LINE_PROMO}</p>
        <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
          <button className="hit44 glass-btn glass-secondary" onClick={onCancel} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontWeight: '600', cursor: 'pointer' }}>Cancel</button>
          {/* Only the title is required among the typed fields, as it is on the server. */}
          <button className="hit44 glass-btn glass-navy" onClick={() => save({ ...form, time: timeValue, days: daysValue })} disabled={!canSave} aria-busy={saving || undefined} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: canSave ? colors.navyBg : 'var(--toggle-off)', color: 'white', fontWeight: '600', cursor: canSave ? 'pointer' : 'not-allowed' }}>{saving ? 'Saving…' : editing ? 'Save Changes' : 'Create'}</button>
        </div>
      </div>
      </div>
      <div ref={roomRef} aria-hidden="true" />
    </div>
  );
});

export const EventModal = React.memo(function EventModal({ editing, onSave, onCancel, colors }) {
  // A DATE ON THE CALENDAR, NOT A SENTENCE. The box used to take any text
  // ("Jan 24", "this Friday"), which no screen can put in order or retire once
  // it has passed, so no such event is ever shown on the venue card. An older
  // event's typed date cannot sit in a date picker, so its words are shown
  // under the picker, and the date is sent only once a calendar date is
  // picked: a retitle never erases them, and picking one puts the event on
  // the card.
  const storedDate = editing ? String(editing.date || editing.event_date || '').trim() : '';
  const legacyDate = storedDate && !parseEventDay(storedDate) ? storedDate : '';
  const [form, setForm] = React.useState(() => editing
    ? { title: editing.title || '', date: legacyDate ? '' : storedDate, time: editing.time || editing.event_time || '', capacity: (editing.capacity || '').toString() }
    : { title: '', date: '', time: '', capacity: '' });
  const [dateTouched, setDateTouched] = React.useState(false);
  const [saving, save] = useSaveInFlight(onSave);
  // The form is its own scroll box, so the field being typed in comes up
  // above the keyboard.
  const boxRef = React.useRef(null);
  const roomRef = React.useRef(null);
  useScrollBoxKeyboard(boxRef, roomRef);
  const bounds = React.useMemo(() => eventPickerBounds(), []);

  // Some desktop browsers let a date be typed past the picker's bounds.
  let dateProblem = '';
  if (form.date) {
    if (!parseEventDay(form.date)) dateProblem = 'Pick the date on the calendar.';
    else if ((dateTouched || !editing) && form.date < bounds.min) dateProblem = 'Pick today or a later date.';
    else if (form.date > bounds.max) dateProblem = 'Pick a date within the next year.';
  }
  // A new event needs its date, and so does an edit of one that has a calendar date
  // already.
  const dateRequired = !editing || (!!storedDate && !legacyDate);
  const canSave = !saving && !!form.title.trim() && !dateProblem && (!dateRequired || !!form.date);
  // undefined leaves the stored date alone (PUT /events keeps a field the edit
  // does not send), which is what an untouched older date needs.
  const sentDate = editing && !form.date && !dateRequired ? undefined : form.date;

  const input = { width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, fontSize: 'var(--t-label)', boxSizing: 'border-box', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)' };
  const label = { fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' };
  const note = { fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '6px 0 0', lineHeight: 1.45 };

  return (
    <div ref={boxRef} data-kb-scroll="" style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', zIndex: 50, padding: '16px', overflowY: 'auto', boxSizing: 'border-box' }}>
      <DialogBehavior onClose={onCancel} label={editing ? 'Edit event' : 'New event'} />
      {/* Centred by a wrapper, not by the box: in a flex box the room for the
          keyboard would be squeezed back to nothing. */}
      <div style={{ minHeight: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div data-kb-keep="" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '20px', width: '100%', maxWidth: '320px', boxSizing: 'border-box' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '0 0 16px', textAlign: 'center' }}>{editing ? 'Edit Event' : 'New Event'}</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div><label style={label} htmlFor="event-title">Event Title</label>
            <input id="event-title" aria-label="Event title" type="text" value={form.title} onChange={(e) => setForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g., Live Jazz Night" style={input} autoFocus /></div>
          <div><label style={label} htmlFor="event-date">Date</label>
            <input id="event-date" aria-label="Event date" type="date" min={bounds.min} max={bounds.max} value={form.date} onChange={(e) => { setDateTouched(true); setForm(f => ({ ...f, date: e.target.value })); }} style={input} aria-invalid={dateProblem ? true : undefined} aria-describedby={dateProblem || (legacyDate && !form.date) ? 'event-date-note' : undefined} />
            {dateProblem ? (
              <p id="event-date-note" role="alert" style={{ ...note, color: colors.redText || 'var(--text-primary)' }}>{dateProblem}</p>
            ) : legacyDate && !form.date ? (
              <p id="event-date-note" style={note}>{`You wrote “${legacyDate}”. Pick the date on the calendar so people can see this event.`}</p>
            ) : null}</div>
          <div><label style={label} htmlFor="event-time">Time</label>
            <input id="event-time" aria-label="Event time" type="text" maxLength={40} value={form.time} onChange={(e) => setForm(f => ({ ...f, time: e.target.value }))} placeholder="e.g., 9 PM" style={input} /></div>
          <div><label style={label} htmlFor="event-capacity">Capacity</label>
            <input id="event-capacity" aria-label="Capacity" type="number" value={form.capacity} onChange={(e) => setForm(f => ({ ...f, capacity: e.target.value }))} placeholder="e.g., 60" style={input} /></div>
        </div>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '14px 0 0', lineHeight: 1.45 }}>{DRINK_EVENT_LINE}</p>
        <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
          <button className="hit44 glass-btn glass-secondary" onClick={onCancel} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontWeight: '600', cursor: 'pointer' }}>Cancel</button>
          <button className="hit44 glass-btn glass-navy" onClick={() => save({ ...form, date: sentDate })} disabled={!canSave} aria-busy={saving || undefined} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: canSave ? colors.navyBg : 'var(--toggle-off)', color: 'white', fontWeight: '600', cursor: canSave ? 'pointer' : 'not-allowed' }}>{saving ? 'Saving…' : editing ? 'Save Changes' : 'Create'}</button>
        </div>
      </div>
      </div>
      <div ref={roomRef} aria-hidden="true" />
    </div>
  );
});

// /> Parent state only updates after the user pauses typing (debounceMs, default 120ms).
const SearchInputLocal = React.memo(function SearchInputLocal({
  initialValue = '',
  onCommit,
  debounceMs = 120,
  inputRef,
  as = 'input',          // 'input' | 'textarea'
  transform,             // optional (value) => transformedValue applied before state + commit
  ...inputProps
}) {
  const [val, setVal] = React.useState(() => (transform ? transform(initialValue) : initialValue));
  const timerRef = React.useRef(null);
  React.useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  // The last value this input committed upward. The parent stores it and hands
  // it straight back as initialValue, and that echo must not reset the box.
  const committedRef = React.useRef(initialValue);
  React.useEffect(() => {
    if (initialValue === committedRef.current) return;
    committedRef.current = initialValue;
    setVal(transform ? transform(initialValue) : initialValue);
  }, [initialValue, transform]);
  // A handler that reads the parent's value on that tap (Add by code, Look up a number,
  // Save this profile) would read the value from one keystroke ago and send it.
  const armedRef = React.useRef(null);
  const disarm = () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (armedRef.current) { document.removeEventListener('pointerdown', armedRef.current, true); armedRef.current = null; }
  };
  // Same rule as the timer above: a field that is gone publishes nothing.
  React.useEffect(() => () => {
    if (armedRef.current) document.removeEventListener('pointerdown', armedRef.current, true);
  }, []);
  const handleChange = (e) => {
    const raw = e.target.value;
    const next = transform ? transform(raw) : raw;
    setVal(next);
    disarm();
    const publish = () => { disarm(); committedRef.current = next; onCommit(next); };
    armedRef.current = publish;
    timerRef.current = setTimeout(publish, debounceMs);
    document.addEventListener('pointerdown', publish, true);
  };
  // A blur publishes too, for the same reason a tap does.
  const { onBlur } = inputProps;
  const handleBlur = (e) => {
    if (armedRef.current) armedRef.current();
    if (typeof onBlur === 'function') onBlur(e);
  };
  if (as === 'textarea') {
    return <textarea {...inputProps} ref={inputRef} value={val} onChange={handleChange} onBlur={handleBlur} />;
  }
  return <input {...inputProps} ref={inputRef} value={val} onChange={handleChange} onBlur={handleBlur} />;
});

/*
   Dialog behaviour — one helper for every sheet and modal in the app.

       </div>

   It upgrades its PARENT element in place rather than wrapping it, which is
   what lets it be added to 20 existing overlays without restructuring any of
   their JSX or changing a single layout rule. On mount it:
     - marks the parent role="dialog" aria-modal="true" with an accessible name
     - moves focus to the first focusable thing inside (or the container)
     - closes on Escape
     - keeps Tab / Shift+Tab inside the dialog
     - returns focus to whatever was focused before it opened, on unmount
   Only the top-most open dialog reacts to keys, so stacked sheets behave.
*/
const FOCUSABLE_SELECTOR = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])', '[contenteditable="true"]',
].join(',');

// Stack of currently-open dialog nodes; only the last one handles keys.
const openDialogNodes = [];

/**
 * `document.activeElement` at the moment a sheet's effect runs is not always the control
 * that opened it.
 */
let lastFocusedElement = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    if (e.target && e.target !== document.body) lastFocusedElement = e.target;
  }, true);
}

/** Is this element something the browser will actually put focus on? */
const isFocusable = (el) => {
  if (!el || !el.isConnected || typeof el.focus !== 'function') return false;
  if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) return false;
  const cs = typeof window !== 'undefined' && window.getComputedStyle ? window.getComputedStyle(el) : null;
  if (cs && (cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.display === 'none')) return false;
  return true;
};

/**
 * `restoreTo.focus()` on its own is not enough, because a control routinely hides itself
 * as it opens a sheet.
 */
/* A mouse and keyboard still get the field back, caret and all. */
export const restoreFocusTo = (restoreTo) => {
  if (!restoreTo || restoreTo === document.body) return;
  const noKeyboard = isCoarsePointer();
  const takes = (el) => isFocusable(el) && !(noKeyboard && isTextEntryField(el));
  if (takes(restoreTo)) {
    try { restoreTo.focus({ preventScroll: true }); } catch { /* gone */ }
    if (document.activeElement === restoreTo) return;
  }
  let hop = restoreTo.parentElement;
  while (hop && hop !== document.body) {
    if (isFocusable(hop)) {
      const near = Array.from(hop.querySelectorAll(FOCUSABLE_SELECTOR)).find(takes);
      if (near) { try { near.focus({ preventScroll: true }); } catch { /* gone */ } return; }
    }
    hop = hop.parentElement;
  }
};

const DialogBehavior = ({ onClose, label, modal = true }) => {
  const markerRef = React.useRef(null);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  React.useEffect(() => {
    const node = markerRef.current && markerRef.current.parentElement;
    if (!node) return undefined;
    const active = document.activeElement;
    const restoreTo = (active && active !== document.body && !node.contains(active))
      ? active
      : (lastFocusedElement && !node.contains(lastFocusedElement) ? lastFocusedElement : active);

    if (modal) {
      node.setAttribute('role', 'dialog');
      node.setAttribute('aria-modal', 'true');
    }
    if (label) node.setAttribute('aria-label', label);
    if (!node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');

    const focusables = () => Array.from(node.querySelectorAll(FOCUSABLE_SELECTOR))
      .filter((el) => isFocusable(el) || el === document.activeElement);

    // One tick late: sheets animate in, and a few render their content after a
    // state settle, so the first focusable does not exist synchronously.
    const t = setTimeout(() => {
      if (node.contains(document.activeElement) && document.activeElement !== document.body) return;
      const list = focusables();
      const first = list[0];
      const isTextField = first && (
        first.tagName === 'TEXTAREA'
        || (first.tagName === 'INPUT' && !/^(button|submit|checkbox|radio|range|file|reset)$/i.test(first.type || 'text'))
        || first.isContentEditable
      );
      try { ((first && !isTextField) ? first : node).focus({ preventScroll: true }); } catch { /* detached */ }
    }, 0);

    openDialogNodes.push(node);
    const onKeyDown = (e) => {
      if (openDialogNodes[openDialogNodes.length - 1] !== node) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (onCloseRef.current) onCloseRef.current();
        return;
      }
      if (!modal || e.key !== 'Tab') return;
      const list = focusables();
      if (list.length === 0) { e.preventDefault(); node.focus({ preventScroll: true }); return; }
      const i = list.indexOf(document.activeElement);
      if (i === -1) { e.preventDefault(); list[0].focus(); }
      else if (e.shiftKey && i === 0) { e.preventDefault(); list[list.length - 1].focus(); }
      else if (!e.shiftKey && i === list.length - 1) { e.preventDefault(); list[0].focus(); }
    };
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKeyDown, true);
      const at = openDialogNodes.indexOf(node);
      if (at > -1) openDialogNodes.splice(at, 1);
      restoreFocusTo(restoreTo);
    };
  }, [label, modal]);

  // display:none marker: no layout, no tab stop, not in the a11y tree.
  return <span ref={markerRef} hidden />;
};

/* ── SOS LOCATION TIMING ─────────────────────────────────────────────────
   How long the emergency alert is allowed to wait on GPS before it goes out
   regardless. Four seconds is roughly what a warm fix costs; anything past
   that is the device grinding away indoors while nobody has been told
   anything. maximumAge of a minute is deliberate: an SOS would rather send a
   position from 40 seconds ago than no position at all.
*/
const SOS_FIRST_FIX_MS = 4000;
const SOS_FOLLOW_UP_FIX_MS = 45000;
// The server accepts a stand-down for six hours (routes/safety.js, CANCEL_WINDOW_MS).
const SOS_CANCEL_WINDOW_MS = 6 * 60 * 60 * 1000;
// What a failed stand-down says when the server never answered at all: no
// signal, no route, a timeout, a wifi sign-in page. api.js's own sentence for
// those says to try again and stops there, which leaves out the one thing that
// matters on this screen: the contacts may still have the alert. "May", not
// "still": after a timeout the all-clear can have gone through anyway.
const SOS_STAND_DOWN_UNREACHED = "Couldn't reach Flock, so your contacts may still have your alert. Call them, and tap again once you're back online.";

/* The flockmate's alarm screen still drew every fix as "See where they are". */
const SOS_COARSE_FIX_METRES = 1000;
function sosAccuracyPhrase(metres) {
  if (metres >= 1000) {
    const km = metres / 1000;
    return `about ${km >= 10 ? Math.round(km) : Math.round(km * 10) / 10} km`;
  }
  if (metres >= 100) return `about ${Math.round(metres / 100) * 100} m`;
  return `about ${Math.max(5, Math.round(metres / 5) * 5)} m`;
}

// Resolves { coords, denied } and never rejects: an emergency path has no use for an
// exception.
function getSosPosition(timeoutMs, maximumAge) {
  return new Promise((resolve) => {
    if (!geolocationAvailable()) { resolve({ coords: null, denied: false }); return; }
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    const guard = setTimeout(() => finish({ coords: null, denied: false }), timeoutMs + 500);
    getCurrentPosition(
      (pos) => {
        clearTimeout(guard);
        finish({
          coords: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : undefined,
          },
          denied: false,
        });
      },
      (err) => {
        clearTimeout(guard);
        trackLocationError(err, 'emergency');
        console.warn('[Emergency] Location error:', err.message);
        finish({ coords: null, denied: err.code === 1 });
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge }
    );
  });
}

// Titles for the You tab's sub-screens.
const PROFILE_SUBSCREEN_TITLES = {
  edit: 'Edit profile',
  interests: 'Interests',
  safety: 'SOS and safety',
  blocked: 'Blocked accounts',
  payment: 'Pay-back handles',
  // Short, because this is a header row beside a back button. The pane's own
  // heading carries the privacy policy's exact wording; see the pane.
  phonediscovery: 'Find me by phone',
  birdieai: 'Birdie and Google Gemini',
  invites: 'Invites and Quick Add',
};


/** The one thing standing between a crashed screen and a dead app. */
export const ScreenSlot = ({ render }) => {
  const out = render();
  return out === undefined ? null : out;
};

// Falsy-coalescing it turned that into null, which the profile tile renders as a dash,
// which is also what a brand new account with no plans renders.
const readReliability = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// The mode this device opens in, and the account's copy of it.
function rememberMode(mode) {
  try {
    if (mode) localStorage.setItem('flockUserMode', mode);
    else localStorage.removeItem('flockUserMode');
  } catch (e) { /* storage blocked: the mode still applies this session */ }
  queueSync({ userMode: mode || null });
}

/* FlockAppInner keeps showToast, same signature, same stable identity. */
const ToastRegion = React.memo(function ToastRegion({ colors, apiRef, earlyRef }) {
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const closeToast = useCallback(() => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = null;
    setToast(null);
  }, []);
  const showToast = useCallback((message, type = 'success') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, type });
    if (type === 'error') { toastTimerRef.current = null; return; }
    toastTimerRef.current = setTimeout(() => setToast(null), type === 'warning' ? 7000 : 4000);
  }, []);
  React.useLayoutEffect(() => {
    apiRef.current = showToast;
    const early = earlyRef.current;
    if (early) {
      earlyRef.current = null;
      showToast(early.message, early.type);
    }
  }, [apiRef, earlyRef, showToast]);

  // Do not put role or aria-live back on this element: two nested regions announce twice.
  const Toast = () => toast && (
    <div
      style={{
        position: 'fixed',
        top: 'max(50px, calc(var(--notice-h, 0px) + 8px))',
        left: '50%',
        transform: 'translateX(-50%)',
        // Still under the safety alert (10100).
        zIndex: 10060,
        display: 'flex',
        alignItems: 'flex-start',
        gap: '10px',
        // max-content sizes it to the sentence, and maxWidth still holds the ceiling.
        width: 'max-content',
        maxWidth: 'min(420px, calc(100vw - 32px))',
        boxSizing: 'border-box',
        padding: '12px 12px 12px 16px',
        borderRadius: 'var(--r-md)',
        backgroundColor: toast.type === 'error' ? colors.red : colors.navyBg,
        color: 'white',
        fontSize: 'var(--t-label)',
        fontWeight: '600',
        // The success toast is navyBg and it lands at top: 50px, which on the venue
        // dashboard is inside a header painted the same navy.
        border: '1px solid rgba(255,255,255,0.16)',
        boxShadow: '0 6px 20px rgba(0,0,0,0.28)',
        willChange: 'transform, opacity',
      }}
    >
      <span aria-hidden style={{ display: 'inline-flex', flexShrink: 0, marginTop: '2px' }}>
        {toast.type === 'error' || toast.type === 'warning' ? Icons.alertCircle('white', 15) : Icons.check('white', 15)}
      </span>
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{toast.message}</span>
      <button
        className="hit44"
        aria-label="Dismiss"
        onClick={closeToast}
        style={{ background: 'none', border: 'none', padding: '2px', margin: 0, display: 'inline-flex', flexShrink: 0, cursor: 'pointer' }}
      >
        {Icons.x('white', 14)}
      </button>
    </div>
  );

  return (
    <div role="status" aria-live={toast && toast.type === 'error' ? 'assertive' : 'polite'}>
      {Toast()}
    </div>
  );
});

/* THE CONFIRM LINE, AS A COMPONENT A SCREEN CAN BE HANDED. The Nest and the
   create screen are handed the element App.js builds (emailConfirmLine), and
   that suits a screen that draws it once in a fixed place. Add Friends is
   handed the component, as it is handed DialogBehavior and SearchInputLocal,
   so it can put the line where its layout wants it; but the line is only true
   with this session's resend, re-check and cooldown behind it, and the screen
   has none of those. So the component reads them from the provider FlockAppInner
   puts around the screen, and whatever props the screen passes win over them.
*/
const EmailConfirmContext = React.createContext(null);
const EmailConfirmLine = (props) => {
  const bound = React.useContext(EmailConfirmContext);
  return <EmailConfirmLineView {...bound} {...props} />;
};

const QrScannerUnavailable = ({ DialogBehavior, onClose, onTypeCode, chunkError }) => {
  const close = () => { rearmQrScanner(); onClose(); };
  const typeInstead = () => { rearmQrScanner(); onTypeCode('asked'); };
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9999, backgroundColor: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', paddingBottom: 'calc(24px + var(--safe-bottom))', boxSizing: 'border-box' }}>
      <DialogBehavior onClose={close} label="The scanner did not load" />
      <div role="alert" style={{ width: '100%', maxWidth: '340px', textAlign: 'center', color: '#ffffff' }}>
        <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', margin: '0 0 8px', color: '#ffffff' }}>The scanner did not load</h2>
        <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, margin: '0 0 18px', color: 'rgba(255,255,255,0.8)' }}>
          Check your connection and try again, or type your friend's code instead.
        </p>
        <NewerBuildNote error={chunkError} />
        <button type="button" className="hit44" onClick={typeInstead} style={{ width: '100%', height: '48px', borderRadius: 'var(--r-md)', border: 'none', background: '#ffffff', color: '#1e293b', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Type the code instead</button>
        <button type="button" className="hit44" onClick={close} style={{ width: '100%', height: '48px', marginTop: '8px', borderRadius: 'var(--r-md)', border: '1px solid rgba(255,255,255,0.28)', background: 'rgba(255,255,255,0.14)', color: '#ffffff', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
      </div>
    </div>
  );
};

// What the scanner's frame shows while its chunk is on its way: the same
// black screen, with the way out already in place.
const QrScannerLoading = ({ onClose }) => (
  <div style={{ position: 'fixed', inset: 0, zIndex: 9999, backgroundColor: '#000' }}>
    <DialogBehavior onClose={onClose} label="Scan a Flock code" />
    <p className="sr-only" role="status">Opening the scanner.</p>
    <button type="button" aria-label="Close the scanner" className="hit44" onClick={onClose} style={{ position: 'absolute', top: 'calc(12px + var(--safe-top))', left: '16px', width: '44px', height: '44px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(0,0,0,0.5)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      {Icons.x('white', 20)}
    </button>
  </div>
);

// The iPhone app's own page in Settings, where its camera, contacts and notification
// switches are.
const openAppSettings = () => {
  try { window.location.href = 'app-settings:'; } catch { /* nothing to open */ }
};

// A flock* key, so the sign-out sweep (services/api.js) takes it with the account.
const FRIEND_CODE_CACHE_KEY = 'flock_friend_code';

// Part way through a pass: { nextBatch, total, book, sent, checked, users, previous?
const contactsCursorKey = (userId) => `flock_contacts_cursor_${userId}`;
const cursorPerson = (u) => (u && (typeof u.id === 'number' || typeof u.id === 'string')
  ? { id: u.id, name: typeof u.name === 'string' ? u.name : '', profile_image_url: typeof u.profile_image_url === 'string' ? u.profile_image_url : null }
  : null);
const cursorPeople = (list) => (Array.isArray(list) ? list.map(cursorPerson).filter(Boolean) : []);
const readContactsCursor = (userId) => {
  if (!userId) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(contactsCursorKey(userId)) || 'null');
    if (!saved || typeof saved !== 'object') return null;
    return { ...saved, users: cursorPeople(saved.users), ...(Array.isArray(saved.previous) ? { previous: cursorPeople(saved.previous) } : {}) };
  } catch {
    return null;
  }
};
const writeContactsCursor = (userId, cursor) => {
  if (!userId) return;
  try {
    if (!cursor) { localStorage.removeItem(contactsCursorKey(userId)); return; }
    const people = (strip) => {
      const plain = (list) => cursorPeople(list).map(u => (strip ? { ...u, profile_image_url: null } : u));
      return { users: plain(cursor.users), ...(cursor.previous ? { previous: plain(cursor.previous) } : {}) };
    };
    try {
      localStorage.setItem(contactsCursorKey(userId), JSON.stringify({ ...cursor, ...people(false) }));
    } catch {
      localStorage.setItem(contactsCursorKey(userId), JSON.stringify({ ...cursor, ...people(true) }));
    }
  } catch { /* storage blocked: the next check starts at the top of the book */ }
};
const forgetContactsMatch = (userId, personId) => {
  const cursor = readContactsCursor(userId);
  const other = (u) => String(u.id) !== String(personId);
  if (!cursor || (cursor.users.every(other) && (cursor.previous || []).every(other))) return;
  writeContactsCursor(userId, { ...cursor, users: cursor.users.filter(other), ...(cursor.previous ? { previous: cursor.previous.filter(other) } : {}) });
};

// How long a decline waits before it is sent, which is how long its Undo is
// good for (handleDeclineFriendRequest).
const DECLINE_UNDO_MS = 5000;
// Requests are read again on a return to the app, at most this often.
const FRIEND_REQUESTS_REREAD_MS = 30000;

// A failed read of the venue profile used to mean "this account has no
// venue" whatever went wrong, so one timeout or 500 opened "claim your venue"
// over an owner who has one, and walking through it overwrote their answers
// (the save is an upsert). Only a 404 says there is none. An account that is
// not an owner yet cannot have one, so it goes to onboarding either way; an
// owner's failed read goes to the dashboard, which has its own Try again.
const venueReadSaysNone = (err, role) => err?.status === 404 || (role !== 'venue_owner' && role !== 'admin');

const FlockAppInner = ({ authUser, onLogout, venueLoginFlag, onUserPatch }) => {
  // Theme — shadows the outer static colors/styles with reactive versions
  const { toggleTheme, isDark, themeMode, isNightModeActive, setAutoMode } = useTheme();
  // eslint-disable-next-line no-unused-vars
  const colors = useMemo(() => isDark ? colorsDark : colorsLight, [isDark]);
  // The keyboard's height as --kb-height on <html>, for every sheet with a field.
  useKeyboardInset();
  // Full-bleed re-check: the Capacitor bridge can land after module evaluation,
  // so a one-shot check drew the desktop bezel inside real phones. Sticky true.
  const [fullBleed, setFullBleed] = useState(isFullBleedNow);
  useEffect(() => {
    const check = () => {
      if (isFullBleedNow()) setFullBleed(true);
      // Pin the page inside the native shell so the frame can't drag/bounce
      if (window.Capacitor?.isNativePlatform?.()) document.body.classList.add('native-shell');
    };
    if (fullBleed && document.body.classList.contains('native-shell')) return undefined;
    check();
    const t = setTimeout(check, 400);
    window.addEventListener('resize', check);
    return () => { clearTimeout(t); window.removeEventListener('resize', check); };
  }, [fullBleed]);
  // eslint-disable-next-line no-unused-vars
  const styles = useMemo(() => makeStyles(colors, isDark, fullBleed), [colors, isDark, fullBleed]);

  // Connect WebSocket on mount
  useEffect(() => {
    connectSocket();
    return () => disconnectSocket();
  }, []);

  // Foreground push notification listener
  useEffect(() => {
    const unsubscribe = onForegroundMessage((notification) => {
      // On the device the OS has already drawn this one.
      if (window.Capacitor?.isNativePlatform?.()) return;
      // Show as toast — the user is in the app but maybe on a different screen
      if (notification.title || notification.body) {
        window.dispatchEvent(new CustomEvent('flock-toast', { detail: { message: notification.body || notification.title, type: 'info' } }));
      }
    });
    return () => { if (typeof unsubscribe === 'function') unsubscribe(); };
  }, []);

  // User Mode Selection
  const [userMode, setUserMode] = useState(() => {
    // Guarded reads on the boot path: a storage that throws (Safari with all
    // cookies blocked, a full quota) is a blank screen before the boundary.
    const saved = lsGet('flockUserMode');
    if (saved) return saved;
    // No saved mode — auto-select 'user' for regular users immediately (no flash)
    if (authUser?.role !== 'venue_owner' && authUser?.role !== 'admin') {
      lsSet('flockUserMode', 'user');
      return 'user';
    }
    return null;
  });
  const [showModeSelection, setShowModeSelection] = useState(() => {
    // If we already have a mode (from localStorage or auto-selected above), skip
    if (localStorage.getItem('flockUserMode')) return false;
    // Only show mode picker for privileged users who haven't chosen yet
    if (authUser?.role === 'venue_owner' || authUser?.role === 'admin') return true;
    return false;
  });

  // Auto-set user mode for regular users (handles race condition with authUser loading)
  React.useEffect(() => {
    if (!authUser) return;
    const isPrivileged = authUser.role === 'venue_owner' || authUser.role === 'admin';
    // Regular users are forced to user mode — clear any stale venue/admin mode
    if (!isPrivileged && (userMode === 'venue' || userMode === 'admin')) {
      setUserMode('user');
      rememberMode('user');
    }
    if (showModeSelection && !isPrivileged) {
      setUserMode('user');
      setShowModeSelection(false);
      rememberMode('user');
    }
  }, [showModeSelection, authUser, userMode]);


  // Venue onboarding
  const [showVenueOnboarding, setShowVenueOnboarding] = useState(false);
  const [venueOnboardingStep, setVenueOnboardingStep] = useState(0);
  // The form's fields and what each empty value means: lib/venueOnboardingDraft.js.
  const [venueOnboardingData, setVenueOnboardingData] = useState(blankVenueOnboarding);
  // Set when the profile save is rejected, so the last step can say so instead
  // of walking the owner into a dashboard with nothing saved behind it.
  const [venueOnboardingError, setVenueOnboardingError] = useState('');
  const [venueSearchQuery, setVenueSearchQuery] = useState('');
  const [venueSearchResults, setVenueSearchResults] = useState([]);
  // 'idle' | 'searching' | 'none'.
  const [venueSearchState, setVenueSearchState] = useState('idle');
  // The server's own sentence when the search fails.
  const [venueSearchError, setVenueSearchError] = useState('');
  const venueSearchTimer = React.useRef(null);

  // lib/venueOnboardingDraft.js keeps a copy on the device for this account; Launch
  // Dashboard removes it.
  const venueDraftReadRef = useRef(false);
  const venueDraftOwner = authUser?.id ?? null;
  useEffect(() => {
    if (!showVenueOnboarding || !venueDraftReadRef.current || venueDraftOwner == null) return;
    saveVenueDraft(venueDraftOwner, venueOnboardingStep, venueOnboardingData);
  }, [showVenueOnboarding, venueDraftOwner, venueOnboardingStep, venueOnboardingData]);
  useEffect(() => {
    if (!showVenueOnboarding || venueDraftReadRef.current || venueDraftOwner == null) return;
    venueDraftReadRef.current = true;
    const draft = readVenueDraft(venueDraftOwner, blankVenueOnboarding(), VENUE_ONBOARDING_LAST_STEP);
    if (!draft) return;
    setVenueOnboardingData((d) => ({ ...d, ...draft.data }));
    setVenueOnboardingStep(draft.step);
    const placeId = draft.data.googlePlaceId;
    if (!placeId) return;
    if (draft.data.businessName) setVenueSearchQuery(draft.data.businessName);
    checkVenueClaim(placeId)
      .then((r) => { if (r?.claimedByAnother) setVenueSearchError(r.message || 'That business is already claimed by a verified owner. If it is yours, email social@flockcorp.com.'); })
      .catch(() => {});
    getVenueDetails(placeId).then((data) => {
      const venue = data?.venue || data || {};
      if (venue.formatted_phone_number) {
        setVenueInfo((prev) => ({ ...prev, name: draft.data.businessName || prev.name, address: draft.data.location || prev.address, phone: venue.formatted_phone_number }));
      }
      if (venue.opening_hours?.weekdayDescriptions) {
        const parsed = parseGoogleHours(venue.opening_hours.weekdayDescriptions);
        if (parsed.length > 0) setOperatingHours(parsed);
      }
    }).catch(() => {});
  }, [showVenueOnboarding, venueDraftOwner]); // eslint-disable-line react-hooks/exhaustive-deps

  // A tapped notification, a universal link, or a tag URL the app booted on each put the
  // person somewhere on purpose.
  const launchChoseScreenRef = useRef(
    typeof window !== 'undefined' && /^\/checkin\/[^/?#]+/.test(window.location?.pathname || '')
  );
  // Which venue routing is current.
  const venueRouteGenRef = useRef(0);

  // If user came from venue login, check if they already have a profile
  React.useEffect(() => {
    if (venueLoginFlag) {
      setUserMode('venue');
      setShowModeSelection(false);
      rememberMode('venue');
      // Check if venue profile already exists — skip onboarding if so
      const gen = venueRouteGenRef.current;
      getVenueProfile().then(p => {
        // A screen the launch already chose stays (launchChoseScreenRef), and
        // so does one the person chose since this read started.
        if (launchChoseScreenRef.current || gen !== venueRouteGenRef.current) return;
        if (p && p.business_name) {
          // Already onboarded — go straight to dashboard
          setShowVenueOnboarding(false);
          setCurrentScreen('venueDashboard');
        } else {
          // New venue owner — show onboarding
          setShowVenueOnboarding(true);
        }
      }).catch((err) => {
        if (launchChoseScreenRef.current || gen !== venueRouteGenRef.current) return;
        // No profile (404), or an account that is not an owner yet and so cannot have
        // one: onboarding.
        if (venueReadSaysNone(err, authUser?.role)) setShowVenueOnboarding(true);
        else { setShowVenueOnboarding(false); setCurrentScreen('venueDashboard'); }
      });
    }
  }, [venueLoginFlag]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Mounted means signed in: FlockAppInner only renders once there is an authUser, so a
     logged-out visitor never spends bandwidth on screens behind a login. */
  useEffect(() => { warmScreenChunks(); }, []);

  const venueBootRoutedRef = useRef(false);
  // An admin on the ?admin=true link is not held at all: that link opens the console (the
  // URL mode effect below), whatever the saved mode says.
  const [venueBootHold, setVenueBootHold] = useState(() => (
    userMode === 'venue'
    && (authUser?.role === 'venue_owner' || authUser?.role === 'admin')
    && !venueLoginFlag
    && !(authUser?.role === 'admin' && new URLSearchParams(window.location?.search || '').get('admin') === 'true')
  ));
  useEffect(() => {
    if (venueBootRoutedRef.current) return;
    if (userMode !== 'venue') return;
    if (authUser?.role !== 'venue_owner' && authUser?.role !== 'admin') return;
    if (venueLoginFlag) return;
    venueBootRoutedRef.current = true;
    const gen = venueRouteGenRef.current;
    getVenueProfile().then((p) => {
      // A deep link, a notification tap or a tag URL chose where this launch opens
      // (launchChoseScreenRef).
      if (launchChoseScreenRef.current || gen !== venueRouteGenRef.current) return;
      if (p && p.business_name) {
        setShowVenueOnboarding(false);
        setCurrentScreen('venueDashboard');
      } else {
        setShowVenueOnboarding(true);
      }
    }).catch((err) => {
      if (launchChoseScreenRef.current || gen !== venueRouteGenRef.current) return;
      if (venueReadSaysNone(err, authUser?.role)) setShowVenueOnboarding(true);
      else { setShowVenueOnboarding(false); setCurrentScreen('venueDashboard'); }
    })
      // Answered either way, so the dashboard's shapes come down (venueBootHold).
      .finally(() => setVenueBootHold(false));
  }, [userMode, authUser?.role, venueLoginFlag]); // eslint-disable-line react-hooks/exhaustive-deps

  // Navigation
  // NFC tag URLs are flockcorp.com/checkin/<placeId>. We detect that path on
  // boot and route to a dedicated check-in screen. No React Router involved —
  // existing screen flow is state-based, this just slots into it.
  const nfcMatch = (typeof window !== 'undefined' && window.location?.pathname.match(/^\/checkin\/([^/?#]+)/)) || null;
  const nfcInitialPlaceId = nfcMatch ? decodeURIComponent(nfcMatch[1]) : null;
  // Programmed tags carry ?sig=<hmac>, which is what proves the tap happened at a real
  // tag rather than someone opening the URL.
  const nfcInitialSig = (typeof window !== 'undefined'
    && new URLSearchParams(window.location?.search || '').get('sig')) || null;

  const [currentTab, setCurrentTab] = useState('home');
  const [currentScreen, setCurrentScreen] = useState(nfcInitialPlaceId ? 'nfcCheckin' : 'main');
  const [nfcPlaceId, setNfcPlaceId] = useState(nfcInitialPlaceId);
  const [nfcSig, setNfcSig] = useState(nfcInitialSig);
  const [venueDetailReturnTo, setVenueDetailReturnTo] = useState(null);
  // THE WAY BACK TO A CHAT LASTS AS LONG AS THE TRIP TO DISCOVER IT WAS MADE
  // FOR. A chat or DM venue card sets it and goes to Discover, and the sheet
  // and the map card there offer "Back to Chat" until it is used. Nothing
  // else cleared it, so after leaving Discover by the tab bar it outlived the
  // trip: Birdie's Details on the Nest drew "Back to Chat", and the button
  // took the person to a flock or DM from earlier rather than back to Birdie.
  useEffect(() => {
    if (currentTab !== 'explore') setVenueDetailReturnTo(null);
  }, [currentTab]);
  const [selectedFlockId, setSelectedFlockId] = useState(null);
  const [pickingVenueForCreate, setPickingVenueForCreate] = useState(false);
  const [pickingVenueForFlockId, setPickingVenueForFlockId] = useState(null); // existing flock ID when assigning venue
  const [selectedVenueForCreate, setSelectedVenueForCreate] = useState(null);

  const categorizeVenue = useCallback((types) => categorizeVenueTypes(types), []);

  // Venue search state (hoisted from CreateScreen to avoid conditional hook calls)
  const [venueQuery, setVenueQuery] = useState('');
  const [venueResults, setVenueResults] = useState([]);
  const [venueSearching, setVenueSearching] = useState(false);
  const [showSearchDropdown, setShowSearchDropdown] = useState(true);
  const [showSearchResults, setShowSearchResults] = useState(false);
  const [searchResultsSort, setSearchResultsSort] = useState('rating');
  const searchTimerRef = useRef(null);
  // What the search box says now, and which search started last, so a search
  // that answers late can tell it is no longer wanted. See doVenueSearch.
  const venueQueryRef = useRef('');
  const venueSearchSeqRef = useRef(0);
  useEffect(() => { venueQueryRef.current = venueQuery; }, [venueQuery]);
  // The skeleton is only for a list that has no rows yet.
  const [venueResultsFor, setVenueResultsFor] = useState('');
  // The rhythm the search box is being typed at (lib/searchCadence.js) and the
  // request the newest search has out, so a newer one can abort it.
  const searchKeyGapsRef = useRef([]);
  const searchLastKeyAtRef = useRef(null);
  const venueSearchAbortRef = useRef(null);
  // Null until a read lands, so the events screen can tell "nothing is on near
  // you" apart from "we could not ask". See fetchFeaturedEvents.
  const [featuredEvents, setFeaturedEvents] = useState(null);
  const [featuredEventsLoading, setFeaturedEventsLoading] = useState(false);
  const [featuredEventsError, setFeaturedEventsError] = useState('');
  const featuredEventsFetchedRef = useRef(false);
  const [showEventsView, setShowEventsView] = useState(false);
  const [eventsSearchQuery, setEventsSearchQuery] = useState('');
  const eventsSearchTimerRef = useRef(null);
  const [eventDetail, setEventDetail] = useState(null);
  const [eventDetailLoading, setEventDetailLoading] = useState(false);
  // The /details read failed after the sheet opened on card-level data.
  const [eventDetailError, setEventDetailError] = useState('');
  const [crowdPredictions, setCrowdPredictions] = useState({});
  // The venue sheet's crowd read failed (network, quota). Without this the
  // dial and the twelve bars pulsed forever while the chip said ESTIMATED.
  const [crowdFetchFailed, setCrowdFetchFailed] = useState(false);
  // Latest predictions for callers that must READ them without re-firing when
  // a batch lands (requestCrowdScores dedupes against this).
  const crowdPredictionsRef = useRef(crowdPredictions);
  crowdPredictionsRef.current = crowdPredictions;
  // The map card's crowd read: the one for the pin the card shows, tagged with
  // its place (forPlaceId). The venue sheet has its own, below.
  const [crowdData, setCrowdData] = useState(null);
  // Read by the card's activeVenue effect, which has to see the read in hand
  // without re-running whenever it changes (lib/crowdReadInHand.js).
  const crowdDataRef = useRef(crowdData);
  crowdDataRef.current = crowdData;
  const [crowdLoading, setCrowdLoading] = useState(false);
  const [crowdAlternatives, setCrowdAlternatives] = useState([]);
  // THE VENUE SHEET'S OWN CROWD READ: { placeId, read, loading, failed }, the
  // read openVenueDetail makes beside Place Details, which the sheet's
  // forecast draws. It used to go into `crowdData` above, shared with the map
  // card, and the two kept overwriting each other. A sheet opened with panMap
  // pans the map, the card switches to the place, and the card's effect
  // cleared the shared read and asked again: the sheet's forecast blanked to
  // skeletons and counted up a second time, and when the pan settled on a
  // different pin within 100 m (MapLibreMapView), the sheet ended on "No crowd
  // read" for a venue whose read it had. The other way round, the sheet wrote
  // its venue's read over the card's, and a card left open for another venue
  // pulsed skeletons for ever. Now the sheet reads only this and writes only
  // this, and the card reads only `crowdData`; the card borrows this read when
  // it switches to the same place while the read is fresh, so nothing is
  // asked for twice.
  const [venueDetailCrowd, setVenueDetailCrowd] = useState(null);
  const venueDetailCrowdRef = useRef(venueDetailCrowd);
  venueDetailCrowdRef.current = venueDetailCrowd;
  // on every completed flock ever opened, and a re-answer past the server's dedupe window
  // wrote another row.
  const [submittedFeedback, setSubmittedFeedback] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('flock_feedback_done') || '[]')); } catch { return new Set(); }
  });
  const rememberFeedbackDone = useCallback((flockId) => {
    setSubmittedFeedback(prev => {
      const next = new Set(prev).add(flockId);
      try { localStorage.setItem('flock_feedback_done', JSON.stringify([...next])); } catch { /* remembered for this session at least */ }
      return next;
    });
  }, []);
  const [feedbackState, setFeedbackState] = useState({ crowdLevel: null, priceWorth: null, rating: null });
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false);

  // Budget-based venue filtering helper (frontend-only)
  const getMaxPriceLevel = useCallback((ceiling) => {
    if (!ceiling) return 4;
    if (ceiling < 20) return 1;
    if (ceiling <= 45) return 2;
    if (ceiling <= 80) return 3;
    return 4;
  }, []);
  // The slider's per-frame progress lives OUTSIDE React on purpose.
  const [slideStage, setSlideStage] = useState('idle'); // 'idle' | 'past30' | 'armed'
  const slideRef = useRef(null);
  const slidingRef = useRef(false);
  const slidePctRef = useRef(0);
  const slideFillRef = useRef(null);
  const slideThumbRef = useRef(null);
  const [venueDetailHistory, setVenueDetailHistory] = useState([]);
  const skipCrowdFetchRef = useRef(false);
  const [liveWeather, setLiveWeather] = useState(null);

  // Geolocation state — restore last known location immediately so map isn't empty
  const [locationEnabled, setLocationEnabled] = useState(() => lsGet('flock_location_enabled') !== 'false');
  // Read by the settings-loaded listener, which runs outside this state's
  // render cycle and must not toggle what is already so.
  const locationEnabledRef = useRef(locationEnabled);
  useEffect(() => { locationEnabledRef.current = locationEnabled; }, [locationEnabled]);
  const locationAskRef = useRef(0);
  useEffect(() => {
    const forget = () => { locationAskRef.current += 1; };
    window.addEventListener('flock-session-cleared', forget);
    return () => {
      window.removeEventListener('flock-session-cleared', forget);
      forget();
    };
  }, []);
  const [userLocation, setUserLocation] = useState(() => {
    if (lsGet('flock_location_enabled') === 'false') return null;
    const savedLat = lsGet('flock_user_lat');
    const savedLng = lsGet('flock_user_lng');
    if (savedLat && savedLng) return { lat: parseFloat(savedLat), lng: parseFloat(savedLng) };
    return null;
  });
  // This holds only positions a geolocation call answered, stamped, and it is the only
  // thing a share sends.
  const deviceFixRef = useRef(null); // { lat, lng, at }
  const [locationLoading, setLocationLoading] = useState(false);
  // Why the map has no location, in words the user can act on.
  const [locationError, setLocationError] = useState('');
  // Why the map has no venues. The server's own sentence, not ours: the venue
  // search failing used to be answered with eight invented venues.
  const [venueLoadError, setVenueLoadError] = useState('');
  // The sentence the last failed typed search put in venueLoadError, so the
  // box being emptied can take down that sentence and no other.
  const venueSearchErrorRef = useRef('');

  const toggleLocation = useCallback((enable, { fromAccount = false } = {}) => {
    setLocationEnabled(enable);
    locationEnabledRef.current = enable;
    if (!enable) locationAskRef.current += 1;
    // lsSet, not a bare write: at quota a throw here stopped the change before
    // queueSync, and the next pull switched it back.
    lsSet('flock_location_enabled', enable ? 'true' : 'false');
    if (!fromAccount) queueSync({ locationEnabled: enable ? 'true' : 'false' });
    if (enable) {
      if (geolocationAvailable()) {
        setLocationLoading(true);
        const ask = locationAskRef.current;
        getCurrentPosition(
          (pos) => {
            // A stale answer leaves the spinner to the request that replaced
            // it; switching Location off clears the spinner itself (below).
            if (ask !== locationAskRef.current) return;
            const { latitude, longitude } = pos.coords;
            setLocationLoading(false);
            if (!locationEnabledRef.current) return;
            deviceFixRef.current = stampFix(latitude, longitude);
            setUserLocation({ lat: latitude, lng: longitude });
            lsSet('flock_user_lat', latitude.toString());
            lsSet('flock_user_lng', longitude.toString());
            setLocationError('');
            // The venues come with the fix. Discover's Continue buttons and a
            // settings pull turn Location on through here, and without a load
            // the map sat under "Finding venues near you." until the person
            // left Discover and came back.
            loadVenuesAtLocationRef.current(latitude, longitude);
          },
          (err) => {
            if (ask !== locationAskRef.current) return;
            setLocationLoading(false);
            trackLocationError(err, 'toggle');
            // Flipping the switch back on cannot conjure a permission the device has
            // refused.
            setLocationError(err && err.code === 1
              ? 'Location is off on your device, so Flock cannot show what is near you. Turn it on in Settings, or search for a place by name.'
              : 'Could not get your location just now. Try again, or search for a place by name.');
          },
          { enableHighAccuracy: true, timeout: 10000 }
        );
      }
    } else {
      // Any request still in flight is stale now, and a stale answer no longer
      // clears the spinner, so switching off does.
      setLocationLoading(false);
      setUserLocation(null);
      lsRemove('flock_user_lat');
      lsRemove('flock_user_lng');
    }
  }, []);

  // The card is the weather where the person is: read with their own location from GET
  // /api/weather, with the forecast beside it.
  const weatherFetchedRef = useRef(0);
  const [weatherForecast, setWeatherForecast] = useState([]);
  useEffect(() => {
    if (currentTab !== 'calendar' || !userLocation) return;
    if (Date.now() - weatherFetchedRef.current < 30 * 60 * 1000) return;
    const startedAt = Date.now();
    weatherFetchedRef.current = startedAt;
    // A failed read is not a read.
    const readAgainSoon = () => {
      if (weatherFetchedRef.current === startedAt) weatherFetchedRef.current = startedAt - 29 * 60 * 1000;
    };
    getWeather(userLocation.lat, userLocation.lng)
      .then(data => { if (data) setLiveWeather(data); else readAgainSoon(); })
      .catch(readAgainSoon);
    getWeatherForecast(userLocation.lat, userLocation.lng)
      .then(data => { if (data?.forecast) setWeatherForecast(data.forecast); else readAgainSoon(); })
      .catch(readAgainSoon);
  }, [currentTab, userLocation]);

  // Search result cache: key -> { data, timestamp }
  const searchCacheRef = useRef({});

  // Toast (hoisted above venue search for use in error handlers).
  const toastApiRef = useRef(null);
  const toastEarlyRef = useRef(null);
  const showToast = useCallback((message, type = 'success') => {
    if (toastApiRef.current) toastApiRef.current(message, type);
    else toastEarlyRef.current = { message, type };
  }, []);

  // Unverified email Starting a flock, joining one, adding a friend and saving a payment
  // handle all require a confirmed address.
  const [verifyPrompt, setVerifyPrompt] = useState(null);   // the action they tried
  const [verifyCooldown, setVerifyCooldown] = useState(0);
  const [verifyNote, setVerifyNote] = useState('');

  useEffect(() => {
    if (verifyCooldown <= 0) return undefined;
    const t = setTimeout(() => setVerifyCooldown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [verifyCooldown]);

  // Read through a stable function here so the two callbacks below keep one
  // identity: needsEmailVerification sits in the dependency lists of a dozen
  // handlers, and a patch re-renders FlockApp, so depending on the raw prop
  // would rebuild all of them on the very patch they made. Only ever called
  // from handlers and effects, never during render, which is the one place
  // useStableFn's ref can lag (its header says so). A patch that changes
  // nothing is not sent: every patch is a new authUser object, and several
  // effects here re-run on that identity (the friends read, the two socket
  // subscriptions), so a second 403 on an account already marked unconfirmed
  // must not cost any of them.
  const patchSessionUser = useStableFn((patch) => {
    if (!onUserPatch || !authUser) return;
    if (Object.keys(patch).some((k) => authUser[k] !== patch[k])) onUserPatch(patch);
  });

  // Returns true when it took ownership of the error, so callers read as
  //   if (needsEmailVerification(err, 'add friends')) return;
  const needsEmailVerification = useCallback((err, action) => {
    if (!err?.data?.emailVerificationRequired) return false;
    setVerifyNote('');
    setVerifyPrompt(action || 'do that');
    // The server has just said this account is unconfirmed, and it reads the row on every
    // request, so it is the fresher of the two answers.
    patchSessionUser({ email_verified: false });
    return true;
  }, [patchSessionUser]);

  // `true` once the account's address is on the suppression list, which is a hard bounce
  // or a spam report and is not something this app can take back off.
  const [verifyRefused, setVerifyRefused] = useState(false);
  // Bound to the ADDRESS, not to the account.
  useEffect(() => { setVerifyRefused(false); }, [authUser?.email]);
  // `true` once a link asked for from the sheet or the confirm line is known
  // to have LEFT, which is the only thing that makes "Send the link again" and
  // "Sent" true. Whether the signup mail left is known to the signup screen
  // alone, and on a server whose mail provider is down it did not, so until
  // this is set the sheet asks for the link, it does not say one was sent.
  const [verifyLinkSent, setVerifyLinkSent] = useState(false);
  useEffect(() => { setVerifyLinkSent(false); }, [authUser?.email]);

  const resendVerification = useCallback(async () => {
    if (verifyCooldown > 0 || verifyRefused) return;
    setVerifyNote('');
    // Cooldown first so a double tap cannot get through; the server allows one
    // every 60 seconds and five an hour.
    setVerifyCooldown(60);
    try {
      const data = await resendVerificationEmail();
      const sent = data?.verificationSent !== false;
      if (data?.email_verified === true) {
        setVerifyCooldown(0);
        patchSessionUser({ email_verified: true });
        setVerifyPrompt(null);
        showToast('Your email is confirmed.');
        return;
      }
      if (data?.mailRefused) setVerifyRefused(true);
      if (sent && !data?.mailRefused) setVerifyLinkSent(true);
      setVerifyNote(data?.mailRefused
        ? 'We cannot mail this address: mail to it bounced or was reported as spam before. Email social@flockcorp.com from it and we will clear that.'
        : sent
          ? 'Sent. Check your inbox, and your spam folder.'
          : 'That one did not go out either. Nothing is wrong with your account, and the link is still worth asking for.');
    } catch (e) {
      // Fall back to the old copy only when the body carried no sentence.
      if (e?.status === 429) setVerifyNote(userMessage(e, 'That is a lot of emails. Try again later.'));
      else setVerifyNote(userMessage(e, 'Could not send it just now. Try again shortly.'));
    }
  }, [verifyCooldown, verifyRefused, patchSessionUser, showToast]);

  // The server's own gate reads the same literal false (isUnverified in
  // backend/middleware/auth.js).
  const emailUnconfirmed = authUser?.email_verified === false;
  const [verifyChecking, setVerifyChecking] = useState(false);
  // The read that is out right now, or null.
  const verifyCheckInFlight = useRef(null);

  const checkEmailConfirmed = useCallback(async (quiet = false) => {
    if (quiet && verifyCheckInFlight.current) return;
    if (!quiet) { setVerifyChecking(true); setVerifyNote(''); }
    let read = verifyCheckInFlight.current;
    if (!read) {
      // What a yes does is done in here, once per request, so a tap that
      // joined a quiet read does not patch or toast a second time.
      read = (async () => {
        const me = await getCurrentUser();
        const user = me?.user || me;
        if (user?.email_verified !== true) return false;
        // The server reads the row on every gated request, so nothing else
        // has to be refreshed for Start a flock and Add friends to work now:
        // patching the session's copy is what takes the line and the sheet
        // down.
        patchSessionUser({ email_verified: true });
        setVerifyPrompt(null);
        setVerifyNote('');
        showToast('Your email is confirmed.');
        return true;
      })();
      verifyCheckInFlight.current = read;
      // Registered before anyone awaits it, so the ref is clear by the time
      // a caller hears the answer, and only ever cleared by its own read.
      const settle = () => { if (verifyCheckInFlight.current === read) verifyCheckInFlight.current = null; };
      read.then(settle, settle);
    }
    try {
      const confirmed = await read;
      if (!confirmed && !quiet) setVerifyNote('Not confirmed yet. Open the link in the email, then tap this again.');
    } catch (err) {
      if (!quiet) setVerifyNote(userMessage(err, 'Could not check just now. Try again in a moment.'));
    } finally {
      if (!quiet) setVerifyChecking(false);
    }
  }, [patchSessionUser, showToast]);
  const checkEmailConfirmedNow = useCallback(() => checkEmailConfirmed(false), [checkEmailConfirmed]);

  // In the iOS app the link opens in Safari, and nothing in the app hears about it.
  useEffect(() => {
    if (!emailUnconfirmed) return undefined;
    let lastRead = 0;
    const onForeground = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastRead < 5000) return;
      lastRead = Date.now();
      checkEmailConfirmed(true);
    };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    return () => {
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
    };
  }, [emailUnconfirmed, checkEmailConfirmed]);

  // One element, drawn on the Nest and handed to the create screen, so the
  // two cannot say different things.
  const emailConfirmLine = emailUnconfirmed ? (
    <EmailConfirmLine
      email={authUser?.email || ''}
      onResend={resendVerification}
      onCheck={checkEmailConfirmedNow}
      cooldown={verifyCooldown}
      refused={verifyRefused}
      checking={verifyChecking}
      note={verifyPrompt ? '' : verifyNote}
    />
  ) : null;
  // The same seven values, for a screen handed the component instead
  // (EmailConfirmLine at module scope, which reads them from this).
  const emailConfirmBound = useMemo(() => ({
    email: authUser?.email || '',
    onResend: resendVerification,
    onCheck: checkEmailConfirmedNow,
    cooldown: verifyCooldown,
    refused: verifyRefused,
    checking: verifyChecking,
    note: verifyPrompt ? '' : verifyNote,
  }), [authUser?.email, resendVerification, checkEmailConfirmedNow, verifyCooldown, verifyRefused, verifyChecking, verifyPrompt, verifyNote]);

  const fetchResearchLive = useCallback((quiet = false) => {
    setResearchLoading(true);
    setResearchError(false);
    return getAdminAnalytics().then(d => {
      setResearchLiveData(d);
      setResearchDemoMode(false);
    }).catch(err => {
      console.error('[Research] Fetch error:', err);
      // A failed read must not leave the last good numbers on screen under a
      // "Live data" label either, so the data is cleared with the flag set.
      setResearchLiveData(null);
      setResearchError(true);
      if (!quiet) showToast('Could not load live data', 'error');
    }).finally(() => setResearchLoading(false));
  }, [showToast]);

  const fetchCosts = useCallback((quiet = false) => {
    setCostsLoading(true);
    setCostsError(false);
    return getAdminCosts().then(d => {
      setCostsData(d);
    }).catch(err => {
      console.error('[Costs] Fetch error:', err);
      setCostsData(null);
      setCostsError(true);
      if (!quiet) showToast('Could not load costs', 'error');
    }).finally(() => setCostsLoading(false));
  }, [showToast]);

  // Confirm click — shows a ✓ overlay on the button, no state/re-renders (pure DOM + CSS)
  const confirmClick = useCallback((e) => {
    const btn = e.currentTarget;
    if (btn.classList.contains('btn-confirmed')) return;
    btn.classList.add('btn-confirmed');
    setTimeout(() => btn.classList.remove('btn-confirmed'), 1100);
  }, []);

  // Listen for toast events from Google Maps component (can't access React state directly)
  useEffect(() => {
    const handler = (e) => showToast(e.detail.message, e.detail.type);
    window.addEventListener('flock-toast', handler);
    return () => window.removeEventListener('flock-toast', handler);
  }, [showToast]);

  const enhanceQuery = useCallback((q) => {
    return q.trim();
  }, []);

  const forecastLockedAtRef = useRef(0);

  // Fire one crowd-batch prediction for whatever venues do not have a score yet
  // (non-blocking, dedupes against scores already in hand).
  const requestCrowdScores = useCallback((venues) => {
    const stale = (e) => !e || !e.fetchedAt || Date.now() - e.fetchedAt > CROWD_SCORE_TTL_MS;
    // A number scored before this account was first shown a locked card may
    // be one the server withholds now (forecastLockedAtRef above).
    const lockedAt = forecastLockedAtRef.current;
    const scoredBeforeLock = (e) => lockedAt > 0 && !!e && !e.crowdLocked && e.fetchedAt < lockedAt;
    const unscored = (venues || []).filter(v => v.place_id && (stale(crowdPredictionsRef.current[v.place_id]) || scoredBeforeLock(crowdPredictionsRef.current[v.place_id])));
    if (unscored.length === 0) return;
    const batchPayload = unscored.slice(0, 20).map(v => ({
      place_id: v.place_id, name: v.name, rating: v.rating,
      user_ratings_total: v.user_ratings_total, types: v.types,
      price_level: v.price_level, location: v.location,
      utcOffsetMinutes: v.utcOffsetMinutes != null ? v.utcOffsetMinutes : null,
      timeZone: v.timeZone || null,
    }));
    getCrowdBatch(batchPayload)
      .then(res => {
        const map = {};
        const fetchedAt = Date.now();
        (res.predictions || []).forEach(p => { map[p.placeId] = { ...p, fetchedAt }; });
        setCrowdPredictions(prev => ({ ...prev, ...map }));
        // res.weather is the first venue's, and is not the Plans card's to
        // show: see the weather effect ("THE ONLY WRITER").
      })
      .catch(err => console.error('[Crowd] Batch prediction failed:', err));
  }, []);

  // Keyed flockId -> placeId -> score.
  const eventCrowdFetchedRef = useRef(new Set());
  const [eventCrowdScores, setEventCrowdScores] = useState({});
  const requestEventCrowdScores = useCallback((flock, venues) => {
    if (!flock?.id || !flock.eventTime) return;
    const at = new Date(flock.eventTime);
    if (Number.isNaN(at.getTime())) return;
    const fresh = (venues || [])
      .filter(v => v.place_id && !eventCrowdFetchedRef.current.has(`${flock.id}:${v.place_id}`))
      .slice(0, 20);
    if (fresh.length === 0) return;
    fresh.forEach(v => eventCrowdFetchedRef.current.add(`${flock.id}:${v.place_id}`));
    getCrowdBatch(
      fresh.map(v => ({
        place_id: v.place_id, name: v.name, rating: v.rating,
        user_ratings_total: v.user_ratings_total, types: v.types,
        price_level: v.price_level, location: v.location,
      })),
      { localHour: at.getHours(), localDay: at.getDay() }
    )
      .then(res => {
        const scored = {};
        (res.predictions || []).forEach(pr => { if (typeof pr.score === 'number') scored[pr.placeId] = pr.score; });
        if (Object.keys(scored).length === 0) return;
        setEventCrowdScores(prev => ({ ...prev, [flock.id]: { ...(prev[flock.id] || {}), ...scored } }));
      })
      .catch(() => {
        // A failed fetch must stay fetchable; only a landed score is final.
        fresh.forEach(v => eventCrowdFetchedRef.current.delete(`${flock.id}:${v.place_id}`));
      });
  }, []);

  // Convert venues array to map pin format, deduplicating by place_id
  const venuesToMapPins = useCallback((venues) => {
    const seen = new Set();
    return venues.filter(v => {
      if (seen.has(v.place_id)) return false;
      seen.add(v.place_id);
      return true;
    }).map((v, i) => {
      const seed = ((v.place_id || '').charCodeAt(0) || 0) + i;
      const prediction = crowdPredictions[v.place_id];
      // null, not a number invented from the place id.
      const crowd = prediction ? prediction.score : null;
      return {
        id: i + 1,
        place_id: v.place_id,
        name: v.name,
        type: (v.types && v.types[0]) ? v.types[0].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Restaurant',
        category: categorizeVenue(v.types),
        x: 10 + ((seed * 13) % 80),
        y: 10 + ((seed * 29) % 75),
        crowd,
        crowdLabel: prediction ? prediction.label : null,
        // null, not 4.0. An unrated venue rendered '4.0' beside a star icon
        // as if it had been measured.
        stars: v.rating != null ? v.rating : null,
        addr: v.formatted_address || '',
        price: v.price_level ? '$'.repeat(v.price_level) : null,
        price_level: v.price_level || null,
        // Was labelled 'Trending', which claims a change over time that nothing
        // in this app measures. It is a high rating, so it says so.
        topRated: v.rating >= 4.5,
        photo_url: v.photo_url || null,
        // Google's credit for that photo, carried so the venue sheet a pin or
        // a search row opens can credit it before Place Details answers.
        photo_attribution: v.photo_attribution || null,
        location: v.location || null,
        types: v.types || [],
        opening_hours: v.opening_hours || null,
      };
    });
  }, [categorizeVenue, crowdPredictions]);

  // A committed search frames its results (MapLibreMapView fitRequest): the ones within
  // 25 km of the person, or the cluster when none is that close.
  const [mapFitRequest, setMapFitRequest] = useState(null);
  const mapFitSeqRef = useRef(0);
  const requestMapFit = useCallback((focus = null) => {
    mapFitSeqRef.current += 1;
    setMapFitRequest({
      seq: mapFitSeqRef.current,
      focus: focus || null,
      center: userLocation ? { lat: userLocation.lat, lng: userLocation.lng } : null,
      radiusKm: COMMITTED_FIT_RADIUS_KM,
    });
  }, [userLocation]);

  // A typed search now fills the list and nothing else.
  const pendingPinsCommitRef = useRef(null);
  // The list covers the map, so nothing is seen to move.
  const searchResultsOpenRef = useRef(false);
  searchResultsOpenRef.current = showSearchResults;
  // The committed query, or '' for the places around a point (loadVenuesAtLocation,
  // browseVenuesAt).
  const [pinsFor, setPinsFor] = useState('');
  const commitSearchPins = useCallback((venues, focus = null, forQuery = '') => {
    pendingPinsCommitRef.current = null;
    setPinsFor(forQuery);
    setAllVenues(venues.length > 0 ? venuesToMapPins(venues) : []);
    setActiveVenue(null);
    requestMapFit(focus);
  }, [venuesToMapPins, requestMapFit]);

  const doVenueSearch = useCallback(async (q) => {
    if (venueQueryRef.current !== q) return;
    const seq = ++venueSearchSeqRef.current;
    const current = () => seq === venueSearchSeqRef.current && venueQueryRef.current === q;
    if (venueSearchAbortRef.current) { venueSearchAbortRef.current.abort(); venueSearchAbortRef.current = null; }
    // The spinner belongs to the newest search, so an older one still out does not switch
    // it off under this one, and this one switches it off however it ends.
    if (!q.trim() || q.trim().length < 2) {
      setVenueResults([]); setVenueResultsFor(''); setVenueSearching(false);
      const said = venueSearchErrorRef.current;
      if (said) { venueSearchErrorRef.current = ''; setVenueLoadError(prev => (prev === said ? '' : prev)); }
      return;
    }
    const enhanced = enhanceQuery(q);
    const loc = userLocation ? `${userLocation.lat},${userLocation.lng}` : null;
    const cacheKey = `${enhanced}|${loc || ''}`;
    // The pins follow only a committed search (commitSearchPins), or any
    // search while the full list is open (searchResultsOpenRef has why).
    const commitsPins = () => pendingPinsCommitRef.current === q.trim() || searchResultsOpenRef.current;

    // Check cache (5 min TTL)
    const cached = searchCacheRef.current[cacheKey];
    if (cached && Date.now() - cached.timestamp < 300000) {
      const venues = cached.data;
      setVenueSearching(false);
      setVenueResults(venues);
      setVenueResultsFor(q.trim());
      // A good answer is on screen, so an earlier search's failure line goes,
      // as it does when the answer comes from the network.
      setVenueLoadError('');
      if (venues.length > 0) requestCrowdScores(venues);
      if (commitsPins()) commitSearchPins(venues, null, q.trim());
      setShowSearchDropdown(true);
      return;
    }

    setVenueSearching(true);
    setShowSearchDropdown(true);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    venueSearchAbortRef.current = controller;
    try {
      const data = await searchVenues(enhanced, loc, controller ? { signal: controller.signal } : undefined);
      const venues = data.venues || [];
      // Cached either way: the answer is right for its query even when that
      // query is no longer the one on screen.
      searchCacheRef.current[cacheKey] = { data: venues, timestamp: Date.now() };
      if (!current()) return;
      setVenueResults(venues);
      setVenueResultsFor(q.trim());
      setVenueLoadError('');
      // Fire batch crowd prediction (non-blocking, dedupes, feeds the heatmap)
      if (venues.length > 0) requestCrowdScores(venues);
      // An empty answer included (commitSearchPins says why it empties the
      // map).
      if (commitsPins()) commitSearchPins(venues, null, q.trim());
    } catch (err) {
      // An aborted search was replaced by a newer one, which says what it
      // needs to; so does any search that is no longer the newest.
      if (!current()) return;
      console.error('Venue search error:', err);
      // A committed search that failed: the banner says why, and the map is
      // not left showing somewhere else. A typed one leaves the map alone.
      if (commitsPins()) commitSearchPins([], null, q.trim());
      // for this, blaming the user's spelling for a dead API key or a 502.
      setVenueResults([]);
      setVenueResultsFor(q.trim());
      setVenueLoadError(userMessage(err, 'Search is not responding. Try again in a moment.'));
      venueSearchErrorRef.current = userMessage(err, 'Search is not responding. Try again in a moment.');
      if (err.message && (err.message.includes('429') || err.message.toLowerCase().includes('rate') || err.message.toLowerCase().includes('too many'))) {
        showToast('Slow down! Try again in a few seconds', 'error');
      }
    } finally {
      if (venueSearchAbortRef.current === controller) venueSearchAbortRef.current = null;
      // Still the newest search even when the box was cleared under it, and
      // then nothing newer is coming to let go of the spinner.
      if (seq === venueSearchSeqRef.current) setVenueSearching(false);
    }
  }, [enhanceQuery, commitSearchPins, userLocation, showToast, requestCrowdScores]);

  // Open the full venue details modal
  // Two taps in a row raced: the first venue's slower reads landed after the
  // second's and overwrote the open sheet with the wrong place (Explore
  // audit, 2026-09-05). Only the newest open may write.
  const venueDetailSeqRef = useRef(0);
  const openVenueDetail = useCallback(async (placeId, fallbackData, { panMap } = {}) => {
    const seq = ++venueDetailSeqRef.current;
    const current = () => seq === venueDetailSeqRef.current;
    setVenueDetailLoading(true);
    setVenueDetailPhotoIdx(0);
    // The sheet's own read (venueDetailCrowd has why it is not the map card's crowdData).
    setVenueDetailCrowd({ placeId, read: null, loading: true, failed: false });
    // No venue in hand (a notification tap, the forecast's way back) means no name yet.
    setVenueDetailModal(fallbackData ? { ...fallbackData, loading: true } : { name: '', loading: true });
    try {
      const [detailResult, crowdResult] = await Promise.allSettled([
        getVenueDetails(placeId),
        getCrowdPrediction(placeId),
      ]);
      if (!current()) return;

      const venue = detailResult.status === 'fulfilled' ? detailResult.value.venue : fallbackData;
      const crowd = crowdResult.status === 'fulfilled' ? crowdResult.value : null;

      // THE PHOTO THE SEED OBJECT WAS CARRYING MUST SURVIVE THIS SWAP. Every
      // caller of openVenueDetail hands in a venue that already has a working
      // photo_url (the map pin, the search row, the flock card, the DM card),
      // and this replaced it wholesale with the Place Details response. That
      // response now carries photo_url too, but a venue whose details answer
      // omits photos would still have gone from a card WITH a picture to a card
      // with a map-pin glyph, purely because a field was dropped in transit.
      if (venue) {
        const detailPhotos = !!(venue.photos && venue.photos.length > 0);
        setVenueDetailModal({
          ...venue,
          photo_url: venue.photo_url || (fallbackData && fallbackData.photo_url) || null,
          photo_attribution: venue.photo_url
            ? (venue.photo_attribution || null)
            : ((fallbackData && fallbackData.photo_attribution) || null),
          photos: detailPhotos
            ? venue.photos
            : ((fallbackData && fallbackData.photos) || []),
          photo_attributions: detailPhotos
            ? (venue.photo_attributions || [])
            : ((fallbackData && fallbackData.photo_attributions) || []),
          // The later day a Birdie card was about (BirdiePanel's Details):
          // not a Places field, so the swap would drop it, and the sheet
          // titles its bars Today and draws that day's usual night from it.
          ...(fallbackData && fallbackData.planDay ? { planDay: fallbackData.planDay } : {}),
          loading: false,
        });
      } else if (fallbackData) setVenueDetailModal({ ...fallbackData, loading: false });
      else setVenueDetailModal(null);

      // Written in the same commit as the venue above, so the forecast never draws one
      // place's read under another's name.
      const sheetPlaceId = (venue && venue.place_id) || placeId;
      setVenueDetailCrowd({ placeId: sheetPlaceId, read: crowd ? { ...crowd, forPlaceId: sheetPlaceId } : null, loading: false, failed: crowdResult.status !== 'fulfilled' });

      // Write it back to the same two places the map-pin path writes to.
      if (crowd && typeof crowd.score === 'number') {
        setAllVenues(prev => withVenueCrowd(prev, placeId, crowd.score, crowd.label));
        setCrowdPredictions(prev => ({ ...prev, [placeId]: { ...(prev[placeId] || {}), placeId, score: crowd.score, label: crowd.label, confidenceBasis: crowd.confidenceBasis || null, ownerReport: crowd.ownerReport || null, fetchedAt: Date.now() } }));
      } else if (crowd && crowd.forecastAccess?.locked === true) {
        // Covered: the pin and the list lose the number too, not only the card.
        const lockedAt = Date.now();
        forecastLockedAtRef.current = lockedAt;
        setCrowdPredictions(prev => ({ ...prev, [placeId]: lockedCrowdPrediction(placeId, lockedAt) }));
      }

      // Pan map to venue location once we have coordinates
      if (panMap && venue && window.__flockPanToVenue) {
        const lat = venue.location?.latitude || venue.geometry?.location?.lat;
        const lng = venue.location?.longitude || venue.geometry?.location?.lng;
        if (lat && lng) {
          // The card the pan opens borrows this open's read (the activeVenue
          // effect) and fetches its own "Less crowded nearby" with it; the
          // sheet draws no such list, so this open no longer asks for one.
          const panFromList = !!(venue.photos && venue.photos[0]);
          window.__flockPanToVenue({ place_id: placeId, lat, lng, name: venue.name || venue.displayName?.text, address: venue.formatted_address, rating: venue.rating, photo_url: (venue.photos && venue.photos[0]) || venue.photo_url, photo_attribution: panFromList ? ((venue.photo_attributions || [])[0] || null) : (venue.photo_attribution || null), sheetOpen: true });
        }
      }
    } catch (err) {
      if (!current()) return;
      console.error('[VenueDetail] Failed:', err.message);
      if (fallbackData) setVenueDetailModal({ ...fallbackData, loading: false });
      else setVenueDetailModal(null);
      // Nothing came back to draw, so the forecast says there is no read
      // rather than waiting on one.
      setVenueDetailCrowd(prev => (prev && prev.loading ? { ...prev, loading: false, failed: !prev.read } : prev));
    } finally {
      if (current()) setVenueDetailLoading(false);
    }
  }, []);

  const handleVenueQueryChange = useCallback((val) => {
    setVenueQuery(val);
    // A search typed on Discover is a new errand, so the chat's way back
    // (venueDetailReturnTo) does not ride onto the places it finds: their
    // sheet and card offer Add to Flock and Start Flock Here, not a
    // "Back to Chat" that retraces a tap from before the search.
    if (typeof val === 'string' && val.trim()) setVenueDetailReturnTo(null);
    // A Return still waiting on its answer is given up: what is typed now is
    // a new query, and it moves the map only when it is committed in turn.
    pendingPinsCommitRef.current = null;
    if (!showSearchResults) setShowSearchDropdown(true);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    // Every search is a paid Places call, so a pause that is only a slow typist between
    // two letters must not fire one.
    const now = Date.now();
    searchKeyGapsRef.current = nextKeyGaps(searchKeyGapsRef.current, searchLastKeyAtRef.current, now);
    searchLastKeyAtRef.current = now;
    searchTimerRef.current = setTimeout(() => doVenueSearch(val), searchWaitMs(searchKeyGapsRef.current));
  }, [doVenueSearch, showSearchResults]);

  // A row tapped while a search was still waiting to go: the tap is the
  // answer, so the search is not sent. It used to fire after the tap and
  // reopen the dropdown under the venue sheet, so closing the sheet showed
  // the list again instead of the map.
  const cancelPendingVenueSearch = useCallback(() => {
    if (searchTimerRef.current) { clearTimeout(searchTimerRef.current); searchTimerRef.current = null; }
  }, []);

  // A query searched in the last five minutes answers from the cache and costs nothing.
  const runVenueSearchNow = useCallback(() => {
    if (searchTimerRef.current) { clearTimeout(searchTimerRef.current); searchTimerRef.current = null; }
    const q = venueQueryRef.current;
    if (q && q.trim().length >= 2) doVenueSearch(q);
  }, [doVenueSearch]);

  // RETURN COMMITS THE QUERY TYPED. Rows that already answer it become the
  // pins at once, with no search sent and the one the typing pause still had
  // waiting called off. Otherwise its search goes now, with no wait, and its
  // answer becomes the pins when it lands (doVenueSearch reads
  // pendingPinsCommitRef). A search for the same words already out is not
  // paid twice: the server joins the second request to the first's Google
  // call, or answers it from its five-minute cache. A search for these words
  // that FAILED is no answer: Return sends it again, as it always did. It is
  // the one retry left under "Search is not responding. Try again in a
  // moment.", since a tap on the box skips a search whose words already
  // have rows (review, 2026-11-06).
  const commitVenueSearch = useCallback(() => {
    const q = (venueQueryRef.current || '').trim();
    if (q.length < 2) return;
    if (venueResultsFor === q && !venueLoadError) {
      cancelPendingVenueSearch();
      commitSearchPins(venueResults, null, q);
      return;
    }
    pendingPinsCommitRef.current = q;
    runVenueSearchNow();
  }, [venueResultsFor, venueResults, venueLoadError, commitSearchPins, cancelPendingVenueSearch, runVenueSearchNow]);

  // A ROW TAPPED, OR SEE ALL: the answer on screen becomes the pins. A row
  // also hands over its place, and the map goes there once its pin is on the
  // map (MapLibreMapView's fit effect calls __flockPanToVenue with it, which
  // finds the pin, eases to it and opens its card, as a pin tap does). The
  // row used to ask for the pan itself, which found nothing when the pins
  // were still the nearby ones.
  const commitVenueResults = useCallback((focusVenue = null) => {
    if (!venueResults.length) { requestMapFit(); return; }
    const loc = focusVenue && focusVenue.location;
    const focus = focusVenue ? {
      place_id: focusVenue.place_id,
      lat: loc ? loc.latitude : null,
      lng: loc ? loc.longitude : null,
      name: focusVenue.name,
      address: focusVenue.formatted_address,
      rating: focusVenue.rating,
      photo_url: focusVenue.photo_url || null,
      photo_attribution: focusVenue.photo_attribution || null,
    } : null;
    commitSearchPins(venueResults, focus, venueResultsFor);
  }, [venueResults, venueResultsFor, commitSearchPins, requestMapFit]);

  // Invite user search with debounce
  const inviteTimerRef = useRef(null);
  const inviteSeqRef = useRef(0);
  const handleInviteSearch = useCallback((val) => {
    setInviteSearch(val);
    if (inviteTimerRef.current) clearTimeout(inviteTimerRef.current);
    const mine = ++inviteSeqRef.current;
    if (val.trim().length < 1) { setInviteResults([]); setInviteSearchError(''); setInviteSearching(false); return; }
    setInviteSearching(true);
    setInviteSearchError('');
    inviteTimerRef.current = setTimeout(async () => {
      try {
        const data = await searchUsers(val.trim());
        if (mine !== inviteSeqRef.current) return;
        setInviteResults(data.users || []);
        setInviteSearchError('');
      } catch (err) {
        if (mine !== inviteSeqRef.current) return;
        // A network or server failure is not the same fact as "nobody by that name", and
        // drawing the empty state over it told the person their friend does not exist.
        setInviteResults([]);
        setInviteSearchError(userMessage(err, 'Search is not responding. Try again in a moment.'));
      }
      finally { if (mine === inviteSeqRef.current) setInviteSearching(false); }
    }, 400);
  }, []);

  // Fetch suggested users for invite section
  const loadSuggestedUsers = useCallback(async () => {
    try {
      const data = await getSuggestedUsers();
      setSuggestedUsers(data.users || []);
    } catch { /* ignore */ }
  }, []);

  // Connect panel search with debounce
  const connectTimerRef = useRef(null);
  const connectSeqRef = useRef(0);
  const handleConnectSearch = useCallback((val) => {
    setConnectSearch(val);
    if (connectTimerRef.current) clearTimeout(connectTimerRef.current);
    // See handleInviteSearch: only the latest query's answer counts.
    const mine = ++connectSeqRef.current;
    if (val.trim().length < 1) { setConnectResults([]); setConnectSearchError(''); setConnectSearching(false); return; }
    setConnectSearching(true);
    setConnectSearchError('');
    connectTimerRef.current = setTimeout(async () => {
      try {
        const data = await searchUsers(val.trim());
        if (mine !== connectSeqRef.current) return;
        setConnectResults(data.users || []);
        setConnectSearchError('');
      } catch (err) {
        if (mine !== connectSeqRef.current) return;
        // See handleInviteSearch: a failed search is not an empty result.
        setConnectResults([]);
        setConnectSearchError(userMessage(err, 'Search is not responding. Try again in a moment.'));
      }
      finally { if (mine === connectSeqRef.current) setConnectSearching(false); }
    }, 400);
  }, []);

  // Add Friends screen state (declared before handlers that reference them)
  const [addFriendsTab, setAddFriendsTab] = useState('username');
  const [pendingRequests, setPendingRequests] = useState([]);
  const [pendingRequestsError, setPendingRequestsError] = useState('');
  const [friendSuggestionsError, setFriendSuggestionsError] = useState('');
  const [outgoingRequests, setOutgoingRequests] = useState([]);
  // The Sent rows as last drawn, for a read of somebody who left the list to
  // carry their name and photo (refreshFriendRequests).
  const outgoingRequestsRef = useRef(outgoingRequests);
  outgoingRequestsRef.current = outgoingRequests;
  // Whether the Sent list has been read at least once, so the Requests tab can
  // draw rows still on their way as skeletons instead of as "no requests".
  const [outgoingRequestsLoaded, setOutgoingRequestsLoaded] = useState(false);
  // A failed read of the Sent list, said like pendingRequestsError: with no
  // rows yet it was drawn as "No requests right now", hiding requests you had
  // sent and their Cancel.
  const [outgoingRequestsError, setOutgoingRequestsError] = useState('');
  // The badge on the Requests segment: the same count, handed over on its own
  // so the screen's header does not recompute it.
  const requestsTabBadge = pendingRequests.length;
  const [friendSuggestions, setFriendSuggestions] = useState([]);
  const [addFriendsSearch, setAddFriendsSearch] = useState('');
  const [addFriendsResults, setAddFriendsResults] = useState([]);
  const [addFriendsSearching, setAddFriendsSearching] = useState(false);
  const [addFriendsError, setAddFriendsError] = useState('');
  // THE ACCOUNT'S OWN CODE, KEPT ON THE DEVICE. A code never changes once the
  // server has issued it, and it used to be blanked and asked for again on
  // every visit and every unrelated Try again, so the QR was a grey square for
  // a round trip each time and nothing at all offline, in exactly the
  // basement where two people try to swap codes. It starts from the copy kept
  // for THIS account (a flock* key, so a sign-out sweeps it) and the read
  // refreshes it quietly. myFriendCodeUrl is the link to /add/<code> the share
  // sheet sends, as the server built it. myFriendCodeQr is what the QR code
  // carries, which the server decides (lib/friendCode.js friendQrText): the
  // JSON every build's scanner reads, until the build that reads links is the
  // one in the App Store.
  const cachedFriendCode = useMemo(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(FRIEND_CODE_CACHE_KEY) || 'null');
      if (!saved || !authUser?.id || String(saved.userId) !== String(authUser.id)) return null;
      const code = friendCodeFrom(String(saved.code || ''));
      return code ? { code, url: typeof saved.url === 'string' && saved.url ? saved.url : friendCodeLink(code), qr: friendQrText(code, saved.qr) } : null;
    } catch {
      return null;
    }
  }, [authUser?.id]);
  const [myFriendCode, setMyFriendCode] = useState(() => cachedFriendCode?.code || '');
  const [myFriendCodeUrl, setMyFriendCodeUrl] = useState(() => cachedFriendCode?.url || '');
  const [myFriendCodeQr, setMyFriendCodeQr] = useState(() => cachedFriendCode?.qr || '');
  const [myFriendCodeFailed, setMyFriendCodeFailed] = useState(false);
  const [friendCodeInput, setFriendCodeInput] = useState('');
  const [friendCodeLoading, setFriendCodeLoading] = useState(false);
  const [contactsUsers, setContactsUsers] = useState([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  // null until a check has actually run.
  const [contactsResult, setContactsResult] = useState(null);
  // Once there is a result it carries its own retryAt.
  const [contactsRetryAt, setContactsRetryAt] = useState(null);
  // The screen reads contactsPermission, below, which a refusal this session overrides.
  const [contactsPermissionRead, setContactsPermissionRead] = useState(null);
  // iOS asks for the address book once per install and a denial is permanent until the
  // person changes it in Settings.
  const [contactsDenied, setContactsDenied] = useState(false);
  // The device has no address book to read at all.
  const [contactsUnavailable, setContactsUnavailable] = useState(false);
  // One word for the tab: what a refusal or a dead plugin said this session,
  // else what the last read of the permission said.
  const contactsPermission = contactsDenied ? 'denied' : contactsUnavailable ? 'unavailable' : contactsPermissionRead;
  // The half that needs no permission, no plugin and no address book: type one number.
  const [phoneLookupInput, setPhoneLookupInput] = useState('');
  const [phoneLookupLoading, setPhoneLookupLoading] = useState(false);
  const [phoneLookupUsers, setPhoneLookupUsers] = useState(null);
  const [phoneLookupError, setPhoneLookupError] = useState('');
  // Computed eagerly (not defaulted to false) so the Contacts tab does not
  // flash into existence for one render before the check runs.
  const [contactsSupported, setContactsSupported] = useState(contactsAvailable);
  // All this component holds is whether it is open.
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  // Counts the times "Type the code instead" was used. The screen focuses its
  // code field each time this moves, which a boolean could not say twice.
  const [focusCodeFieldRequest, setFocusCodeFieldRequest] = useState(0);
  // The friend's code a link brought in, while its sheet is up: { code, phase: 'loading'
  // | 'ready' | 'missing' | 'error', user, status, busy }, or null.
  const [friendLinkSheet, setFriendLinkSheet] = useState(null);

  // The header's friend count, read again after a change that moved it.
  const friendCountSeqRef = useRef(0);
  const refreshFriendCount = useCallback(() => {
    const mine = ++friendCountSeqRef.current;
    getUserStats().then(d => { if (mine === friendCountSeqRef.current && typeof d?.friendCount === 'number') setFriendCount(d.friendCount); }).catch(() => {});
  }, []);

  // When each person was last written here, on a count that only goes up, so a list read
  // can tell its rows from newer news.
  const relationshipWrittenRef = useRef({ now: 0, at: new Map(), settling: new Map(), settlingAt: new Map() });
  const applyRelationship = useCallback((user, status, infoAt) => {
    if (!user || user.id === undefined || user.id === null) return;
    const id = user.id;
    // Nobody you have blocked is written anywhere.
    if (blockedIdsRef.current.has(String(id))) return;
    const written = relationshipWrittenRef.current;
    // Never older than what is already written about them.
    if (infoAt !== undefined && (written.at.get(String(id)) || 0) > infoAt) return;
    written.at.set(String(id), infoAt !== undefined ? infoAt : ++written.now);
    const row = { id, name: user.name || '', profile_image_url: user.profile_image_url || null, created_at: user.created_at || new Date().toISOString(), first_message: user.first_message || null };
    setFriendStatuses(prev => ({ ...prev, [id]: status }));
    // A request already listed keeps its row, and takes the message when one
    // has been added to it since.
    setPendingRequests(prev => (status === 'incoming'
      ? (prev.some(r => r.id === id) ? (row.first_message ? prev.map(r => (r.id === id ? { ...r, first_message: row.first_message } : r)) : prev) : [row, ...prev])
      : prev.filter(r => r.id !== id)));
    setOutgoingRequests(prev => (status === 'pending'
      ? (prev.some(r => r.id === id) ? prev : [row, ...prev])
      : prev.filter(r => r.id !== id)));
    if (status === 'accepted') refreshFriendCount();
  }, [refreshFriendCount]);

  /* A failed read leaves things as they are for the next list read. */
  const settleFromServer = useCallback((user) => {
    if (!user || user.id === undefined || user.id === null) return;
    const written = relationshipWrittenRef.current;
    const id = String(user.id);
    const mine = (written.settling.get(id) || 0) + 1;
    written.settling.set(id, mine);
    written.now += 1;
    const askedAt = written.now;
    written.settlingAt.set(id, askedAt);
    getFriendshipStatus(user.id)
      .then((s) => {
        if (written.settling.get(id) !== mine || (written.at.get(id) || 0) > askedAt) return;
        const status = s?.status === 'accepted' ? 'accepted'
          : s?.status === 'pending' ? (s.requester_id != null && String(s.requester_id) === String(user.id) ? 'incoming' : 'pending')
          : 'none';
        // Stamped with when it was asked, which is how old its word is.
        applyRelationship(user, status, askedAt);
      })
      .catch(() => { /* the next list read settles it */ });
  }, [applyRelationship]);

  /* Optimistic, with a rollback, like updateFlockVotes. */
  const handleSendFriendRequest = useCallback(async (user) => {
    // Read through the ref, as Cancel does: friendStatuses is declared further
    // down this component.
    const before = friendStatusesRef.current[user.id];
    // Marked while the answer is out, so a Sent list read that lands meanwhile (one the
    // server can have read before it stored this request) leaves the tap's Pending alone.
    const busyKey = `add:${user.id}`;
    friendRequestBusyRef.current.add(busyKey);
    // News about them written while the answer is out is newer than the tap.
    const tappedAt = relationshipWrittenRef.current.now;
    const movedSince = () => (relationshipWrittenRef.current.at.get(String(user.id)) || 0) > tappedAt;
    setFriendStatuses(prev => ({ ...prev, [user.id]: 'pending' }));
    try {
      const data = await sendFriendRequest(user.id);
      const status = data?.status || 'pending';
      if (status === 'accepted') {
        const moved = movedSince();
        applyRelationship(user, 'accepted');
        if (data?.message && !moved) showToast(data.message);
      } else if (status === 'pending') {
        if (movedSince()) settleFromServer(user);
        else applyRelationship(user, 'pending');
      } else {
        if (movedSince()) settleFromServer(user);
        else applyRelationship(user, 'none');
        showToast(data?.message || "That friend request didn't send.", 'error');
      }
    } catch (err) {
      const moved = movedSince();
      if (!moved) {
        setFriendStatuses(prev => {
          const next = { ...prev };
          if (before === undefined) delete next[user.id];
          else next[user.id] = before;
          return next;
        });
      } else {
        // A failure that may still have reached the server, beside newer news.
        settleFromServer(user);
      }
      if (needsEmailVerification(err, 'add friends')) return;
      if (!moved) showToast(userMessage(err, "That friend request didn't send."), 'error');
    } finally {
      friendRequestBusyRef.current.delete(busyKey);
    }
  }, [showToast, needsEmailVerification, applyRelationship, settleFromServer]);

  // Add Friends screen handlers
  const addFriendsTimerRef = useRef(null);
  const addFriendsSeqRef = useRef(0);
  const handleAddFriendsSearch = useCallback((val) => {
    setAddFriendsSearch(val);
    if (addFriendsTimerRef.current) clearTimeout(addFriendsTimerRef.current);
    // See handleInviteSearch: only the latest query's answer counts.
    const mine = ++addFriendsSeqRef.current;
    if (val.trim().length < 1) { setAddFriendsResults([]); setAddFriendsError(''); setAddFriendsSearching(false); return; }
    setAddFriendsSearching(true);
    setAddFriendsError('');
    addFriendsTimerRef.current = setTimeout(async () => {
      try {
        const data = await searchUsers(val.trim());
        if (mine !== addFriendsSeqRef.current) return;
        setAddFriendsResults(data.users || []);
        setAddFriendsError('');
      } catch (err) {
        if (mine !== addFriendsSeqRef.current) return;
        // See handleInviteSearch: a failed search is not an empty result.
        setAddFriendsResults([]);
        setAddFriendsError(userMessage(err, 'Search is not responding. Try again in a moment.'));
      }
      finally { if (mine === addFriendsSeqRef.current) setAddFriendsSearching(false); }
    }, 400);
  }, []);

  // The account's own code, read quietly.
  const myFriendCodeRef = useRef(myFriendCode);
  myFriendCodeRef.current = myFriendCode;
  const friendCodeReadRef = useRef(null);
  const loadMyFriendCode = useCallback(() => {
    const userId = authUser?.id;
    if (!userId) return Promise.resolve(null);
    if (friendCodeReadRef.current) return friendCodeReadRef.current;
    setMyFriendCodeFailed(false);
    const read = getMyFriendCode()
      .then((d) => {
        const code = d?.code ? (friendCodeFrom(String(d.code)) || String(d.code)) : '';
        if (!code) {
          if (!myFriendCodeRef.current) setMyFriendCodeFailed(true);
          return null;
        }
        const url = typeof d.url === 'string' && d.url ? d.url : friendCodeLink(code);
        setMyFriendCode(code);
        setMyFriendCodeUrl(url);
        const qr = friendQrText(code, d.qr);
        setMyFriendCodeQr(qr);
        try { localStorage.setItem(FRIEND_CODE_CACHE_KEY, JSON.stringify({ userId, code, url, qr })); } catch { /* storage blocked: read again next visit */ }
        return code;
      })
      .catch((e) => {
        console.error('[AddFriends] Friend code:', e.message);
        if (!myFriendCodeRef.current) setMyFriendCodeFailed(true);
        return null;
      })
      .finally(() => { friendCodeReadRef.current = null; });
    friendCodeReadRef.current = read;
    return read;
  }, [authUser?.id]);

  // Requests answered on this device whose answer is still out, or (for a decline) still
  // inside its Undo window.
  const friendRequestBusyRef = useRef(new Set());
  // Whose request was cancelled here, and when: a conversation list asked for
  // before that still names the message that went with it (loadDmConversations).
  const firstMessageCancelledRef = useRef(new Map());
  const decliningRef = useRef(new Map());

  // Each list keeps its own error and its own sequence, so a slower read never lands over
  // a newer one.
  const pendingReadSeqRef = useRef(0);
  const outgoingReadSeqRef = useRef(0);
  const refreshFriendRequests = useCallback(() => {
    const written = relationshipWrittenRef.current;
    written.now += 1;
    const asked = written.now;
    const writtenSince = (id) => (written.at.get(String(id)) || 0) > asked;
    const supersedeOlderReads = (rows) => {
      for (const r of rows) {
        const id = String(r.id);
        if ((written.settlingAt.get(id) || 0) < asked) written.settling.set(id, (written.settling.get(id) || 0) + 1);
      }
    };
    const p = ++pendingReadSeqRef.current;
    getPendingRequests()
      .then(d => {
        if (p !== pendingReadSeqRef.current) return;
        const settling = (r) => friendRequestBusyRef.current.has(r.id) || decliningRef.current.has(r.id) || writtenSince(r.id);
        const listed = Array.isArray(d) ? d : (d?.requests || []);
        const rows = listed.filter(r => !settling(r));
        supersedeOlderReads(rows);
        const named = new Map(listed.map(r => [String(r.id), r]));
        setPendingRequests(prev => {
          const kept = prev.filter(r => writtenSince(r.id)).map(r => (r.name ? r : { ...r, ...(named.get(String(r.id)) || {}) }));
          return kept.length ? [...kept, ...rows] : rows;
        });
        setPendingRequestsError('');
      })
      .catch(e => { if (p !== pendingReadSeqRef.current) return; console.error('[AddFriends] Pending:', e.message); setPendingRequestsError(userMessage(e, 'Your friend requests are not loading right now.')); });
    const o = ++outgoingReadSeqRef.current;
    getOutgoingRequests().then(d => {
      if (o !== outgoingReadSeqRef.current) return;
      const listed = d?.requests || [];
      const sent = new Set(listed.map(r => String(r.id)));
      // A Cancel or an Add whose answer is still out, or newer news: that
      // person's row is theirs to settle, not this read's.
      const unsettled = (id) => friendRequestBusyRef.current.has(`out:${id}`) || friendRequestBusyRef.current.has(`add:${id}`) || writtenSince(id);
      const requests = listed.filter(r => !unsettled(r.id));
      supersedeOlderReads(requests);
      // The rows as drawn before this list, for the names of those who left it.
      const drawnBefore = outgoingRequestsRef.current;
      const named = new Map(listed.map(r => [String(r.id), r]));
      setOutgoingRequests(prev => {
        const kept = prev.filter(r => writtenSince(r.id)).map(r => (r.name ? r : { ...r, ...(named.get(String(r.id)) || {}) }));
        return kept.length ? [...kept, ...requests] : requests;
      });
      setOutgoingRequestsLoaded(true);
      setOutgoingRequestsError('');
      // Seed the search rows too: a request you have already sent must read "Pending",
      // not a fresh Add button that would send a second one.
      const before = friendStatusesRef.current;
      setFriendStatuses(prev => {
        const next = { ...prev };
        for (const r of requests) if (!next[r.id] || next[r.id] === 'none') next[r.id] = 'pending';
        return next;
      });
      Object.keys(before)
        .filter(id => before[id] === 'pending' && !sent.has(id) && !unsettled(id))
        .slice(0, 5)
        .forEach((id) => settleFromServer(drawnBefore.find(r => String(r.id) === id) || { id: Number(id) || id }));
    }).catch(e => {
      console.error('[AddFriends] Outgoing:', e.message);
      if (o !== outgoingReadSeqRef.current) return;
      setOutgoingRequestsLoaded(true);
      setOutgoingRequestsError(userMessage(e, 'The requests you sent are not loading right now.'));
    });
  }, [settleFromServer]);

  // SOMEBODY WHO ASKED YOU READS ACCEPT, WHEREVER THEY APPEAR. The rows on
  // Search, People you may know and Contacts read friendStatuses, and nothing
  // used to put a received request there, so the person who had asked you was
  // offered Add. Kept in step with the Requests list from here, whichever way
  // the list changed: the boot read, a refresh, the socket, an answer. A
  // request that has left the list (withdrawn, or declined) leaves 'none'
  // behind, so a contacts match that said 'incoming' when the check ran stops
  // offering Accept. One whose Accept is still out keeps its word until the
  // answer writes where they land: an Add in the meantime would read as a tap
  // that had failed.
  useEffect(() => {
    const answering = (id) => friendRequestBusyRef.current.has(id) || friendRequestBusyRef.current.has(Number(id));
    setFriendStatuses(prev => {
      const asked = new Set(pendingRequests.map(r => String(r.id)));
      let next = prev;
      const edit = () => { if (next === prev) next = { ...prev }; return next; };
      for (const r of pendingRequests) {
        if (prev[r.id] !== 'incoming' && prev[r.id] !== 'accepted') edit()[r.id] = 'incoming';
      }
      for (const id of Object.keys(prev)) {
        if (prev[id] === 'incoming' && !asked.has(id) && !answering(id)) edit()[id] = 'none';
      }
      return next;
    });
  }, [pendingRequests]);

  const loadAddFriendsData = useCallback(async () => {
    setContactsSupported(contactsAvailable());
    if (!authUser?.id) return;
    // Load each independently so one failure doesn't block the rest
    loadMyFriendCode();
    refreshFriendRequests();
    getFriendSuggestions()
      .then(d => { setFriendSuggestions(d.suggestions || []); setFriendSuggestionsError(''); })
      .catch(e => { console.error('[AddFriends] Suggestions:', e.message); setFriendSuggestionsError(userMessage(e, 'Quick Add is not loading right now.')); });
    // The friends list is the ground truth for 'accepted', so seed from it.
    getFriends().then(d => {
      const friends = Array.isArray(d.friends) ? d.friends : [];
      if (friends.length) {
        setFriendStatuses(prev => {
          const next = { ...prev };
          for (const fr of friends) next[fr.id] = 'accepted';
          return next;
        });
      }
    }).catch(e => console.error('[AddFriends] Friends:', e.message));
  }, [authUser?.id, loadMyFriendCode, refreshFriendRequests]);


  const handleAcceptFriendRequest = useCallback(async (userId) => {
    if (friendRequestBusyRef.current.has(userId)) return;
    friendRequestBusyRef.current.add(userId);
    const at = pendingRequests.findIndex(r => r.id === userId);
    const request = at === -1 ? null : pendingRequests[at];
    const tappedAt = relationshipWrittenRef.current.now;
    const movedSince = () => (relationshipWrittenRef.current.at.get(String(userId)) || 0) > tappedAt;
    setPendingRequests(prev => prev.filter(r => r.id !== userId));
    try {
      await acceptFriendRequest(userId);
      if (movedSince()) { settleFromServer(request || { id: userId }); return; }
      applyRelationship(request || { id: userId }, 'accepted');
      showToast('Friend request accepted.');
    } catch (err) {
      // The requester withdrew it (Cancel on Sent Requests tells nobody), so the server
      // answers 404.
      if (err?.status === 404) {
        setPendingRequests(prev => prev.filter(r => r.id !== userId));
        if (!movedSince()) applyRelationship(request || { id: userId }, 'none');
        showToast('That request was withdrawn.');
        return;
      }
      if (movedSince()) { settleFromServer(request || { id: userId }); return; }
      setPendingRequests(prev => withRowAt(prev, at, request));
      // The server's "confirm your email" refusal used to land here as a red
      // toast with no resend, beside a request that stayed on screen.
      if (needsEmailVerification(err, 'add friends')) return;
      if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't accept that request. Try again."), 'error');
    } finally {
      friendRequestBusyRef.current.delete(userId);
    }
  }, [pendingRequests, showToast, needsEmailVerification, applyRelationship, settleFromServer]);

  /* The X sits beside Accept, and a mis-tap on it lost the request for good: the person
     who asked could not ask again for a day, and nothing on the screen said so. */
  const [decliningRequests, setDecliningRequests] = useState([]);
  const handleDeclineFriendRequest = useCallback((userId) => {
    if (friendRequestBusyRef.current.has(userId) || decliningRef.current.has(userId)) return;
    const at = pendingRequests.findIndex(r => r.id === userId);
    const request = at === -1 ? null : pendingRequests[at];
    // As for Accept: news since the tap outranks this Decline's answer.
    const tappedAt = relationshipWrittenRef.current.now;
    const movedSince = () => (relationshipWrittenRef.current.at.get(String(userId)) || 0) > tappedAt;
    setPendingRequests(prev => prev.filter(r => r.id !== userId));
    // `at` goes with the row so the tab can draw it where it was.
    setDecliningRequests(prev => [...prev.filter(r => r.id !== userId), { ...(request || { id: userId, name: '', profile_image_url: null }), at }]);
    const send = async () => {
      decliningRef.current.delete(userId);
      setDecliningRequests(prev => prev.filter(r => r.id !== userId));
      friendRequestBusyRef.current.add(userId);
      try {
        await declineFriendRequest(userId);
        if (movedSince()) { settleFromServer(request || { id: userId }); return; }
        // Nothing between you now, through the one writer: off again (for the
        // same reload as Accept), and no Accept left on their other rows.
        applyRelationship(request || { id: userId }, 'none');
      } catch (err) {
        // Nothing pending from them any more (withdrawn, or answered on another
        // device): the row stays gone, which is what the tap asked for.
        if (err?.status === 404) return;
        if (movedSince()) { settleFromServer(request || { id: userId }); return; }
        setPendingRequests(prev => withRowAt(prev, at, request));
        if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't decline that request. Try again."), 'error');
      } finally {
        friendRequestBusyRef.current.delete(userId);
      }
    };
    decliningRef.current.set(userId, { timer: setTimeout(send, DECLINE_UNDO_MS), at, request, movedSince });
  }, [pendingRequests, showToast, applyRelationship, settleFromServer]);
  const handleUndoDecline = useCallback((userId) => {
    const waiting = decliningRef.current.get(userId);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    decliningRef.current.delete(userId);
    setDecliningRequests(prev => prev.filter(r => r.id !== userId));
    if (waiting.movedSince && waiting.movedSince()) return;
    setPendingRequests(prev => withRowAt(prev, waiting.at, waiting.request));
  }, []);
  // A decline still inside its window when the session ends is never sent.
  useEffect(() => () => {
    decliningRef.current.forEach((waiting) => clearTimeout(waiting.timer));
    decliningRef.current.clear();
  }, []);

  const handleCancelOutgoingRequest = useCallback(async (userId) => {
    const key = `out:${userId}`;
    if (friendRequestBusyRef.current.has(key)) return;
    friendRequestBusyRef.current.add(key);
    const at = outgoingRequests.findIndex(r => r.id === userId);
    const request = at === -1 ? null : outgoingRequests[at];
    // Read through the ref: friendStatuses is declared further down this
    // component, so it cannot be one of this callback's dependencies.
    const statusBefore = friendStatusesRef.current[userId];
    const tappedAt = relationshipWrittenRef.current.now;
    const movedSince = () => (relationshipWrittenRef.current.at.get(String(userId)) || 0) > tappedAt;
    setOutgoingRequests(prev => prev.filter(r => r.id !== userId));
    setFriendStatuses(prev => ({ ...prev, [userId]: 'none' }));
    try {
      await cancelFriendRequest(userId);
      // Nothing between you now, through the one writer: off again on success, for the
      // same reload as Accept, and its Pending mark with it.
      if (movedSince()) settleFromServer(request || { id: userId });
      else applyRelationship(request || { id: userId }, 'none');
      // The message the request was carrying went with it.
      firstMessageCancelledRef.current.set(String(userId), Date.now());
      setDirectMessages(prev => dropWaiting(prev, userId, selectedDmIdRef.current));
    } catch (err) {
      // They accepted it while this list was stale. The friendship stays, and
      // the row goes where a friend's row goes.
      if (err?.status === 409 && err?.data?.status === 'accepted') {
        applyRelationship(request || { id: userId }, 'accepted');
        showToast(`${request?.name || 'They'} already accepted. You're friends now.`);
        return;
      }
      // Nothing left to cancel: the row stays gone, and so does the message it
      // was carrying (cancelled on another device, or they were blocked).
      if (err?.status === 404) {
        firstMessageCancelledRef.current.set(String(userId), Date.now());
        setDirectMessages(prev => dropWaiting(prev, userId, selectedDmIdRef.current));
        return;
      }
      // Their side moved meanwhile: nothing is put back over it, and the
      // server says where you stand.
      if (movedSince()) { settleFromServer(request || { id: userId }); return; }
      setOutgoingRequests(prev => withRowAt(prev, at, request));
      // Back to what it said, unless something newer has been written since
      // the tap's 'none'.
      setFriendStatuses(prev => {
        if (prev[userId] !== 'none') return prev;
        const next = { ...prev };
        if (statusBefore === undefined) delete next[userId];
        else next[userId] = statusBefore;
        return next;
      });
      if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't cancel that request. Try again."), 'error');
    } finally {
      friendRequestBusyRef.current.delete(key);
    }
  }, [outgoingRequests, showToast, applyRelationship, settleFromServer]);

  /* One add by code, for the box, the scanner and a link's sheet. */
  const sendFriendCode = useCallback(async (code) => {
    const askedAt = relationshipWrittenRef.current.now;
    const data = await addFriendByCode(code);
    const status = data?.status || 'pending';
    if (data?.user) {
      const movedSince = (relationshipWrittenRef.current.at.get(String(data.user.id)) || 0) > askedAt;
      if (status === 'accepted') applyRelationship(data.user, 'accepted');
      else if (!movedSince) applyRelationship(data.user, status === 'pending' ? 'pending' : 'none');
      else settleFromServer(data.user);
    }
    if (pendingFriendCode() === code) forgetFriendCode();
    return {
      ok: status === 'pending' || status === 'accepted',
      status,
      user: data?.user || null,
      message: data?.message || (status === 'accepted' ? "You're friends now." : status === 'pending' ? 'Friend request sent.' : "That friend request didn't send."),
    };
  }, [applyRelationship, settleFromServer]);

  // Any shape friendCodeFrom reads works here (a pasted invite, a link, no prefix, a
  // space, a full stop).
  const friendCodeBusyRef = useRef(false);
  const handleAddByCode = useCallback(async (typed) => {
    const raw = typeof typed === 'string' ? typed : friendCodeInput;
    if (!raw || !raw.trim() || friendCodeBusyRef.current) return;
    const code = friendCodeFrom(raw);
    if (!code) {
      showToast("That isn't a Flock code. A code looks like FLOCK-XXXXXXXX.", 'error');
      return;
    }
    // Said here rather than spent on a request the server would refuse.
    if (myFriendCode && code === myFriendCode) {
      showToast("That's your own code.");
      return;
    }
    friendCodeBusyRef.current = true;
    setFriendCodeLoading(true);
    // The code waiting from a link when this went, so a refusal below does not
    // write over a link opened while it was out.
    const keptBefore = pendingFriendCode();
    try {
      const result = await sendFriendCode(code);
      if (result.ok) {
        showToast(result.message);
        return code;
      }
      showToast(result.message, 'error');
    } catch (err) {
      // Kept for after the confirmation: the sheet that follows it offers the
      // same person again, so the code is not typed twice.
      if (needsEmailVerification(err, 'add friends')) {
        if (pendingFriendCode() === keptBefore) rememberFriendCode(code);
        return;
      }
      showToast(userMessage(err, "Couldn't add that friend. Try again."), 'error');
    } finally {
      friendCodeBusyRef.current = false;
      setFriendCodeLoading(false);
    }
  }, [friendCodeInput, myFriendCode, showToast, needsEmailVerification, sendFriendCode]);

  // Reading the address book, on whichever platform this is.
  const contactsRunRef = useRef(false);
  const contactsUsersRef = useRef(contactsUsers);
  contactsUsersRef.current = contactsUsers;
  const contactsResultRef = useRef(contactsResult);
  contactsResultRef.current = contactsResult;
  // Unblocking somebody takes them out of it.
  const contactsBlockedRef = useRef(new Set());
  // Emptied when this screen's tree goes, so a late answer after it finds nobody signed
  // in.
  const contactsAccountRef = useRef(authUser?.id);
  contactsAccountRef.current = authUser?.id;
  useEffect(() => () => { contactsAccountRef.current = null; }, []);
  const handleSyncContacts = useCallback(async () => {
    if (contactsRunRef.current) return;
    if (emailUnconfirmed) { setVerifyNote(''); setVerifyPrompt('add friends'); return; }
    contactsRunRef.current = true;
    setContactsLoading(true);
    setContactsDenied(false);
    setContactsUnavailable(false);
    const userId = authUser?.id;
    const signedIn = () => contactsAccountRef.current === userId;
    const cursor = readContactsCursor(userId);
    // The server's whole list, as loadBlockedUsers reads it; a failed read leaves it be.
    const blocksRead = getBlockedUsers()
      .then((d) => { if (signedIn() && Array.isArray(d?.blocked)) blockedIdsRef.current = new Set(d.blocked.map(b => String(b.user_id))); })
      .catch(() => { /* the list stays as it was */ });
    try {
      const [data] = await Promise.all([syncContacts(findFriendsByPhone, { cursor }), blocksRead]);
      if (data.permission === 'granted' || data.permission === 'limited') setContactsPermissionRead(data.permission);
      // The runs this one carried on from, when it did: their counts, and the
      // people they found.
      const carried = data.startBatch > 0 && cursor ? cursor : null;
      const sent = data.sent + (carried ? Number(carried.sent) || 0 : 0);
      const checked = data.checked + (carried ? Number(carried.checked) || 0 : 0);
      const summary = (matched) => ({
        checked,
        total: data.total,
        sent,
        unreadable: Math.max(0, sent - checked),
        notReached: data.notReached,
        throttled: data.throttled,
        retryAt: data.retryAt,
        contactCount: data.contactCount,
        permission: data.permission,
        // Which book this is about, so a refused run can tell it from a book
        // that has changed since.
        book: data.book,
        matched,
      });
      // A run that carries a pass on is over the same book by definition: syncContacts
      // carries on only then.
      const sameBook = Boolean(carried) || Boolean(cursor && cursor.book && cursor.book === data.book);
      // WHAT IS NOT CAUGHT, ON PURPOSE. Somebody who blocked you while this app
      // was closed, or asleep in the background, heard by no event, stays on a
      // big book's list until the pass has been through every number, and a tap
      // on them answers "User not found". The server answers a block, a ban, a
      // deleted account and a spent probe budget with one and the same 404, on
      // purpose (routes/users.js /card), so nothing a client can ask tells a
      // block from the rest without telling a blocked person they are blocked.
      const passSoFar = carried ? (carried.users || []) : [];
      const lastPass = !sameBook ? [] : (carried ? (carried.previous || []) : (cursor.users || []));
      const clean = (list) => list.filter(u => !blockedIdsRef.current.has(String(u.id)) && !contactsBlockedRef.current.has(String(u.id)));
      const once = (list) => [...new Map(list.map(u => [u.id, u])).values()];
      const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
      const lists = (found, done) => {
        const pass = clean(once([...passSoFar, ...found])).sort(byName);
        return { pass, shown: done ? pass : clean(once([...lastPass, ...pass])).sort(byName) };
      };
      if (data.throttled && data.answered === 0) {
        const onScreen = contactsResultRef.current;
        if (onScreen && onScreen.book === data.book) {
          const onList = contactsUsersRef.current || [];
          const kept = clean(onList);
          if (kept.length !== onList.length) setContactsUsers(kept);
          setContactsResult(prev => (prev ? { ...prev, throttled: true, retryAt: data.retryAt, matched: kept.length } : prev));
        } else if (carried) {
          // Nothing on screen yet (the app was closed part way through a
          // pass): what the pass's earlier runs checked and found.
          const { shown } = lists([], false);
          setContactsUsers(shown);
          setContactsResult(summary(shown.length));
          setContactsRetryAt(null);
        } else {
          // Nothing checked, so nothing to say about anybody; and what was on
          // screen was about a book that has changed since.
          if (onScreen) {
            setContactsUsers([]);
            setContactsResult(null);
          }
          setContactsRetryAt(data.retryAt);
        }
        return;
      }
      const done = data.nextBatch === null;
      const { pass, shown } = lists(data.users, done);
      const keptLast = clean(lastPass);
      if (signedIn()) writeContactsCursor(userId, done
        ? { total: data.total, book: data.book, users: pass }
        : { nextBatch: data.nextBatch, total: data.total, book: data.book, sent, checked, users: pass, ...(keptLast.length ? { previous: keptLast } : {}) });
      setContactsUsers(shown);
      setContactsResult(summary(shown.length));
      setContactsRetryAt(null);
      if (data.failed) showToast("Some of your contacts couldn't be checked. Try again in a moment.", 'error');
    } catch (err) {
      // Dismissing a picker is not an error and gets no toast at all. The
      // screen is exactly as it was before the tap, which is the truth.
      if (err?.code === 'cancelled') return;
      // Both of these are states the tab renders, not things to announce over the top of
      // it.
      if (err?.code === 'denied') { setContactsDenied(true); return; }
      if (err?.code === 'unavailable') { setContactsUnavailable(true); return; }
      // 429 never lands here: syncContacts treats a spent allowance as a
      // partial result and reports it through `throttled`.
      if (!needsEmailVerification(err, 'add friends')) showToast(userMessage(err, 'Could not check your contacts'), 'error');
    } finally {
      contactsRunRef.current = false;
      setContactsLoading(false);
    }
  }, [authUser?.id, emailUnconfirmed, showToast, needsEmailVerification]);

  // No permission, no plugin, no address book, and metered on the server as the friend
  // probe rather than as a contact sync.
  const phoneLookupSeqRef = useRef(0);
  const phoneLookupInputRef = useRef(phoneLookupInput);
  phoneLookupInputRef.current = phoneLookupInput;
  const handleLookupByNumber = useCallback(async (typed) => {
    const value = (typeof typed === 'string' ? typed : phoneLookupInput).trim();
    if (!value) return;
    // Refused by the server until the email is confirmed, so it is said
    // before the request rather than after it.
    if (emailUnconfirmed) { setVerifyNote(''); setVerifyPrompt('add friends'); return; }
    const mine = ++phoneLookupSeqRef.current;
    const stillAsked = () => mine === phoneLookupSeqRef.current && phoneLookupInputRef.current.trim() === value;
    setPhoneLookupLoading(true);
    setPhoneLookupError('');
    try {
      const data = await findFriendsByPhone([value]);
      if (!stillAsked()) return;
      // checked === 0 means the server could not read that as a phone number, so it never
      // looked.
      if (data && data.checked === 0) {
        setPhoneLookupUsers(null);
        setPhoneLookupError('We could not read that as a phone number. Try it with the area code.');
        return;
      }
      setPhoneLookupUsers(data.users || []);
    } catch (err) {
      const current = stillAsked();
      if (current) setPhoneLookupUsers(null);
      // The confirm sheet is about the account, whichever number asked.
      if (needsEmailVerification(err, 'add friends') || !current) return;
      // The server writes the refusal for a spent allowance, and it says how
      // long to wait. Show it as it came.
      setPhoneLookupError(userMessage(err, 'That lookup did not go through. Try again.'));
    } finally {
      if (mine === phoneLookupSeqRef.current) setPhoneLookupLoading(false);
    }
  }, [phoneLookupInput, emailUnconfirmed, needsEmailVerification]);

  // IT CARRIES THE LINK NOW, not an App Store link and a code to retype. The
  // link (myFriendCodeUrl, /add/<code>) opens the website's page for somebody
  // without Flock, with the App Store and the web app on it, and it keeps the
  // code through their sign-up, so the account they make is shown who sent it.
  const handleInviteFriend = useCallback(async () => {
    await shareFriendCode({ code: myFriendCode, url: myFriendCodeUrl, showToast, copiedNote: 'Invite copied. Paste it into a text.' });
  }, [myFriendCode, myFriendCodeUrl, showToast]);

  // New Message and Discover's people search.
  const inviteWaiting = !myFriendCode && !myFriendCodeFailed;
  const inviteFromSearch = useCallback(() => {
    if (myFriendCode) { handleInviteFriend(); return; }
    showToast('Your code did not load. Trying again.', 'error');
    loadMyFriendCode();
  }, [myFriendCode, handleInviteFriend, showToast, loadMyFriendCode]);

  // The Share button on the QR card: the same link, for a friend who is not
  // standing next to you.
  const handleShareMyCode = useCallback(async () => {
    await shareFriendCode({ code: myFriendCode, url: myFriendCodeUrl, showToast });
  }, [myFriendCode, myFriendCodeUrl, showToast]);

  // components/QrScanner.js owns the camera, the decoding and every state in between;
  // this decides only whether it is on screen, and what a read code does.
  const openQrScanner = useCallback(() => { setQrScannerOpen(true); }, []);
  const closeQrScanner = useCallback(() => { setQrScannerOpen(false); }, []);
  const typeCodeInstead = useCallback((reason) => {
    setQrScannerOpen(false);
    setAddFriendsTab('qr');
    setFocusCodeFieldRequest(n => n + 1);
    if (reason === 'unsupported') showToast("This browser can't open the camera. Type your friend's code instead.", 'warning');
  }, [showToast]);
  const addFromScanner = useCallback(async (code) => {
    // As for the code box: a link opened while this was out keeps its code.
    const keptBefore = pendingFriendCode();
    try {
      const result = await sendFriendCode(code);
      if (!result.ok) return { ok: false, message: result.message };
      hapticSuccess();
      // Said again here, so it is still on screen after the scanner closes.
      showToast(result.message);
      return { ok: true, message: result.message };
    } catch (err) {
      if (needsEmailVerification(err, 'add friends')) {
        if (pendingFriendCode() === keptBefore) rememberFriendCode(code);
        return { ok: false, close: true };
      }
      return { ok: false, message: userMessage(err, 'Could not add that friend. Try again.') };
    }
  }, [sendFriendCode, showToast, needsEmailVerification]);
  useEffect(() => {
    if (currentScreen !== 'addFriends') setQrScannerOpen(false);
  }, [currentScreen]);

  /*
     The code arrives from a universal link (the push router's 'addFriend'
     intent), from the website's page through a sign-in (the code it kept), or
     from a scan or a typed code the server refused for an unconfirmed email.
  */
  const friendLinkSeqRef = useRef(0);
  // The code the sheet is up for, set the moment it opens. The same link can
  // arrive twice a moment apart (the code kept through a sign-in, read on the
  // way in, and the link's own intent from the queue), and each read is
  // charged to the probe budget, so the second is the same sheet, not a
  // second read. Try again asks again on purpose (`again`).
  const friendLinkCodeRef = useRef(null);
  const friendLinkSheetRef = useRef(friendLinkSheet);
  friendLinkSheetRef.current = friendLinkSheet;
  const openFriendLink = useCallback((raw, { again = false } = {}) => {
    const code = friendCodeFrom(String(raw || ''));
    if (!code) return;
    rememberFriendCode(code);
    // The sheet would be under the scanner.
    setQrScannerOpen(false);
    if (!again && friendLinkCodeRef.current === code) return;
    friendLinkCodeRef.current = code;
    const mine = ++friendLinkSeqRef.current;
    const settle = (patch) => setFriendLinkSheet(prev => (prev && prev.code === code && mine === friendLinkSeqRef.current ? { ...prev, ...patch } : prev));
    if (myFriendCodeRef.current && code === myFriendCodeRef.current) {
      setFriendLinkSheet({ code, phase: 'ready', user: null, status: 'self', busy: false });
      return;
    }
    setFriendLinkSheet({ code, phase: 'loading', user: null, status: null, busy: false });
    getFriendByCode(code)
      .then((d) => {
        const status = ['none', 'outgoing', 'incoming', 'accepted', 'self'].includes(d?.status) ? d.status : 'none';
        settle({ phase: 'ready', user: d?.user || null, status });
      })
      .catch((err) => {
        if (err?.status === 404 || err?.status === 400) {
          // This read only: a link opened since, this same one opened again
          // included, keeps the code it brought, and its own read decides.
          if (mine === friendLinkSeqRef.current && pendingFriendCode() === code) forgetFriendCode();
          settle({ phase: 'missing' });
          return;
        }
        // An unconfirmed address can be refused the read too. The sheet goes,
        // the confirm sheet comes, and the code waits for it.
        if (needsEmailVerification(err, 'add friends')) {
          if (mine === friendLinkSeqRef.current) {
            friendLinkCodeRef.current = null;
            setFriendLinkSheet(null);
          }
          return;
        }
        settle({ phase: 'error' });
      });
  }, [needsEmailVerification]);
  // For the push router, whose subscription is keyed on the account alone.
  const openFriendLinkRef = useRef(openFriendLink);
  openFriendLinkRef.current = openFriendLink;
  const closeFriendLink = useCallback(() => {
    friendLinkSeqRef.current += 1;
    friendLinkCodeRef.current = null;
    forgetFriendCode();
    setFriendLinkSheet(null);
  }, []);
  const retryFriendLink = useCallback(() => {
    const sheet = friendLinkSheetRef.current;
    if (sheet) openFriendLink(sheet.code, { again: true });
  }, [openFriendLink]);
  const sendFriendLink = useCallback(async () => {
    const sheet = friendLinkSheetRef.current;
    if (!sheet || sheet.busy || sheet.phase !== 'ready') return;
    const { code } = sheet;
    // Everything the answer changes is this code's.
    const ours = (prev) => Boolean(prev) && prev.code === code;
    setFriendLinkSheet(prev => (ours(prev) ? { ...prev, busy: true } : prev));
    try {
      // An answer forgets the kept code when it is this one (sendFriendCode).
      const result = await sendFriendCode(code);
      if (friendLinkCodeRef.current === code) friendLinkCodeRef.current = null;
      setFriendLinkSheet(prev => (ours(prev) ? null : prev));
      if (result.ok) {
        hapticSuccess();
        showToast(result.message);
      } else {
        showToast(result.message, 'error');
      }
    } catch (err) {
      setFriendLinkSheet(prev => (ours(prev) ? { ...prev, busy: false } : prev));
      // Kept, sheet and code both: the confirm sheet opens over this one, and
      // once the address is confirmed the same button works.
      if (needsEmailVerification(err, 'add friends')) return;
      if (err?.status === 404 || err?.status === 400) {
        if (pendingFriendCode() === code) forgetFriendCode();
        setFriendLinkSheet(prev => (ours(prev) ? { ...prev, phase: 'missing' } : prev));
        return;
      }
      if (!err?.sessionExpired) showToast(userMessage(err, "That friend request didn't send. Try again."), 'error');
    }
  }, [sendFriendCode, showToast, needsEmailVerification]);
  // A code kept for this account through a sign-in, or by the website's page.
  useEffect(() => {
    const code = pendingFriendCode();
    if (code) openFriendLink(code);
  }, [openFriendLink]);
  // And again the moment an unconfirmed address is confirmed, for a code
  // whose add was refused for it.
  const wasUnconfirmedRef = useRef(emailUnconfirmed);
  useEffect(() => {
    const was = wasUnconfirmedRef.current;
    wasUnconfirmedRef.current = emailUnconfirmed;
    if (!was || emailUnconfirmed || friendLinkSheetRef.current) return;
    const code = pendingFriendCode();
    if (code) openFriendLink(code);
  }, [emailUnconfirmed, openFriendLink]);

  // Flock invites
  const [pendingFlockInvites, setPendingFlockInvites] = useState([]);
  // Invites this person has declined.
  const [declinedFlockInvites, setDeclinedFlockInvites] = useState([]);
  const [showFlockInviteModal, setShowFlockInviteModal] = useState(false);
  const [flockInviteSearch, setFlockInviteSearch] = useState('');
  const [flockInviteSelected, setFlockInviteSelected] = useState([]);
  // It stays null until a fetch actually lands, so a failed load can never be drawn as
  // "you have no friends".
  const [flockInviteAllFriends, setFlockInviteAllFriends] = useState(null);
  const [flockInviteFriendsLoading, setFlockInviteFriendsLoading] = useState(false);
  const [flockInviteFriendsError, setFlockInviteFriendsError] = useState('');
  // Everyone already on this flock's roster, at ANY status.
  const [flockInviteMemberIds, setFlockInviteMemberIds] = useState([]);
  // The guest link the user just copied. Kept so the sheet can confirm it in
  // place and show the URL, instead of copying in total silence.
  const [copiedInviteUrl, setCopiedInviteUrl] = useState('');
  const [flockInviteSending, setFlockInviteSending] = useState(false);

  const loadFlockInviteFriends = useCallback(() => {
    setFlockInviteFriendsLoading(true);
    setFlockInviteFriendsError('');
    getFriends()
      .then((d) => setFlockInviteAllFriends(Array.isArray(d.friends) ? d.friends : []))
      .catch((err) => setFlockInviteFriendsError(userMessage(err, "Couldn't load your friends.")))
      .finally(() => setFlockInviteFriendsLoading(false));
  }, []);

  // Opening the sheet is what loads it, once per open.
  useEffect(() => {
    if (!showFlockInviteModal) return undefined;
    loadFlockInviteFriends();
    refreshFriendsPulses();
    // Dropped rather than carried over.
    setFlockInviteMemberIds([]);
    if (!selectedFlockId) return undefined;
    let cancelled = false;
    getFlock(selectedFlockId)
      .then((data) => {
        if (!cancelled) setFlockInviteMemberIds((data.members || []).map(m => String(m.id)));
      })
      // A roster we could not read shows one extra name, which the server
      // dedupes. Worth nothing on screen.
      .catch(() => {});
    return () => { cancelled = true; };
  }, [showFlockInviteModal, selectedFlockId, loadFlockInviteFriends]); // eslint-disable-line react-hooks/exhaustive-deps

  // Typing filters the array already in hand. It used to refetch the entire
  // friends list on every keystroke, 300ms after the last one.
  const handleFlockInviteSearch = useCallback((val) => {
    setFlockInviteSearch(val);
  }, []);

  // Send flock invites
  const handleSendFlockInvites = useCallback(async () => {
    if (flockInviteSelected.length === 0 || !selectedFlockId) return;
    setFlockInviteSending(true);
    try {
      const userIds = flockInviteSelected.map(f => f.id);
      const res = await inviteToFlock(selectedFlockId, userIds);
      const asked = userIds.length;
      const sent = Array.isArray(res?.invited) ? res.invited.length : asked;
      let note;
      if (res?.closed) {
        // nor "already in this flock" would be the truth.
        note = sent >= asked
          ? `Invited ${sent} friend${sent === 1 ? '' : 's'}. The plan has since closed.`
          : `Invited ${sent} of ${asked}. The plan closed before the rest could be added.`;
      } else if (sent >= asked) {
        note = `Invited ${sent} friend${sent === 1 ? '' : 's'}.`;
      } else if (res?.full) {
        note = `Invited ${sent} of ${asked}. This flock holds as many people as it can.`;
      } else if (res?.throttled) {
        note = `Invited ${sent} of ${asked}. You have invited a lot of people recently, so the rest did not go out.`;
      } else {
        note = `Invited ${sent} of ${asked}. The rest are already in this flock or could not be added.`;
      }
      showToast(note, sent >= asked && !res?.closed ? 'success' : 'warning');
      setShowFlockInviteModal(false);
      setFlockInviteSelected([]);
      setFlockInviteSearch('');
    } catch (err) {
      if (needsEmailVerification(err, 'invite people')) return;
      showToast(userMessage(err, 'Failed to send invites'), 'error');
    } finally {
      setFlockInviteSending(false);
    }
  }, [flockInviteSelected, selectedFlockId, showToast, needsEmailVerification]);

  // Accepting a flock invite is declared further down this component, beside
  // loadFlocks, because it has to call it. See the note there.

  // loadFlocks would land the same declined row anyway; doing it here means the "way
  // back" is on screen the instant the decline lands.
  const decliningInvitesRef = useRef(new Map());
  const handleDeclineFlockInvite = useCallback(async (flockId) => {
    if (decliningInvitesRef.current.has(flockId)) return;
    const at = pendingFlockInvites.findIndex(f => f.id === flockId);
    const invite = at === -1 ? null : pendingFlockInvites[at];
    const wasDeclined = declinedFlockInvites.some(f => f.id === flockId);
    const moveToDeclined = () => {
      setPendingFlockInvites(prev => prev.filter(f => f.id !== flockId));
      if (invite) {
        setDeclinedFlockInvites(prev => prev.some(f => f.id === flockId)
          ? prev
          : [...prev, { ...invite, memberStatus: 'declined' }]);
      }
    };
    moveToDeclined();
    const request = declineFlockInvite(flockId);
    decliningInvitesRef.current.set(flockId, request);
    try {
      await request;
      // Again, for a list read that was out during the wait and put the
      // invite back where it was.
      moveToDeclined();
      showToast('Invite declined');
    } catch (err) {
      if (!wasDeclined) setDeclinedFlockInvites(prev => prev.filter(f => f.id !== flockId));
      if (err?.status === 404 || err?.status === 409) {
        setPendingFlockInvites(prev => prev.filter(f => f.id !== flockId));
        showToast(userMessage(err, 'That plan is no longer open.'));
        return;
      }
      if (invite) {
        setPendingFlockInvites(prev => {
          if (prev.some(f => f.id === flockId)) return prev;
          const next = prev.slice();
          next.splice(Math.min(at, next.length), 0, invite);
          return next;
        });
      }
      if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't decline that invite. Try again."), 'error');
    } finally {
      decliningInvitesRef.current.delete(flockId);
    }
  }, [pendingFlockInvites, declinedFlockInvites, showToast]);

  // Loading
  const [isLoading, setIsLoading] = useState(false);
  // null until the stats read lands: a dropped read printed a confident 0
  // next to a Friends count that had already learned to print a dash.
  const [streak, setStreak] = useState(null);
  // null until read: a dropped stats read printed "0 friends" to someone
  // with forty.
  const [friendCount, setFriendCount] = useState(null);
  // Whether that first stats read has answered, either way.
  const [userStatsLoaded, setUserStatsLoaded] = useState(false);

  // Add friends opens on Search, and on a new app a name search finds almost
  // nobody a new account knows. Where an address book can be read, Contacts
  // is the tab that can: one tap checks every number on the phone, and the
  // invite card sits under it for the people it does not find. So the first
  // time the Nest opens the screen this session for an account whose friend
  // count came back zero, it opens on Contacts. Once only: after that the
  // tab is wherever the person left it, as it has always been. Opening the
  // tab asks for nothing (the system prompt fires only from Check my
  // contacts), a refusal already given this session keeps Search, and null
  // is not zero: while the stats read is out the screen opens where it
  // always did.
  const addFriendsOpenedFromNest = useRef(false);
  const openAddFriendsFromNest = () => {
    if (!addFriendsOpenedFromNest.current && friendCount === 0 && contactsSupported && !contactsDenied) {
      setAddFriendsTab('contacts');
    }
    addFriendsOpenedFromNest.current = true;
    setCurrentScreen('addFriends');
  };

  // Somebody waiting on an answer comes first: with a request in, it opens on Requests,
  // ahead of the Nest's one-time Contacts and of the tab used last.
  const addFriendsOnScreenRef = useRef(false);
  React.useLayoutEffect(() => {
    const onScreen = currentScreen === 'addFriends';
    const entering = onScreen && !addFriendsOnScreenRef.current;
    addFriendsOnScreenRef.current = onScreen;
    if (!entering) return;
    if (requestsTabBadge > 0) setAddFriendsTab('requests');
    else if (addFriendsTab === 'suggestions' || (addFriendsTab === 'contacts' && !contactsSupported)) setAddFriendsTab('username');
  }, [currentScreen, requestsTabBadge, addFriendsTab, contactsSupported]);

  // THE CONTACTS PERMISSION, READ AND NEVER ASKED. checkPermissions reads iOS's
  // answer without raising anything (services/contacts.js), so this is safe on
  // a screen nobody tapped: when Add Friends opens, when its Contacts tab does,
  // and on each return to the app while it is open. Somebody who refused and
  // then turned Contacts on in Settings used to come back to "turned off" and
  // nothing to tap until they force-quit the app; a refusal read here is the
  // same refusal the tab already draws.
  useEffect(() => {
    if (currentScreen !== 'addFriends' || !contactsSupported) return undefined;
    let live = true;
    const read = () => {
      contactsPermissionState()
        .then((state) => {
          if (!live) return;
          setContactsPermissionRead(state);
          if (state === 'denied') setContactsDenied(true);
          else if (state === 'granted' || state === 'limited' || state === 'prompt') setContactsDenied(false);
        })
        .catch(() => { /* left as it was */ });
    };
    read();
    const onVisible = () => { if (document.visibilityState === 'visible') read(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { live = false; document.removeEventListener('visibilitychange', onVisible); };
  }, [currentScreen, addFriendsTab, contactsSupported]);

  useEffect(() => {
    if (currentScreen !== 'addFriends' || addFriendsTab !== 'qr' || onMeteredConnection()) return;
    import('./components/QrScanner').then((m) => m.warmQrDecoder && m.warmQrDecoder()).catch(() => {});
  }, [currentScreen, addFriendsTab]);

  // Availability Pulse — 3-tap status: down / maybe / not (or null = unset)
  const [myPulse, setMyPulse] = useState(null);
  const [friendsPulses, setFriendsPulses] = useState([]); // [{id, name, profile_image_url, status, note, set_at, expires_at}]
  const [pulseSaving, setPulseSaving] = useState(false);

  // Candidates are every friend who is not already on the roster.
  const flockInviteCandidates = useMemo(() => {
    const onRoster = new Set(flockInviteMemberIds);
    return (flockInviteAllFriends || []).filter(f => !onRoster.has(String(f.id)));
  }, [flockInviteAllFriends, flockInviteMemberIds]);

  const flockInvitePulses = useMemo(() => {
    const onRoster = new Set(flockInviteMemberIds);
    const picked = new Set(flockInviteSelected.map(f => String(f.id)));
    // expires_at is stored on every pulse and was read nowhere, so at 4:05 AM
    // the sheet still said a friend was down to hang tonight. A pulse past
    // its end is not shown; one with no end date (older rows) still is.
    const nowMs = Date.now();
    return friendsPulses.filter(p => p.status !== 'not'
      && !onRoster.has(String(p.id))
      && !picked.has(String(p.id))
      && (!p.expires_at || new Date(p.expires_at).getTime() > nowMs));
  }, [friendsPulses, flockInviteMemberIds, flockInviteSelected]);

  // Everyone else, so nobody is listed twice under two headings.
  const flockInviteRest = useMemo(() => {
    const picked = new Set(flockInviteSelected.map(f => String(f.id)));
    const shownAbove = new Set(flockInvitePulses.map(p => String(p.id)));
    return flockInviteCandidates.filter(f => !picked.has(String(f.id)) && !shownAbove.has(String(f.id)));
  }, [flockInviteCandidates, flockInvitePulses, flockInviteSelected]);

  const flockInviteResults = useMemo(() => {
    const q = flockInviteSearch.trim().toLowerCase();
    if (!q) return [];
    const picked = new Set(flockInviteSelected.map(f => String(f.id)));
    return flockInviteCandidates.filter(f => !picked.has(String(f.id))
      && (f.name || '').toLowerCase().includes(q));
  }, [flockInviteCandidates, flockInviteSearch, flockInviteSelected]);

  // One row, used by all three lists.
  const renderFlockInviteRow = useCallback((friend, i, arr) => {
    const pulse = friendsPulses.find(p => String(p.id) === String(friend.id));
    const live = pulse && pulse.status !== 'not' ? pulse.status : null;
    const dot = live === 'down' ? '#10b981' : live === 'maybe' ? '#f59e0b' : null;
    return (
      <button className="hit44" key={friend.id} onClick={() => setFlockInviteSelected(prev => prev.some(s => String(s.id) === String(friend.id)) ? prev : [...prev, friend])} style={{ width: '100%', padding: '10px 12px', display: 'flex', alignItems: 'center', gap: '10px', border: 'none', borderBottom: i < arr.length - 1 ? `1px solid ${colors.creamDark}` : 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'left' }}>
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyMidBg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-label)', fontWeight: '600', color: 'white', overflow: 'hidden' }}>
            {friend.profile_image_url ? <img src={friend.profile_image_url} alt="" style={{ width: '36px', height: '36px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : friend.name?.[0]?.toUpperCase()}
          </div>
          {dot && <div style={{ position: 'absolute', bottom: -1, right: -1, width: '12px', height: '12px', borderRadius: 'var(--r-pill)', backgroundColor: dot, border: '2px solid var(--bg-card-solid)' }} />}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, margin: 0 }}>{friend.name}</p>
          {live && (
            <p style={{ fontSize: 'var(--t-meta)', color: live === 'down' ? '#10b981' : '#f59e0b', margin: '2px 0 0', fontWeight: '500' }}>
              {live === 'down' ? 'Down to hang tonight' : 'Convince me'}
            </p>
          )}
        </div>
        <div style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', color: colors.steel, fontSize: 'var(--t-meta)', fontWeight: '500' }}>Add</div>
      </button>
    );
  }, [friendsPulses, colors]);

  // Hardware sensor: live occupancy + checkin state for the active venue
  const [sensorData, setSensorData] = useState(null);     // { sensor_data: {...}, recent_checkins: N }
  const [sensorHistory, setSensorHistory] = useState([]); // [{recorded_at, thermal_headcount, ...}]
  const [checkinSaving, setCheckinSaving] = useState(false);
  const [checkinJustSaved, setCheckinJustSaved] = useState(false);
  /* It is keyed by place now, and `lastCheckinAt` reads the stored value so the gate is
     real. */
  const [checkinDoneAt, setCheckinDoneAt] = useState({});
  const lastCheckinAt = useCallback((placeId) => {
    if (!placeId) return 0;
    // Guarded against a non-object as well: a stale writer that hands this
    // state anything but a map must not take the whole map screen down.
    if (checkinDoneAt && typeof checkinDoneAt === 'object' && checkinDoneAt[placeId]) return checkinDoneAt[placeId];
    try {
      const raw = localStorage.getItem('flock_checkin_' + placeId);
      const ts = raw ? Number(raw) : 0;
      return Number.isFinite(ts) ? ts : 0;
    } catch (err) {
      return 0;
    }
  }, [checkinDoneAt]);

  const refreshFriendsPulses = useCallback(async () => {
    try {
      const data = await (takeBootRead('friendsAvailability') || getFriendsAvailability());
      setFriendsPulses(data.friends || []);
    } catch { /* ignore */ }
  }, []);

  // The viewer's own pulse, as the server has it now.
  const myPulseSeqRef = useRef(0);
  const refreshMyPulse = useCallback(async () => {
    const seq = ++myPulseSeqRef.current;
    try {
      const d = await (takeBootRead('myAvailability') || getMyAvailability());
      if (seq === myPulseSeqRef.current) setMyPulse(d.pulse || null);
    } catch { /* keep what is shown; the expiry check below still applies */ }
  }, []);

  const handleCheckIn = useCallback(async (placeId) => {
    if (!placeId || checkinSaving) return;
    setCheckinSaving(true);
    try {
      const res = await checkInManual(placeId);
      hapticSuccess();
      const ts = Date.now();
      try {
        localStorage.setItem('flock_checkin_' + placeId, String(ts));
      } catch (err) {
        /* Full, private, or site data blocked. */
      }
      setCheckinDoneAt((prev) => ({ ...prev, [placeId]: ts }));
      /* SAY SO OUT LOUD. Success was a haptic and a label that flipped for two
         seconds on the button you had just covered with your thumb, and the
         haptic is silent on the web and on a phone with system haptics off. A
         write that reached the server and told nobody is indistinguishable
         from a dead button, which is how this was reported. */
      showToast('Checked in', 'success');
      setCheckinJustSaved(true);
      setTimeout(() => setCheckinJustSaved(false), 2000);
      // Bump local recent_checkins so the card updates immediately even if
      // our own socket emit comes back slow.
      setSensorData(prev => prev ? { ...prev, recent_checkins: (prev.recent_checkins || 0) + 1 } : prev);
      return res;
    } catch (err) {
      showToast(userMessage(err, 'Check-in failed'), 'error');
    } finally {
      setCheckinSaving(false);
    }
  }, [checkinSaving, showToast]);

  const pulseBusyRef = useRef(false);
  const handleSetPulse = useCallback(async (status) => {
    if (pulseBusyRef.current) return;
    pulseBusyRef.current = true;
    hapticTap();
    setPulseSaving(true);
    const shown = myPulse;
    try {
      // Expire at 4am local tomorrow (i.e. "tonight")
      const now = new Date();
      const tomorrow4am = new Date(now);
      tomorrow4am.setDate(now.getDate() + (now.getHours() < 4 ? 0 : 1));
      tomorrow4am.setHours(4, 0, 0, 0);
      const expiresAt = tomorrow4am.toISOString();

      myPulseSeqRef.current += 1;
      // Tapping the same status clears it, but only while that status is still on.
      if (pulseTapAction(myPulse, status) === 'clear') {
        setMyPulse(null);
        await clearAvailability();
        // Again once it is cleared: a pulse read that started during the wait
        // (a reconnect, the app coming back) can have drawn the old one back.
        setMyPulse(null);
      } else {
        setMyPulse({ status, note: null, set_at: now.toISOString(), expires_at: expiresAt });
        const data = await setAvailability({ status, expiresAt });
        setMyPulse(data.pulse);
      }
    } catch (err) {
      setMyPulse(shown);
      // A dead session has already said so through api.js.
      if (!err?.sessionExpired) showToast(userMessage(err, "Your answer for tonight didn't save. Try again."), 'error');
    } finally {
      pulseBusyRef.current = false;
      setPulseSaving(false);
    }
  }, [myPulse, showToast]);

  // The pulse goes out when it ends, rather than staying lit until something else happens
  // to re-render the Nest.
  useEffect(() => {
    const end = pulseEndsAt(myPulse);
    if (end == null) return undefined;
    const drop = () => setMyPulse(prev => (prev === myPulse && !livePulse(prev) ? null : prev));
    const wait = end - Date.now();
    if (wait <= 0) { drop(); return undefined; }
    const t = setTimeout(drop, Math.min(wait + 1000, 2147483647));
    return () => clearTimeout(t);
  }, [myPulse]);

  // The hairline under the top of the Nest: the edge content scrolls under.
  const headerRef = useRef(null);
  // And the hairline along the top of the strip above the tabs, drawn while
  // page is scrolled beneath it.
  const nestDockLineRef = useRef(null);
  // The Nest's Birdie section, as an element, for the strip's Ask Birdie pill
  // to watch (components/nest/NestDock.js): a callback ref, so a section the
  // page replaces is watched again at once.
  const [nestBirdieBand, setNestBirdieBand] = useState(null);
  const scrollEls = useRef({});
  const feedScroll = useMemo(() => {
    const make = (tabId) => ({
      // Restore on attach. Assigning scrollTop on a fresh element is a layout
      // write, not an animation, so there is no visible jump.
      ref: (el) => {
        scrollEls.current[tabId] = el;
        if (el && TAB_SCROLL.has(tabId)) el.scrollTop = TAB_SCROLL.get(tabId);
      },
      onScroll: (e) => { TAB_SCROLL.set(tabId, e.currentTarget.scrollTop); },
    });
    // Built once: a fresh ref callback every render would detach and reattach
    // on each pass, and the restore would fight the user's own scrolling.
    return { home: make('home'), calendar: make('calendar'), chat: make('chat') };
  }, []);
  // The Nest's scroll: remember where it was left, and show the hairline at
  // the top only while something is under it. A DOM write, and only when the
  // scroll crosses 0, so a scroll never re-renders the app.
  const handleScroll = useCallback((e) => {
    feedScroll.home.onScroll(e);
    const line = headerRef.current;
    if (!line) return;
    const under = e.currentTarget.scrollTop > 0;
    if ((line.style.opacity === '1') !== under) line.style.opacity = under ? '1' : '0';
    const dock = nestDockLineRef.current;
    if (!dock) return;
    // Content under the strip, not blank space (components/nest/NestDock.js).
    const below = contentBelow(e.currentTarget);
    if ((dock.style.opacity === '1') !== below) dock.style.opacity = below ? '1' : '0';
  }, [feedScroll]);

  // The note named the three things a real fix needs, together: the migration, both
  // transports, and the quote render.
  const [flockReplyingTo, setFlockReplyingTo] = useState(null);

  const [aiMessages, setAiMessages] = useState([]);
  // One confirm at a time across every Birdie action card, so a double tap
  // cannot create two flocks or cast two votes.
  const [birdieActionBusy, setBirdieActionBusy] = useState(false);
  // The same flag, read synchronously.
  const birdieBusyRef = useRef(false);
  const [recapSharing, setRecapSharing] = useState(false);
  const [aiInputHasText, setAiInputHasText] = useState(false);
  const aiInputHasTextRef = useRef(false);
  const aiInputValueRef = useRef('');
  const [aiTyping, setAiTyping] = useState(false);
  // One turn in flight at a time.
  const aiSendingRef = useRef(false);
  const [aiRemaining, setAiRemaining] = useState(null); // free-tier daily chirps left, from the last reply
  const [aiResetsAt, setAiResetsAt] = useState(null); // ISO, when a spent day's box opens: from the 429, the reply that spent it, or the snapshot
  const outOfChirpsRef = useRef(false);
  const [aiChatMode, setAiChatMode] = useState('bubble'); // 'bubble' | 'panel' | 'fullscreen' | 'inline'
  const aiChatModeRef = useRef('bubble');
  aiChatModeRef.current = aiChatMode;
  const [aiShareVenue, setAiShareVenue] = useState(null); // venue to share to flock/DM
  // Whether this account has let Birdie send its data to Google's Gemini
  // (users.birdie_ai_consent_at, migration 100). Read off authUser, which the
  // sign-in responses and GET /api/auth/me both carry, so there is one copy of
  // the answer and it is the server's. Until it is set the panel shows the
  // question instead of the chips and the box, and sendAiMessage sends
  // nothing. That is the cosmetic half: every turn this bundle sends says it
  // asks (consentFlow in sendAiChat), so POST /api/ai/chat refuses on its own
  // (403 BIRDIE_CONSENT_REQUIRED) when the server has no yes on record, even
  // if the copy here is stale.
  const birdieConsented = !!authUser?.birdie_ai_consent_at;
  const birdieConsentedRef = useRef(birdieConsented);
  birdieConsentedRef.current = birdieConsented;
  // Where the answer is heading while it is being saved, or null.
  const [birdieConsentTo, setBirdieConsentTo] = useState(null);
  const birdieConsentBusy = birdieConsentTo !== null;
  const [birdieConsentError, setBirdieConsentError] = useState('');
  // Whether the Birdie panel is open, read when an answer fails (below).
  const birdiePanelOpenRef = useRef(false);
  birdiePanelOpenRef.current = aiChatMode !== 'bubble';
  // One answer in flight at a time: the busy flag is read from the render a
  // tap came from, and a double tap lands both before React redraws.
  const birdieConsentBusyRef = useRef(false);
  // Allow (true) or withdraw (false).
  const answerBirdieConsent = useCallback(async (allow) => {
    if (birdieConsentBusyRef.current) return false;
    birdieConsentBusyRef.current = true;
    setBirdieConsentTo(!!allow);
    setBirdieConsentError('');
    try {
      const data = allow ? await grantBirdieConsent() : await withdrawBirdieConsent();
      if (onUserPatch) onUserPatch({ birdie_ai_consent_at: data?.consentedAt || null });
      return true;
    } catch (err) {
      if (!err?.sessionExpired) {
        const said = userMessage(err, 'That did not save. Try again.');
        if (birdiePanelOpenRef.current) setBirdieConsentError(said);
        else showToast(said, 'error');
      }
      return false;
    } finally {
      birdieConsentBusyRef.current = false;
      setBirdieConsentTo(null);
    }
  }, [onUserPatch, showToast]);

  // Calendar
  const [calendarMonth, setCalendarMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [calendarEvents, setCalendarEvents] = useState([]);
  const [showAddEvent, setShowAddEvent] = useState(false);
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventVenue, setNewEventVenue] = useState('');
  const [newEventTime, setNewEventTime] = useState('');
  const [newEventCategory, setNewEventCategory] = useState('social');

  // Load persisted calendar events when Plans is opened (server is source of truth).
  const [calendarLoading, setCalendarLoading] = useState(true);
  // A failed read used to be swallowed, and the screen then showed "Nothing
  // on this day" with the birds: the person's plans looked deleted. Named so
  // the retry runs the same read the screen ran.
  const [calendarError, setCalendarError] = useState('');
  // Counts every add and remove as it starts and as it lands.
  const calendarWritesRef = useRef(0);
  const loadCalendar = useCallback(() => {
    if (!isLoggedIn()) { setCalendarLoading(false); return; }
    setCalendarLoading(true);
    setCalendarError('');
    const read = () => {
      const writes = calendarWritesRef.current;
      return getCalendarEvents().then((rows) => {
        if (calendarWritesRef.current !== writes) return read();
        // An event still being saved has no row on the server yet.
        setCalendarEvents(prev => [...(Array.isArray(rows) ? rows : []), ...prev.filter(e => typeof e.id !== 'number')]);
        return undefined;
      });
    };
    read()
      .catch((err) => setCalendarError(userMessage(err, 'Your plans are not loading right now.')))
      .finally(() => setCalendarLoading(false));
  }, []);
  // The comment above says "every Plans visit"; a departure is not a visit.
  const onCalendarTab = currentTab === 'calendar';
  // The app stays open for days on a phone, and Plans opened on whatever day
  // the app was started. If today was the day picked, it is still today.
  const calendarTodayRef = useRef(new Date());
  useEffect(() => {
    if (!onCalendarTab) return;
    const now = new Date();
    const opened = calendarTodayRef.current;
    if (opened.toDateString() !== now.toDateString()) {
      calendarTodayRef.current = now;
      if (selectedDate.toDateString() === opened.toDateString()) {
        setSelectedDate(now);
        setCalendarMonth(now);
      }
    }
    loadCalendar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCalendarTab]);



  // The line over the Nest's greeting is components/nest/NestDayLine.js. It
  // reads the clock in its own component, so the app never re-renders for it.

  // Flocks
  const [flocks, setFlocks] = useState([]);
  // Read, not discarded: every screen that lists flocks branches on this so it
  // does not render an empty state over data that is still in flight.
  const [flocksLoading, setFlocksLoading] = useState(true);
  // over somebody's twelve flocks, and the Messages tab printed "No conversations yet"
  // the same way.
  const [flocksError, setFlocksError] = useState('');
  // Latest signed-in user, for socket handlers that must not resubscribe when
  // the profile object changes identity.
  const meRef = useRef(authUser);
  meRef.current = authUser;

  // Latest flocks for effects that must READ them without re-firing when the
  // list changes identity (which it does on every message).
  const flocksRef = useRef(flocks);
  flocksRef.current = flocks;

  // Invites the server has said this account cannot accept (403 CANNOT_JOIN: somebody
  // already on the plan has a block with them, either way).
  const refusedInvitesRef = useRef(new Set());
  // The unread-plan read-ahead (prefetchUnreadThread, beside loadFlockMessages further
  // down).
  const prefetchUnreadRef = useRef(null);

  // Named so the retry on the Nest and Messages error cards runs the same read
  // the screen ran, rather than a second, slightly different one.
  const inviteVerifyAskedRef = useRef(false);
  const loadFlocks = useCallback(() => {
    setFlocksLoading(true);
    setFlocksError('');
    return redeemPendingInvite()
      .then((invite) => {
        const primed = takeBootRead('flocks');
        // A refused redeem changed nothing, so the primed list still holds.
        return (((!invite || invite.refused) && primed) || getFlocks()).then((data) => ({ data, invite }));
      })
      .then(({ data, invite }) => {
        const mapped = (data.flocks || []).map(f => ({
          id: f.id,
          name: f.name,
          host: f.creator_name || 'Unknown',
          creatorId: f.creator_id,
          hostId: f.creator_id,
          memberStatus: f.member_status,
          // Invite cards carry this instead of a status (status is private to
          // members); the gate below reads it.
          finished: f.finished === true,
          // Server truth for the row badge (the migration 056 cursor): the
          // socket handler increments it live and opening the chat zeroes it.
          unread: Number(f.unread_count) || 0,
          // Has this reader voted in this flock, answered by the list read
          // itself. The Nest's "needs your vote" card is addressed to YOU and
          // may only appear when the app knows the answer; before this the
          // only source was the per-flock tally, which is read when a chat is
          // opened, so the card could never fire on the screen it lives on.
          iVoted: typeof f.i_voted === 'boolean' ? f.i_voted : undefined,
          iBudgetOpen: typeof f.i_budget_open === 'boolean' ? f.i_budget_open : undefined,
          iOwe: typeof f.i_owe === 'boolean' ? f.i_owe : undefined,
          // null before that column, or for a plan never locked.
          confirmedAt: f.confirmed_at || null,
          members: [],
          memberPreviews: Array.isArray(f.member_previews) ? f.member_previews : [],
          // going_count includes guests who RSVPed through the share link;
          // member_count is accounts only and stays as the fallback.
          memberCount: f.going_count ?? f.member_count ?? 1,
          // What a bill actually divides by.
          billableCount: f.billable_count ?? f.member_count ?? null,
          time: formatEventTime(f.event_time),
          // Keep the raw timestamp: the display string alone can't be put on a
          // calendar, which is why "Add to calendar" used to save today.
          eventTime: f.event_time || null,
          status: f.status === 'planning' ? 'voting' : f.status,
          venue: f.venue_name || 'TBD',
          venueAddress: f.venue_address || null,
          venueId: f.venue_id || null,
          venueLat: f.venue_latitude || null,
          venueLng: f.venue_longitude || null,
          venuePhoto: resolveVenuePhoto(f.venue_photo_url),
          venueRating: f.venue_rating || null,
          // There is deliberately no venuePriceLevel here. This line used to
          // read `f.venue_price_level`, and `flocks` HAS NO SUCH COLUMN — the
          // route selects `f.*`, so the field is simply absent and the read
          // evaluated to null on every flock, every time. The only
          // price-level column anywhere near this is
          // research_analytics.venue_price_level_selected, which
          // routes/flocks.js inserts as a literal null.
          cashPool: null,
          budgetEnabled: f.budget_enabled || false,
          budgetContext: f.budget_context || null,
          budgetLocked: f.budget_locked || false,
          budgetCeiling: f.budget_ceiling ? parseFloat(f.budget_ceiling) : null,
          ghostModeEnabled: f.ghost_mode_enabled || false,
          votes: [],
          messages: [],
        }));
        const fresh = mapped.filter(f => f.memberStatus === 'accepted');
        setFlocks(prev => fresh.map((f) => {
          const old = Array.isArray(prev) ? prev.find(p => p.id === f.id) : null;
          if (!old) return f;
          // The list row is a subset, so `...f` is a subtraction.
          return {
            ...f,
            memberCount: old.hiddenAccepted ? Math.max(0, (f.memberCount || 0) - old.hiddenAccepted) : f.memberCount,
            members: old.members && old.members.length ? old.members : f.members,
            votes: old.votes && old.votes.length ? old.votes : f.votes,
            messages: old.messages && old.messages.length ? old.messages : f.messages,
            guests: old.guests !== undefined ? old.guests : f.guests,
            momentum: old.momentum !== undefined ? old.momentum : f.momentum,
            reconfirm: old.reconfirm !== undefined ? old.reconfirm : f.reconfirm,
            hiddenAccepted: old.hiddenAccepted !== undefined ? old.hiddenAccepted : f.hiddenAccepted,
            askedIds: old.askedIds !== undefined ? old.askedIds : f.askedIds,
            // The history read's two: the pinned bar and the receipt roster.
            pins: old.pins !== undefined ? old.pins : f.pins,
            readers: old.readers !== undefined ? old.readers : f.readers,
          };
        }));
        // An invite to a night that already happened is not an invitation, and accepting
        // one dropped the person into a finished plan.
        const refused = (f) => refusedInvitesRef.current.has(`${meRef.current?.id}:${f.id}`);
        setPendingFlockInvites(mapped.filter(f => f.memberStatus === 'invited' && !f.finished && f.status !== 'completed' && f.status !== 'cancelled' && !refused(f)));
        // A declined membership row still comes down on every load.
        setDeclinedFlockInvites(mapped.filter(f => f.memberStatus === 'declined' && !f.finished && f.status !== 'completed' && f.status !== 'cancelled' && !refused(f)));
        // Three outcomes, and the middle one used to be silent. A stranger
        // opens a texted invite, taps Join, signs up with an email and a
        // password, and the account is created unverified. Joining sits behind
        // requireVerified, so the join is refused, and they landed on an empty
        // home screen with nothing said. redeemPendingInvite reports that
        // refusal now; the object carries no flockId, so openJoinedFlock would
        // navigate nowhere. Say what happened and offer the resend. The stash
        // is deliberately KEPT for this one case, so the next boot after they
        // click the link finishes the join by itself.
        //
        // ONCE PER LAUNCH. The kept stash is tried on every list read, and a
        // list read follows every return to the app and every reconnect (on
        // the web the socket drops whenever the tab is hidden). Each one is
        // refused the same way, and the sheet came back up every time the
        // person switched to Mail to find the link, after they had said Not
        // now. The Nest's confirm line carries the reminder from there, and
        // the join still finishes by itself once the address is confirmed.
        if (invite && invite.needsEmailVerification) {
          if (!inviteVerifyAskedRef.current) {
            inviteVerifyAskedRef.current = true;
            setVerifyPrompt(invite.flockName ? `join ${invite.flockName}` : 'join this flock');
            setVerifyNote('');
          }
        } else if (invite && invite.refused) {
          // The link cannot be redeemed (turned off, plan over or full): the
          // server's own sentence, once (services/inviteHandoff.js).
          showToast(invite.message, 'error');
        } else if (invite) {
          openJoinedFlock(invite);
        }
        // One unread plan's thread, read ahead on idle, in the list's own
        // order (prefetchUnreadThread says which and why).
        prefetchUnreadRef.current?.(fresh.map((f) => f.id));
      })
      .catch((err) => {
        // The list on screen is NOT cleared. A failed refresh must not delete
        // plans the user can already see; the error card says the read missed
        // and offers the retry, which is the same rule Past flocks and the
        // venue dashboard lists follow.
        setFlocksError(userMessage(err, 'Your flocks are not loading right now.'));
      })
      .finally(() => setFlocksLoading(false));
  }, [showToast]);
  const inviteWasUnconfirmedRef = useRef(emailUnconfirmed);
  useEffect(() => {
    const was = inviteWasUnconfirmedRef.current;
    inviteWasUnconfirmedRef.current = emailUnconfirmed;
    if (!was || authUser?.email_verified !== true) return;
    if (pendingInvite()) loadFlocks();
  }, [emailUnconfirmed, authUser?.email_verified, loadFlocks]);

  // Mount only: loadFlocks holds no reactive value, so its identity never
  // changes and this cannot become a refetch loop.
  useEffect(() => { loadFlocks(); }, [loadFlocks]);

  // Accept a flock invite.
  const [acceptingInviteId, setAcceptingInviteId] = useState(null);
  const acceptingInviteRef = useRef(null);
  // Where the person is when the join lands, read then rather than closed over.
  const joinNavRef = useRef(null);
  joinNavRef.current = { screen: currentScreen, tab: currentTab };
  const openChatAfterJoin = useCallback((flockId, from) => {
    const now = joinNavRef.current;
    if (!now || now.screen !== from.screen || now.tab !== from.tab) return;
    setSelectedFlockId(flockId);
    setCurrentScreen('chatDetail');
  }, []);

  const handleAcceptFlockInvite = useCallback(async (flockId) => {
    if (acceptingInviteRef.current != null) return;
    acceptingInviteRef.current = flockId;
    setAcceptingInviteId(flockId);
    const from = joinNavRef.current ? { ...joinNavRef.current } : null;
    try {
      await acceptFlockInvite(flockId, storedGuestTokens({ name: meRef.current?.name }));
      // After the server says yes, not before: the RSVP is the one step here
      // with no optimistic card to take back, so the buzz means it is done.
      hapticSuccess();
      const invite = pendingFlockInvites.find(f => f.id === flockId);
      if (invite) {
        setPendingFlockInvites(prev => prev.filter(f => f.id !== flockId));
        setFlocks(prev => [...prev, { ...invite, memberStatus: 'accepted', status: invite.status || 'voting' }]);
      }
      showToast(`Joined ${invite?.name || 'flock'}!`);
      // Awaited now, because the chat opens on the row it lands.
      await loadFlocks();
      if (from) openChatAfterJoin(flockId, from);
    } catch (err) {
      if (needsEmailVerification(err, 'join a flock')) return;
      // The plan is gone or finished: the card leaves instead of staying
      // behind a red toast (lifecycle audit, 2026-09-05).
      if (err?.status === 404 || err?.status === 409) {
        setPendingFlockInvites(prev => prev.filter(f => f.id !== flockId));
        showToast(userMessage(err, 'That plan is no longer open.'));
        return;
      }
      // Somebody on the plan has a block with this account.
      if (err?.status === 403 && err?.code === 'CANNOT_JOIN') {
        refusedInvitesRef.current.add(`${meRef.current?.id}:${flockId}`);
        setPendingFlockInvites(prev => prev.filter(f => f.id !== flockId));
        showToast(userMessage(err, 'You cannot join this plan.'), 'error');
        return;
      }
      showToast(userMessage(err, 'Failed to accept invite'), 'error');
    } finally {
      acceptingInviteRef.current = null;
      setAcceptingInviteId(null);
    }
  }, [pendingFlockInvites, showToast, needsEmailVerification, loadFlocks, openChatAfterJoin]);

  // Change your mind after declining.
  const handleRejoinDeclinedFlock = useCallback(async (flockId) => {
    if (acceptingInviteRef.current != null) return;
    acceptingInviteRef.current = flockId;
    setAcceptingInviteId(flockId);
    const from = joinNavRef.current ? { ...joinNavRef.current } : null;
    try {
      const declining = decliningInvitesRef.current.get(flockId);
      if (declining) await declining.catch(() => {});
      // Same accept, so the same retirement of this person's link answer.
      await acceptFlockInvite(flockId, storedGuestTokens({ name: meRef.current?.name }));
      hapticSuccess();
      const invite = declinedFlockInvites.find(f => f.id === flockId);
      setDeclinedFlockInvites(prev => prev.filter(f => f.id !== flockId));
      // A decline that was refused meanwhile put the invite card back.
      setPendingFlockInvites(prev => prev.filter(f => f.id !== flockId));
      if (invite) {
        setFlocks(prev => prev.some(f => f.id === flockId)
          ? prev
          : [...prev, { ...invite, memberStatus: 'accepted' }]);
      }
      showToast(`Joined ${invite?.name || 'flock'}!`);
      await loadFlocks();
      if (from) openChatAfterJoin(flockId, from);
    } catch (err) {
      if (needsEmailVerification(err, 'join a flock')) return;
      if (err?.status === 404 || err?.status === 409) {
        setDeclinedFlockInvites(prev => prev.filter(f => f.id !== flockId));
        showToast(userMessage(err, 'That plan is no longer open.'));
        return;
      }
      // The same refusal as on an invite card, and the same answer: the
      // Re-join button would be refused on every tap, so the row leaves.
      if (err?.status === 403 && err?.code === 'CANNOT_JOIN') {
        refusedInvitesRef.current.add(`${meRef.current?.id}:${flockId}`);
        setDeclinedFlockInvites(prev => prev.filter(f => f.id !== flockId));
        showToast(userMessage(err, 'You cannot join this plan.'), 'error');
        return;
      }
      showToast(userMessage(err, 'Failed to join'), 'error');
    } finally {
      acceptingInviteRef.current = null;
      setAcceptingInviteId(null);
    }
  }, [declinedFlockInvites, showToast, needsEmailVerification, loadFlocks, openChatAfterJoin]);

  // ── Past flocks ────────────────────────────────────────────────────────
  // Completed and cancelled flocks, fetched when the Past screen opens.
  const [pastFlocks, setPastFlocks] = useState(null);
  const [pastFlocksLoading, setPastFlocksLoading] = useState(false);
  const [pastFlocksError, setPastFlocksError] = useState('');
  const [rerunningFlockId, setRerunningFlockId] = useState(null);

  const loadPastFlocks = useCallback(() => {
    setPastFlocksLoading(true);
    setPastFlocksError('');
    getFlockHistory()
      .then(d => setPastFlocks(Array.isArray(d.flocks) ? d.flocks : []))
      .catch(err => setPastFlocksError(userMessage(err, "Couldn't load your past flocks.")))
      .finally(() => setPastFlocksLoading(false));
  }, []);

  useEffect(() => {
    if (currentScreen === 'pastFlocks') loadPastFlocks();
  }, [currentScreen, loadPastFlocks]);


  // Web Share with a file where the platform has it (iOS 15+), the share sheet without
  // the file next, and a plain download last, so the button is never dead.
  const shareNightRecap = useCallback(async (flock) => {
    if (recapSharing || !flock) return;
    setRecapSharing(true);
    try {
      const W = 1080;
      const H = 1350;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no canvas');
      const CREAM = '#f7f3e8';
      const DIM = 'rgba(247, 243, 232, 0.72)';
      ctx.fillStyle = '#0d2847';
      ctx.fillRect(0, 0, W, H);
      const stack = "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      if ('letterSpacing' in ctx) ctx.letterSpacing = '12px';
      ctx.fillStyle = DIM;
      ctx.font = `800 44px ${stack}`;
      ctx.fillText('FLOCK', 90, 150);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      const wrapLines = (text, maxWidth) => {
        const words = String(text || '').split(' ');
        const lines = [];
        let line = '';
        for (const w of words) {
          const trial = line ? `${line} ${w}` : w;
          if (ctx.measureText(trial).width > maxWidth && line) { lines.push(line); line = w; }
          else line = trial;
        }
        if (line) lines.push(line);
        return lines.slice(0, 3);
      };
      ctx.fillStyle = CREAM;
      ctx.font = `800 100px ${stack}`;
      let y = 460;
      for (const line of wrapLines(flock.name || 'A night out', W - 180)) {
        ctx.fillText(line, 90, y);
        y += 112;
      }
      const dateLabel = flock.eventTime
        ? localeDate(new Date(flock.eventTime), [], { weekday: 'long', month: 'short', day: 'numeric' })
        : '';
      const metaBits = [];
      if (flock.venue && flock.venue !== 'TBD') metaBits.push(flock.venue);
      if (dateLabel) metaBits.push(dateLabel);
      ctx.fillStyle = DIM;
      ctx.font = `500 46px ${stack}`;
      if (metaBits.length) { ctx.fillText(metaBits.join(' \u00b7 '), 90, y + 26); y += 26; }
      const count = flock.memberCount || 0;
      ctx.fillStyle = CREAM;
      ctx.font = `700 56px ${stack}`;
      ctx.fillText(count > 1 ? `${count} of us were out` : 'A night on the books', 90, y + 140);
      ctx.strokeStyle = 'rgba(247, 243, 232, 0.28)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(90, H - 170);
      ctx.lineTo(W - 90, H - 170);
      ctx.stroke();
      ctx.fillStyle = DIM;
      ctx.font = `600 40px ${stack}`;
      ctx.fillText('flockcorp.com', 90, H - 92);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('no image');
      const file = new File([blob], 'flock-night.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
        await navigator.share({ files: [file], title: flock.name || 'Flock' });
      } else if (navigator.share) {
        await navigator.share({ title: flock.name || 'Flock', text: 'Last night ran through Flock.', url: 'https://www.flockcorp.com' });
      } else {
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = 'flock-night.png';
        a.click();
      }
    } catch (err) {
      // A person closing the share sheet is not an error and gets no toast.
      if (err?.name !== 'AbortError') showToast("That share didn't go through. Try again.", 'error');
    } finally {
      setRecapSharing(false);
    }
  }, [recapSharing, showToast]);

  // "Do it again": clone a past flock and land in its chat, exactly the way a freshly
  // created flock does.
  const handleRerunFlock = useCallback(async (pf) => {
    if (rerunningFlockId) return; // one at a time
    setRerunningFlockId(pf.id);
    const next = pf.event_time ? new Date(pf.event_time) : null;
    let eventTime;
    if (next && !Number.isNaN(next.getTime())) {
      const now = Date.now();
      while (next.getTime() <= now) next.setDate(next.getDate() + 7);
      eventTime = next.toISOString();
    } else {
      const fallback = new Date();
      fallback.setDate(fallback.getDate() + 1);
      fallback.setHours(19, 0, 0, 0);
      eventTime = fallback.toISOString();
    }
    try {
      const data = await rerunFlock(pf.id, { event_time: eventTime });
      if (data.closed) {
        // Opening it as tonight's plan would show it open; the next load of the list
        // shows it as what it is.
        showToast('That plan closed as soon as it was made. Check the time and try again.', 'warning');
        return;
      }
      const f = data.flock || data;
      const newFlock = {
        id: f.id,
        name: f.name || pf.name,
        host: authUser?.name || 'You',
        creatorId: f.creator_id,
        hostId: f.creator_id,
        memberStatus: 'accepted',
        members: [],
        memberPreviews: [],
        memberCount: f.going_count ?? f.member_count ?? 1,
        // What a bill actually divides by.
        billableCount: f.billable_count ?? f.member_count ?? null,
        time: formatEventTime(f.event_time || eventTime),
        eventTime: f.event_time || eventTime,
        status: f.status === 'planning' || !f.status ? 'voting' : f.status,
        venue: f.venue_name || 'TBD',
        venueAddress: f.venue_address || null,
        venueId: f.venue_id || null,
        venueLat: f.venue_latitude || null,
        venueLng: f.venue_longitude || null,
        venuePhoto: resolveVenuePhoto(f.venue_photo_url),
        venueRating: f.venue_rating || null,
        cashPool: null,
        budgetEnabled: f.budget_enabled || false,
        budgetContext: f.budget_context || null,
        budgetLocked: false,
        budgetCeiling: null,
        ghostModeEnabled: f.ghost_mode_enabled || false,
        votes: [],
        messages: [],
      };
      // Same success path as handleCreate: remember it is brand new, put it in
      // the list, open its chat.
      hapticSuccess();
      newlyCreatedFlockRef.current = f.id;
      setFlocks(prev => [...prev, newFlock]);
      setSelectedFlockId(f.id);
      setCurrentScreen('chatDetail');
      // The server says so with the plan rather than answering 500, which is what made a
      // second copy when the person tapped again.
      if (data.invitesFailed) {
        showToast('Your new plan is ready, but the invites did not go out. Invite people from the plan.', 'warning');
      }
    } catch (err) {
      if (!needsEmailVerification(err, 'start a flock')) showToast(userMessage(err, "That didn't get set up. Try again."), 'error');
    } finally {
      setRerunningFlockId(null);
    }
  }, [rerunningFlockId, authUser, needsEmailVerification, showToast]);

  // Load trusted contacts on mount (for SOS modal). A failure here is the one
  // that matters most in the file: these are the people an emergency alert
  // goes to, and a silent catch left the Safety screen saying the user had
  // none. See loadTrustedContacts for the retry.
  useEffect(() => {
    (takeBootRead('trustedContacts') || getTrustedContacts())
      .then((d) => { setTrustedContacts(d.contacts || []); setTrustedContactsLoaded(true); setTrustedContactsError(''); })
      .catch((err) => setTrustedContactsError(userMessage(err, "Your trusted contacts couldn't be loaded.")));
  }, []);

  // Load real user stats on mount (streak, friends)
  useEffect(() => {
    // The count takes its turn with every later read of it (refreshFriendCount): a slow
    // first read landing after an accept's read put the count a friend back.
    const countRead = ++friendCountSeqRef.current;
    (takeBootRead('userStats') || getUserStats()).then(d => {
      setStreak(typeof d.streak === 'number' ? d.streak : null);
      if (countRead === friendCountSeqRef.current) setFriendCount(typeof d.friendCount === 'number' ? d.friendCount : null);
      setReliabilityScore(readReliability(d.reliabilityScore));
    }).catch(() => {}).finally(() => setUserStatsLoaded(true));
    (takeBootRead('pendingRequests') || getPendingRequests()).then(rows => setPendingRequests(Array.isArray(rows) ? rows : (rows?.requests || []))).catch(() => {});
  }, []);

  // Availability pulse: load my current + friends' on mount, listen for updates
  useEffect(() => {
    refreshMyPulse();
    refreshFriendsPulses();

    // And again on the way back to the app.
    let lastReadAt = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastReadAt < 60000) return;
      lastReadAt = Date.now();
      refreshMyPulse();
      refreshFriendsPulses();
    };
    document.addEventListener('visibilitychange', onVisible);

    // Registry subscription, not sock.on(): this effect has an empty dependency
    // array, so a listener bound to whatever instance getSocket() returned at
    // mount stayed bound to it forever — and returned undefined (no listener at
    // all) when this ran before the socket existed, which is the common order on
    // a cold start. Friends' pulses then never updated live for the session.
    const unsubscribe = onAvailabilityUpdated((payload) => {
      if (!payload || !payload.userId) return;
      setFriendsPulses(prev => {
        const next = prev.filter(f => f.id !== payload.userId);
        if (payload.status) {
          next.push({
            id: payload.userId,
            name: payload.name,
            profile_image_url: payload.profile_image_url || null,
            status: payload.status,
            note: payload.note,
            set_at: payload.setAt,
            expires_at: payload.expiresAt,
          });
        }
        return next.sort((a, b) => {
          const order = { down: 1, maybe: 2, not: 3 };
          return (order[a.status] || 9) - (order[b.status] || 9);
        });
      });
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [refreshFriendsPulses, refreshMyPulse]);

  // Flock ordering & pinning (persisted in localStorage)
  const [pinnedFlockIds, setPinnedFlockIds] = useState(() => {
    // A stored shape that is not an array made .includes below throw on every boot.
    try { const v = JSON.parse(localStorage.getItem('flock_pinned') || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  });
  const [flockOrder, setFlockOrder] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem('flock_order') || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  });
  const [editingFlockList, setEditingFlockList] = useState(false);

  // And a list the account already holds is not sent to it.
  const accountListsRef = useRef({});
  const pinsSyncedRef = useRef(false);
  useEffect(() => {
    lsSet('flock_pinned', JSON.stringify(pinnedFlockIds));
    if (!pinsSyncedRef.current) { pinsSyncedRef.current = true; accountListsRef.current.pinnedFlockIds = JSON.stringify(pinnedFlockIds); return; }
    if (sameAsAccount(accountListsRef.current, 'pinnedFlockIds', pinnedFlockIds)) return;
    queueSync({ pinnedFlockIds });
  }, [pinnedFlockIds]);
  const orderSyncedRef = useRef(false);
  useEffect(() => {
    lsSet('flock_order', JSON.stringify(flockOrder));
    if (!orderSyncedRef.current) { orderSyncedRef.current = true; accountListsRef.current.flockOrder = JSON.stringify(flockOrder); return; }
    if (sameAsAccount(accountListsRef.current, 'flockOrder', flockOrder)) return;
    queueSync({ flockOrder });
  }, [flockOrder]);

  // Create Flock form
  const [flockName, setFlockName] = useState('');
  const [flockNameError, setFlockNameError] = useState('');
  // Editing the time of an EXISTING flock (Details panel). Before this there
  // was no path to a time at all once a flock had been created.
  const [showTimeEditor, setShowTimeEditor] = useState(false);
  const [timeEditDay, setTimeEditDay] = useState('Tonight');
  const [timeEditHour, setTimeEditHour] = useState('9 PM');
  const [savingEventTime, setSavingEventTime] = useState(false);
  // In flight while the host locks a plan in, so the button cannot be tapped
  // twice into two PUTs.
  const [confirmingPlan, setConfirmingPlan] = useState(false);
  const [flockDate, setFlockDate] = useState('Tonight');
  const [flockTime, setFlockTime] = useState('9 PM');
  const [flockFriends, setFlockFriends] = useState([]); // Array of { id, name, email, profile_image_url }
  const [inviteSearch, setInviteSearch] = useState('');
  const [inviteResults, setInviteResults] = useState([]);
  const [inviteSearching, setInviteSearching] = useState(false);
  const [inviteSearchError, setInviteSearchError] = useState('');
  const [suggestedUsers, setSuggestedUsers] = useState([]);
  const [flockCashPool, setFlockCashPool] = useState(false);
  const [flockBudgetContext, setFlockBudgetContext] = useState('dinner');
  const [flockGhostMode, setFlockGhostMode] = useState(true); // default on when budget is on

  // Money layer state
  const [budgetStatus, setBudgetStatus] = useState(null);
  const [budgetAmount, setBudgetAmount] = useState(null);
  const [budgetCustom, setBudgetCustom] = useState('');
  const [budgetSubmitting, setBudgetSubmitting] = useState(false);
  const [billSplit, setBillSplit] = useState(null);
  const [showCreateBill, setShowCreateBill] = useState(false);
  const [billTotal, setBillTotal] = useState('');
  const [billTip, setBillTip] = useState(18);
  const [billPaidBy, setBillPaidBy] = useState(null);
  const [venmoUsername, setVenmoUsername] = useState('');
  const [cashappCashtag, setCashappCashtag] = useState('');
  const [zelleIdentifier, setZelleIdentifier] = useState('');
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [paymentOptions, setPaymentOptions] = useState(null);
  const [showPaymentPicker, setPaymentPickerOpen] = useState(false);
  /* Opening the picker warms its own chunk, and this wrapper exists only so that it can. */
  const setShowPaymentPicker = useCallback((open) => {
    if (open) loadPaymentSheets();
    setPaymentPickerOpen(open);
  }, []);
  // The wallet app did not come to the foreground, or there was never one to
  // open (Zelle). Shape: { method, routes, reason, payTo, amount }.
  const [paymentFallback, setPaymentFallback] = useState(null);
  // The live handoff race, so it can be disarmed when the screen goes away.
  const paymentHandoffRef = useRef(null);

  const startPaymentHandoff = useCallback((method, ctx) => {
    if (paymentHandoffRef.current) {
      paymentHandoffRef.current();
      paymentHandoffRef.current = null;
    }
    const routes = paymentRoutes(method);
    if (!routes.actionable) return;

    const raise = (reason) => setPaymentFallback({
      method,
      routes,
      reason,
      payTo: ctx?.payTo || null,
      amount: typeof ctx?.amount === 'number' ? ctx.amount : null,
    });

    paymentHandoffRef.current = attemptPaymentHandoff(method, {
      onInstructions: () => raise('instructions'),
      onNoHandoff: () => raise('no-handoff'),
    });

    // Zelle takes the sheet instead, which carries the same line.
    if (routes.appUrl || routes.webUrl) showToast('After paying, tap "Mark as paid"');
  }, [showToast]);

  // A pending race must not outlive the component: its callback sets state.
  useEffect(() => () => {
    if (paymentHandoffRef.current) {
      paymentHandoffRef.current();
      paymentHandoffRef.current = null;
    }
  }, []);

  // Explore
  // searchText removed — filtering handled by venue search
  const [category, setCategory] = useState('All');
  const [categoryExpanded, setCategoryExpanded] = useState(false);
  const [activeVenue, setActiveVenue] = useState(null);
  const [venueDetailModal, setVenueDetailModal] = useState(null); // full venue details for modal

  /* openVenueDetail guards its writes with a sequence number so two taps in a row cannot
     overwrite each other, but only an OPEN ever advanced that number. */
  const closeVenueDetailSheet = useCallback((next) => {
    if (!next) venueDetailSeqRef.current += 1;
    setVenueDetailModal(next || null);
  }, []);
  // Null until a read lands, so "No reviews yet. Be the first!" is only ever
  // said about a venue the server actually answered for. It used to be said
  // about every venue opened on a bad connection, which is an invitation to
  // write a review built on a fetch that failed.
  const [venueDetailReviews, setVenueDetailReviews] = useState(null);
  // The server's total. The header used to print the page length, so a
  // venue with three hundred reviews read "(50)".
  const [venueDetailReviewTotal, setVenueDetailReviewTotal] = useState(null);
  const [venueDetailReviewsError, setVenueDetailReviewsError] = useState('');
  const [showReviewForm, setShowReviewForm] = useState(false);
  const [reviewRating, setReviewRating] = useState(0);
  const [reviewText, setReviewText] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [venueDetailPromos, setVenueDetailPromos] = useState([]);
  // The open venue's upcoming events (GET /public-events), for the card's
  // "Happening here" list.
  const [venueDetailEvents, setVenueDetailEvents] = useState([]);
  // Group admission party size (auto-pulls from active flock, user can adjust)
  const [partySize, setPartySize] = useState(null); // null = not set, shows prompt
  const tableParty = tablePartyForFlockId(flocks, pickingVenueForFlockId);
  // Reliability + Attendance
  const [showAttendanceModal, setShowAttendanceModal] = useState(false);
  const [attendanceFlockId, setAttendanceFlockId] = useState(null);
  const [attendanceMembers, setAttendanceMembers] = useState([]);
  const [attendanceChecks, setAttendanceChecks] = useState({});
  const [attendanceSubmitting, setAttendanceSubmitting] = useState(false);
  const [reliabilityScore, setReliabilityScore] = useState(null);
  // Research analytics Live by default.
  const [researchDemoMode, setResearchDemoMode] = useState(false);
  const [researchLiveData, setResearchLiveData] = useState(null);
  const [researchLoading, setResearchLoading] = useState(false);
  const [researchError, setResearchError] = useState(false);

  // Money is the one place where a stale number is worse than no number.
  const [costsData, setCostsData] = useState(null);
  const [costsLoading, setCostsLoading] = useState(false);
  const [costsError, setCostsError] = useState(false);
  const [, setVenueDetailLoading] = useState(false);
  const [venueDetailPhotoIdx, setVenueDetailPhotoIdx] = useState(0);

  // Fetch crowd data when activeVenue changes (map pin tapped)
  useEffect(() => {
    if (!activeVenue || !activeVenue.place_id) { setCrowdData(null); return; }
    // A12: back-navigation restores a snapshot instead of refetching.
    let restoredStale = false;
    if (skipCrowdFetchRef.current) {
      const stamp = skipCrowdFetchRef.current;
      skipCrowdFetchRef.current = false;
      const t = typeof stamp === 'string' ? Date.parse(stamp) : NaN;
      if (Number.isFinite(t) && (Date.now() - t) < CROWD_FRESH_MS) return;
      restoredStale = true;
    }
    let cancelled = false;
    const pid = activeVenue.place_id;
    const inHand = freshCrowdReadFor(pid, [crowdDataRef.current, venueDetailCrowdRef.current && venueDetailCrowdRef.current.read], CROWD_FRESH_MS);
    if (inHand) {
      setCrowdLoading(false);
      setCrowdFetchFailed(false);
      if (inHand !== crowdDataRef.current) {
        // The sheet's read, and the card's extras that come with a read.
        setCrowdData({ ...inHand, forPlaceId: pid });
        setCrowdAlternatives([]);
        if (!inHand.forecastAccess?.locked && !(typeof inHand.score === 'number' && inHand.score <= 39)) getCrowdAlternatives(pid).then(res => { if (!cancelled) setCrowdAlternatives(res.alternatives || []); }).catch(() => {});
      }
      return () => { cancelled = true; };
    }
    setCrowdLoading(true);
    // Cleared per venue, the way the sheet's own read starts clean on every open.
    setCrowdFetchFailed(false);
    if (!restoredStale) {
      setCrowdData(null);
      setCrowdAlternatives([]);
    }
    getCrowdPrediction(pid)
      .then(data => {
        if (cancelled) return;
        setCrowdData(data ? { ...data, forPlaceId: pid } : null);
        // data.weather is this venue's and stays with the crowd read: the
        // Plans card has its own, where the person is (the weather effect).
        if (data && typeof data.score === 'number') {
          // Sync fresh score into the venue list so the map heatmap matches the dial
          setAllVenues(prev => withVenueCrowd(prev, pid, data.score, data.label));
          setCrowdPredictions(prev => ({ ...prev, [pid]: { ...(prev[pid] || {}), placeId: pid, score: data.score, label: data.label, confidenceBasis: data.confidenceBasis || null, ownerReport: data.ownerReport || null, fetchedAt: Date.now() } }));
        } else if (data && data.forecastAccess?.locked === true) {
          // Covered: the pin under the card loses its number too
          // (forecastLockedAtRef has why).
          const lockedAt = Date.now();
          forecastLockedAtRef.current = lockedAt;
          setCrowdPredictions(prev => ({ ...prev, [pid]: lockedCrowdPrediction(pid, lockedAt) }));
        }
        if (data && !data.forecastAccess?.locked && !(typeof data.score === 'number' && data.score <= 39)) getCrowdAlternatives(pid).then(res => { if (!cancelled) setCrowdAlternatives(res.alternatives || []); }).catch(() => {});
      })
      .catch(() => {
        // Recorded, not swallowed. openVenueDetail sets this and the map-marker
        // path did not, so a crowd read that 429'd on the Places budget or 502'd
        // left `cd` null with no failure flag: the dial and all twelve bars
        // pulsed as skeletons forever under a chip reading ESTIMATED, with no
        // sentence and no retry. The same failure reached through a search row
        // correctly said "No crowd read for this spot right now."
        if (!cancelled) setCrowdFetchFailed(true);
      })
      .finally(() => { if (!cancelled) setCrowdLoading(false); });
    return () => { cancelled = true; };
  }, [activeVenue]);

  // Sensor: fetch + subscribe when active venue changes
  const sensorRereadRef = useRef(null);
  useEffect(() => {
    const pid = activeVenue?.place_id;
    if (!pid) {
      setSensorData(null);
      setSensorHistory([]);
      return;
    }


    let cancelled = false;
    // Read again on a reconnect and on a return to the app, as the owner's card is
    // (ownerSensorRereadRef says why); a read again that fails keeps what is on screen.
    let turn = 0;
    const read = (again) => {
      const mine = ++turn;
      Promise.all([
        getSensorCurrent(pid).catch(() => null),
        getSensorHistory(pid, 12).catch(() => null),
      ]).then(([current, history]) => {
        if (cancelled || mine !== turn) return;
        if (current || !again) setSensorData(current || null);
        if (history || !again) setSensorHistory(Array.isArray(history?.readings) ? history.readings : []);
      });
    };
    read(false);
    sensorRereadRef.current = read;

    joinVenueRoom(pid);
    // History is hourly-bucketed by the backend: a SUM of door counts and an average of
    // everything else per hour.
    const offUpdate = onVenueSensorUpdate((payload) => {
      if (!payload || payload.venue_place_id !== pid) return;
      setSensorData(prev => ({
        sensor_data: {
          venue_place_id: pid,
          ir_beam_count: payload.ir_beam_count,
          thermal_headcount: payload.thermal_headcount,
          occupancy: payload.occupancy ?? null,
          occupancy_low: payload.occupancy_low ?? null,
          occupancy_high: payload.occupancy_high ?? null,
          dwell_minutes: payload.dwell_minutes ?? null,
          noise_db: payload.noise_db,
          recorded_at: payload.recorded_at,
        },
        recent_checkins: prev?.recent_checkins || 0,
      }));
      setSensorHistory(prev => foldSensorReading(prev, payload, 48));
    });
    // One at once, then the server's count of people (the owner's twin says why).
    let countTimer = null;
    const offCheckin = onVenueCheckin((payload) => {
      if (!payload || payload.venue_place_id !== pid) return;
      setSensorData(prev => prev ? { ...prev, recent_checkins: (prev.recent_checkins || 0) + 1 } : prev);
      clearTimeout(countTimer);
      countTimer = setTimeout(() => {
        getSensorCurrent(pid).then((current) => {
          if (cancelled || !current) return;
          setSensorData(prev => (prev ? { ...prev, recent_checkins: current.recent_checkins || 0 } : current));
        }).catch(() => {});
      }, 2000);
    });

    return () => {
      cancelled = true;
      clearTimeout(countTimer);
      if (sensorRereadRef.current === read) sensorRereadRef.current = null;
      leaveVenueRoom(pid);
      offUpdate && offUpdate();
      offCheckin && offCheckin();
    };
  }, [activeVenue]);

  // Auto-refresh the sheet's crowd read every 5 minutes while the sheet is open.
  const venueDetailPlaceId = venueDetailModal?.place_id;
  useEffect(() => {
    if (!venueDetailPlaceId) return;
    const interval = setInterval(() => {
      getCrowdPrediction(venueDetailPlaceId)
        .then(data => setVenueDetailCrowd(prev => (prev && prev.placeId === venueDetailPlaceId
          ? { ...prev, read: data ? { ...data, forPlaceId: venueDetailPlaceId } : null, loading: false, failed: false }
          : prev)))
        .catch(() => {});
    }, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [venueDetailPlaceId]);

  // Load Flock reviews, promotions and events when venue detail modal opens,
  // and join the room a moderator takedown of one of them is addressed to.
  //
  // `venue_content:{placeId}` is joined and left with EXACTLY this effect on
  // purpose: its whole job is to retract the three lists below, so the room's
  // lifetime is the lifetime of the state it can retract. It is not the crowd
  // room (`venue:{placeId}`, joined off the map bottom sheet a few effects up)
  // — see the note in services/socket.js for why those two sets of people are
  // different in both directions. Both rooms on one venue at once is normal and
  // the server keeps them in separate Sets so they cannot evict each other.
  const venueDetailReviewsForRef = useRef(null);
  const loadVenueDetailReviews = useCallback((placeId) => {
    if (!placeId) return;
    venueDetailReviewsForRef.current = String(placeId);
    setVenueDetailReviewsError('');
    getPublicReviews(placeId)
      .then(d => {
        if (venueDetailReviewsForRef.current !== String(placeId)) return;
        setVenueDetailReviews(d.reviews || []);
        setVenueDetailReviewTotal(Number.isFinite(d.total) ? d.total : null);
      })
      .catch(err => {
        if (venueDetailReviewsForRef.current !== String(placeId)) return;
        setVenueDetailReviewsError(userMessage(err, "Reviews aren't loading right now."));
      });
  }, []);

  useEffect(() => {
    if (!venueDetailPlaceId) { setVenueDetailReviews(null); setVenueDetailReviewTotal(null); setVenueDetailReviewsError(''); setVenueDetailPromos([]); setVenueDetailEvents([]); setShowReviewForm(false); return undefined; }
    loadVenueDetailReviews(venueDetailPlaceId);
    // Promotions are LEFT silent on purpose. The section renders only when
    // there is at least one promotion, so a failed read hides a heading and
    // states nothing: there is no sentence here claiming the venue has no
    // deals, and inventing an error card for a section the user was never
    // shown would be noise about something they did not ask for.
    getPublicPromotions(venueDetailPlaceId).then(d => setVenueDetailPromos(d.promotions || [])).catch(() => {});
    // Events, the same way and for the same reason: the section renders only when there
    // is one.
    let eventsFor = true;
    setVenueDetailEvents([]);
    getPublicEvents(venueDetailPlaceId)
      .then(d => { if (eventsFor) setVenueDetailEvents(Array.isArray(d?.events) ? d.events : []); })
      .catch(() => {});
    joinVenueContentRoom(venueDetailPlaceId);
    return () => { eventsFor = false; leaveVenueContentRoom(venueDetailPlaceId); };
  }, [venueDetailPlaceId, loadVenueDetailReviews]);

  const [showConnectPanel, setShowConnectPanel] = useState(false);
  const [discoverNavOpen, setDiscoverNavOpen] = useState(false);
  const [chatNavOpen, setChatNavOpen] = useState(false);
  const [dmNavOpen, setDmNavOpen] = useState(false);
  const [connectSearch, setConnectSearch] = useState('');
  const [connectResults, setConnectResults] = useState([]);
  const [connectSearching, setConnectSearching] = useState(false);
  const [connectSearchError, setConnectSearchError] = useState('');
  const [friendStatuses, setFriendStatuses] = useState({}); // { [userId]: 'pending' | 'incoming' | 'accepted' | 'none' }, see applyRelationship
  // For the request handlers declared above this line, which read it when tapped and
  // cannot list it as a dependency without reading it before it exists.
  const friendStatusesRef = useRef(friendStatuses);
  friendStatusesRef.current = friendStatuses;

  // Chat — use refs for input values to avoid full re-renders on every keystroke
  const [chatInputHasText, setChatInputHasText] = useState(false);
  const chatInputRef = useRef('');
  // Optimistic flock messages awaiting their server echo: tempId -> {flockId, text, timer}
  const pendingEchoRef = useRef(new Map());
  const sendFailuresRef = useRef(new Map());
  const settleSendFailures = useCallback((list) => {
    for (const [tempId, owed] of sendFailuresRef.current) {
      const bubble = ((list.find(f => f.id === owed.flockId) || {}).messages || []).find(m => m.id === tempId);
      if (bubble && bubble.pending) continue;
      sendFailuresRef.current.delete(tempId);
      if (bubble && bubble.failed) owed.report();
    }
  }, []);
  React.useLayoutEffect(() => {
    if (sendFailuresRef.current.size > 0) settleSendFailures(flocks);
  }, [flocks, settleSendFailures]);
  const setChatInput = useCallback((val) => {
    chatInputRef.current = val;
    setChatInputHasText(!!val);
  }, []);
  const [showChatPool, setShowChatPool] = useState(false);
  const aiInputRef = useRef(null);
  const aiChatEndRef = useRef(null);
  // Always-fresh snapshot for Birdie context (sendAiMessage useCallback would otherwise capture stale values)
  const birdieContextRef = useRef({});
  const [chatSearch, setChatSearch] = useState('');
  const [showChatSearch, setShowChatSearch] = useState(false);
  const chatSearchRef = useRef(null);

  // Live location sharing
  const [sharingLocationForFlock, setSharingLocationForFlock] = useState(null); // { flockId, watchId }
  // What the reader's own share is SAYING, beyond where they are: null for a
  // plain share, or { intent, mode, seats } as lib/travel.js defines them
  // ("on my way, driving, 2 seats"). Rides on every ten-second packet below
  // and is cleared with the share. Held in a ref too, because the emit loop
  // reads it on a timer and must not restart when it changes.
  const [myTravel, setMyTravel] = useState(null);
  const [flockMemberLocations, setFlockMemberLocations] = useState({}); // userId -> { lat, lng, name, timestamp }
  const [locationBannerDismissed, setLocationBannerDismissed] = useState(() => {
    try { return JSON.parse(localStorage.getItem('flock_loc_dismissed') || '{}'); } catch { return {}; }
  });
  const chatListSearchRef = useRef(null);
  const searchResultsInputRef = useRef(null);

  // Keep chat search input focused after re-renders
  useEffect(() => {
    if (showChatSearch && chatSearchRef.current) {
      chatSearchRef.current.focus();
    }
  }, [showChatSearch, chatSearch]);

  const [showReactionPicker, setShowReactionPicker] = useState(null);
  const [showVenueShareModal, setShowVenueShareModal] = useState(false);
  const [showVotePanel, setShowVotePanel] = useState(false);
  const [popularVenues, setPopularVenues] = useState([]);

  // The vote panel is the one surface where the plan's hour outranks the map's now, so
  // opening it fetches the suggestions' scores at that hour.
  useEffect(() => {
    if (!showVotePanel) return;
    const flock = flocks.find(f => f.id === selectedFlockId);
    if (flock) requestEventCrowdScores(flock, popularVenues);
  }, [showVotePanel, selectedFlockId, popularVenues, flocks, requestEventCrowdScores]);

  const eventCrowd = eventCrowdScores[selectedFlockId] || null;
  const eventCrowdLabel = useMemo(() => {
    const f = flocks.find(x => x.id === selectedFlockId);
    if (!f?.eventTime) return null;
    const d = new Date(f.eventTime);
    if (Number.isNaN(d.getTime())) return null;
    return `at ${localeTime(d, [], { hour: 'numeric' })}`;
  }, [flocks, selectedFlockId]);

  const [pendingImage, setPendingImage] = useState(null);
  const [showImagePreview, setShowImagePreview] = useState(false);
  const [showCameraViewfinder, setShowCameraViewfinder] = useState(null); // 'flock' or 'dm'
  const cameraVideoRef = useRef(null);
  const cameraStreamRef = useRef(null);
  const chatGalleryInputRef = useRef(null);
  // Viewfinder capabilities and controls. cameraCaps is whatever THIS track
  // actually reports; every control below is drawn only if its key is there.
  const [cameraFacing, setCameraFacing] = useState('environment');
  const [cameraCaps, setCameraCaps] = useState({}); // { torch, focus, zoom:{min,max,step} }
  const [cameraTorch, setCameraTorch] = useState(false);
  const [cameraZoom, setCameraZoom] = useState(1);
  const [cameraShutter, setCameraShutter] = useState(false);
  const [cameraFocusPoint, setCameraFocusPoint] = useState(null);
  // The shot now stays full-screen with Retake and Use Photo under it.
  const [cameraReview, setCameraReview] = useState(null); // { dataUrl, source }
  const [cameraBusy, setCameraBusy] = useState(false);
  const cameraSessionRef = useRef(0);
  const threadEpochRef = useRef(0);
  const [showFlockMenu, setShowFlockMenu] = useState(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);

  // Direct Messages
  const [directMessages, setDirectMessages] = useState([]);
  // The list as last rendered, for the live DM listener, which is keyed on the account
  // and would otherwise read the list as it stood at sign-in.
  const directMessagesRef = useRef(directMessages);
  directMessagesRef.current = directMessages;
  const [dmsLoading, setDmsLoading] = useState(true);
  // Same rule as flocksError: the conversation read failing is not the inbox
  // being empty, and the Messages tab drew "No conversations yet" for both.
  const [dmsError, setDmsError] = useState('');
  const [selectedDmId, setSelectedDmId] = useState(null);
  const [showNewDmModal, setShowNewDmModal] = useState(false);

  // The flock id a notification tap asked us to show the invite for, held until the
  // invite and flock lists have loaded.
  const [pushInviteFlockId, setPushInviteFlockId] = useState(null);
  // The invite card the tap was about, so the list can say which one it means
  // instead of leaving the user to find it among the others.
  const [highlightedInviteId, setHighlightedInviteId] = useState(null);
  // An admin-only tap held until authUser has loaded and can be role-checked.
  const [pushAdminIntent, setPushAdminIntent] = useState(false);
  // A tapped table alert (type table_alert: the owner's push that a table has waited for
  // a server or needs clearing).
  const [pushTablesIntent, setPushTablesIntent] = useState(false);
  const pushTablesReachedRef = useRef(false);
  // Who accepted, from a tapped "accepted your friend request", held until the
  // friends list names them (see the effect below startNewDmWithUser).
  const [pushNewFriendId, setPushNewFriendId] = useState(null);
  // The plan a tapped "Votes are in" asked to open on its vote panel, held
  // for the open-thread clear further down (see its twin beside it).
  const pushVotesForRef = useRef(null);

  // A push-notification tap resolves (in services/pushNavigation) into a navigation
  // intent.
  useEffect(() => onPushNavigate((intent) => {
    if (!intent || !intent.screen) return;
    // The server names the recipient on every copy (routes/safety.js), and a copy for
    // another account, or one that names nobody, draws nothing.
    if (intent.screen === 'safety' && !safetyIntentIsFor(intent, authUser?.id)) return;
    if (intent.screen !== 'safety' && intent.screen !== 'admin' && intent.screen !== 'venueTables') launchChoseScreenRef.current = true;
    if (intent.screen === 'flock' && intent.flockId) {
      setSelectedFlockId(intent.flockId);
      setCurrentTab('chat');
      // 'plan' is the flock detail screen (time, venue, roster, crowd).
      if (intent.view === 'plan') {
        setCurrentScreen('detail');
      } else {
        setCurrentScreen('chatDetail');
        if (intent.view === 'bill' || intent.view === 'budget') setShowChatPool(true);
        if (intent.view === 'votes') setShowVotePanel(true);
        // Held for the open-thread clear, which closes the panel again when
        // this tap moves the app off another conversation.
        if (intent.view === 'votes') pushVotesForRef.current = intent.flockId;
      }
    } else if (intent.screen === 'flockInvite' && intent.flockId) {
      setCurrentTab('chat');
      setCurrentScreen('main');
      setPushInviteFlockId(intent.flockId);
    } else if (intent.screen === 'flocks') {
      setCurrentTab('chat');
      setCurrentScreen('main');
    } else if (intent.screen === 'dm' && intent.userId) {
      setSelectedDmId(intent.userId);
      setCurrentTab('chat');
      setCurrentScreen('dmDetail');
    } else if (intent.screen === 'friends') {
      setCurrentTab('profile');
      setCurrentScreen('main');
      setPushNewFriendId(intent.friendId || null);
    } else if (intent.screen === 'addFriends') {
      // "X wants to be friends", tapped: Add Friends on the request itself, reached from
      // You, which is where Back then goes.
      setCurrentTab('profile');
      setAddFriendsTab(intent.tab === 'requests' ? 'requests' : 'username');
      setCurrentScreen('addFriends');
    } else if (intent.screen === 'addFriend' && intent.code) {
      // A friend's /add/ link opened the app. Add Friends behind a sheet that
      // says whose code it is; nothing is sent until its button is pressed.
      setCurrentTab('profile');
      setCurrentScreen('addFriends');
      openFriendLinkRef.current(intent.code);
    } else if (intent.screen === 'home') {
      setCurrentTab('home');
      setCurrentScreen('main');
    } else if (intent.screen === 'invite' && intent.token) {
      // /i/<token>, delivered by the universal link.
      rememberInvite(intent.token, {
        guestToken: storedGuestTokens({ name: meRef.current?.name, linkToken: intent.token })[0] || null,
      });
      loadFlocks();
    } else if (intent.screen === 'checkin' && intent.placeId) {
      // A tag tap delivered by the universal link, with the app open or
      // cold-started. The screen records it the same way a web boot does.
      setNfcPlaceId(intent.placeId);
      setNfcSig(intent.sig || null);
      setCurrentScreen('nfcCheckin');
    } else if (intent.screen === 'admin') {
      // The role check is the same one renderScreen and the redirect effect
      // apply. A non-admin tap is not an error, it just has nowhere to go.
      setPushAdminIntent(true);
    } else if (intent.screen === 'venueTables') {
      // The owner's table alert. Finished by the effect beside the tables
      // reads, once the dashboard is open and the Tables tab is in its bar.
      setPushTablesIntent(true);
    } else if (intent.screen === 'safety' && intent.cancelled) {
      // Clears the alarm the earlier push opened, by the same user id the live event
      // clears it by, and says who is OK.
      noteSafetyStandDown(intent.userId, intent.at);
      const from = String(intent.userId);
      const shown = safetyAlertRef.current;
      if (!(shown && shown.userId === from && !standDownCovers(shown.at, intent.at))) {
        setSafetyAlert((prev) => (prev && prev.userId === from && standDownCovers(prev.at, intent.at) ? null : prev));
        showToast(`${String(intent.name || 'They').slice(0, 80)} says they are OK`);
      }
    } else if (intent.screen === 'safety' && safetyAlarmWasStoodDown(intent)) {
      // An alarm tapped from the tray after its sender had already called it
      // off, which this device heard live or from the all-clear. Drawing it
      // again sent people looking for somebody who had said they were OK, so
      // the tap says that instead.
      showToast(`${String(intent.name || 'They').slice(0, 80)} says they are OK`);
    } else if (intent.screen === 'safety') {
      // A tapped SOS. The alert modal is a top-level overlay that does not
      // depend on the current screen or on any loaded list, and the intent
      // already carries everyone it names and places, so it opens straight from
      // the tap with no server round trip. Without this branch a safety_alert
      // fell through to the home screen and drew nothing, which is the one
      // notification this router may not drop: the member who was offline when
      // the socket fired is exactly who taps it, and a socket emit is never
      // replayed to a socket that was not there. Same shape onSafetyAlert
      // builds from the live event, so the modal reads a tap identically.
      closeMapsChooser();
      setSafetyAlert({
        userId: intent.userId != null ? String(intent.userId) : null,
        name: String(intent.name || 'Someone on your plan').slice(0, 80),
        lat: Number.isFinite(intent.lat) ? intent.lat : null,
        lng: Number.isFinite(intent.lng) ? intent.lng : null,
        ...(Number.isFinite(intent.accuracy) ? { accuracy: intent.accuracy } : {}),
        // A position sent again without its radius: drawn as an area.
        ...(intent.approximate === true ? { approximate: true } : {}),
        ...(Number.isFinite(intent.contactsAlerted) ? { contactsAlerted: intent.contactsAlerted } : {}),
        at: intent.at || new Date().toISOString(),
      });
    }
  }), [showToast, loadFlocks, authUser?.id]);

  // Held until GET /api/flocks has answered, because a cold start from a notification tap
  // gets here first and both lists are still empty.
  useEffect(() => {
    if (!pushInviteFlockId || flocksLoading) return;
    // A failed read is not two empty lists. The tap stays held, and nothing
    // is said about it, until a read answers (the plans list offers the retry).
    if (flocksError) return;
    const invited = pendingFlockInvites.some(f => f.id === pushInviteFlockId);
    const joined = flocks.some(f => f.id === pushInviteFlockId);
    if (invited) {
      setHighlightedInviteId(pushInviteFlockId);
    } else if (joined) {
      setSelectedFlockId(pushInviteFlockId);
      setCurrentTab('chat');
      setCurrentScreen('chatDetail');
    } else {
      showToast('That invite is no longer open.');
    }
    setPushInviteFlockId(null);
  }, [pushInviteFlockId, flocksLoading, flocksError, pendingFlockInvites, flocks, showToast]);

  // The call-out fades on its own.
  useEffect(() => {
    if (!highlightedInviteId) return undefined;
    const t = setTimeout(() => setHighlightedInviteId(null), 6000);
    return () => clearTimeout(t);
  }, [highlightedInviteId]);

  // An admin tap, once the account behind it is known.
  useEffect(() => {
    if (!pushAdminIntent || !authUser) return;
    setPushAdminIntent(false);
    if (authUser.role === 'admin') window.location.assign('/admin/moderation');
  }, [pushAdminIntent, authUser]);
  // UGC moderation (Apple 1.2): null = closed, else { userId, userName, contentType, contentId }
  const [moderationTarget, setModerationTarget] = useState(null);
  // Person card (Apple 1.2 again).
  const [userProfileTarget, setUserProfileTarget] = useState(null);
  // The card's lazily fetched extras (today: the bio).
  const [userProfileCard, setUserProfileCard] = useState({ forId: null, status: 'idle', bio: null });
  const [profileBlockStep, setProfileBlockStep] = useState(false);
  const [profileBlocking, setProfileBlocking] = useState(false);
  const blockedIdsRef = useRef(new Set());
  const [blockedUsers, setBlockedUsers] = useState([]);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [blockedError, setBlockedError] = useState('');
  const [unblockingId, setUnblockingId] = useState(null);
  const [unblockTarget, setUnblockTarget] = useState(null);
  /* Getting a copy of your own data. */
  const [showExportData, setShowExportData] = useState(false);
  const [exportPassword, setExportPassword] = useState('');
  const [exportError, setExportError] = useState('');
  const [exportNeedsReauth, setExportNeedsReauth] = useState(false);
  const [exportingData, setExportingData] = useState(false);
  // The ref holds the data, the flag is what the sheet renders from; both go when the
  // sheet closes.
  const exportHeldRef = useRef(null);
  const [exportReady, setExportReady] = useState(false);

  // In-app account deletion (Apple 5.1.1(v))
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  // Deleting an account is irreversible and, for Apple accounts, also revokes the Sign in
  // with Apple grant.
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState('');
  // Set when the server answers reauthRequired: 'reauth' — an OAuth account
  // whose session is too old. There is no password to ask for in that case.
  const [deleteNeedsReauth, setDeleteNeedsReauth] = useState(false);
  // Same pattern as AuthError on the auth screens: the refusal renders with role="alert"
  // AND takes focus (tabIndex -1, programmatic only).
  const deleteAlertRef = useRef(null);
  useEffect(() => {
    if ((deleteError || deleteNeedsReauth) && deleteAlertRef.current) deleteAlertRef.current.focus();
  }, [deleteError, deleteNeedsReauth]);
  const [dmSearchText, setDmSearchText] = useState('');
  const [showDmMenu, setShowDmMenu] = useState(false);
  const [showDeleteDmConfirm, setShowDeleteDmConfirm] = useState(false);
  const dmReadTimersRef = useRef({});
  const [deletedDmUserIds, setDeletedDmUserIds] = useState(() => {
    try { return JSON.parse(localStorage.getItem('flock_deleted_dms') || '[]'); } catch { return []; }
  });
  // Flocks load with `messages: []`, so the only way a flock has any history at all is
  // that you opened its chat.
  const flockSeenRef = useRef(null);
  if (flockSeenRef.current === null) {
    try { flockSeenRef.current = JSON.parse(localStorage.getItem('flock_chat_seen') || '{}'); } catch { flockSeenRef.current = {}; }
  }
  // Conversations the server has refused to carry because the two accounts are not
  // connected, userId -> true.
  const [dmNotConnected, setDmNotConnected] = useState({});
  // Conversations the server will not show at all because of a block in either
  // direction, userId -> true. GET /api/dm/:userId answers a blocked pair with
  // `{ messages: [], blocked: true }` and the client used to read only the
  // empty array, so a thread with months of history in it turned into the
  // brand-new-chat empty state, under the words "Say hi to start the
  // conversation", with a live composer that could only ever be refused. The
  // flag is honoured now, and the wording is the server's own so it never
  // reveals which side did the blocking.
  const [dmBlocked, setDmBlocked] = useState({});
  const [dmRequestSending, setDmRequestSending] = useState(false);
  const dmTypingTimeoutRef = useRef(null);
  const dmTypingActiveRef = useRef(false);
  const [dmChatSearch, setDmChatSearch] = useState('');
  const [showDmChatSearch, setShowDmChatSearch] = useState(false);
  const dmChatSearchRef = useRef(null);
  const [dmReplyingTo, setDmReplyingTo] = useState(null);
  const [showDmReactionPicker, setShowDmReactionPicker] = useState(null);
  const [showDmVotePanel, setShowDmVotePanel] = useState(false);
  const [dmVenueVotes, setDmVenueVotes] = useState([]);
  // Set when the read for this conversation failed. Without it the panel says
  // "No votes yet" about a chat where the other person may well have voted,
  // which is a claim about somebody else's decision made out of a dropped
  // request.
  const [dmVenueVotesError, setDmVenueVotesError] = useState('');
  const [showDmVenueSearch, setShowDmVenueSearch] = useState(false);
  const [dmPendingImage, setDmPendingImage] = useState(null);
  const [showDmImagePreview, setShowDmImagePreview] = useState(false);
  const dmGalleryInputRef = useRef(null);
  const [dmSharingLocation, setDmSharingLocation] = useState(null); // userId we're sharing with
  const [dmMemberLocation, setDmMemberLocation] = useState(null); // { lat, lng, name, timestamp }
  const [dmPinnedVenue, setDmPinnedVenue] = useState(null); // { name, addr, place_id, rating, photo_url }
  const dmVenueSlotsForRef = useRef(null);
  const [pickingVenueForDm, setPickingVenueForDm] = useState(false);
  // Leaving Discover ends a venue pick, the way it ends the trip above
  // (venueDetailReturnTo). Only Cancel and the Select buttons ended one, so a
  // pick left by the tab bar or a push stayed armed: the next venue opened
  // anywhere offered "Add to Flock" for the plan it was started in, and a DM
  // pick pinned the place in whichever thread was open by then. Every place
  // that starts a pick moves to Discover in the same tap, so this never ends
  // one on its way in.
  useEffect(() => {
    if (currentTab === 'explore') return;
    setPickingVenueForCreate(false);
    setPickingVenueForFlockId(null);
    setPickingVenueForDm(false);
  }, [currentTab]);

  // Profile Through pushSetupStatus, every read: a browser that granted permission but
  // holds no registered token is not set up, and reads as not asked.
  const [notifStatus, setNotifStatus] = useState(() => pushSetupStatus(typeof Notification !== 'undefined' ? Notification.permission : 'default'));
  useEffect(() => {
    // Re-read on resume, not only at mount.
    let live = true;
    const read = () => {
      readNotificationPermission()
        .then((status) => { if (live) setNotifStatus(pushSetupStatus(status)); })
        .catch(() => {});
    };
    read();
    const onVisible = () => { if (document.visibilityState === 'visible') read(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', read);
    // A token registered or dropped with nobody tapping (the session watcher
    // on a sign-in, a sign-out) changes what the row may say.
    window.addEventListener('flock-push-token-changed', read);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', read);
      window.removeEventListener('flock-push-token-changed', read);
    };
  }, []);
  // "Not now" on the notifications row in a flock chat.
  const [notifAskDismissed, setNotifAskDismissed] = useState(() => {
    try { return localStorage.getItem('flock_notif_ask_dismissed') === 'true'; } catch { return false; }
  });
  const [profileScreen, setProfileScreen] = useState('main');
  /* What is at the top of the screen, for the status bar strip and the glyphs iOS draws
     in it. */
  const venueBootHolding = venueBootHold && userMode === 'venue' && currentScreen === 'main';
  const topIsNavy = screenTopIsNavy({
    currentScreen: venueBootHolding ? 'venueDashboard' : currentScreen, currentTab, profileScreen,
    takenOver: showModeSelection || showVenueOnboarding,
  });
  /* Two dark surfaces that cover the whole screen, strip included: the event detail hero
     and Birdie full screen. */
  const darkOverTop = !!eventDetail || aiChatMode === 'fullscreen';
  useEffect(() => {
    setStatusBarOverDark(isDark || topIsNavy || darkOverTop);
  }, [isDark, topIsNavy, darkOverTop]);
  // Signing out unmounts this shell and shows the sign-in screen, which is
  // dark whatever the theme, so the glyphs go back to the launch style.
  useEffect(() => () => setStatusBarOverDark(true), []);
  const [profileName, setProfileName] = useState(authUser?.name || '');
  // A handle comes back when people can pick one; until then the card shows the name
  // alone.
  const [profileBio, setProfileBio] = useState(authUser?.bio || '');
  const [profilePic, setProfilePic] = useState(() => {
    const url = authUser?.profile_image_url;
    if (!url) return null;
    if (url.startsWith('/uploads/')) return `${BASE_URL}${url}`;
    return url;
  });
  // The name and face on the account's own QR card (Add Friends), so a friend looking at
  // the screen can see whose code it is.
  const myName = profileName || authUser?.name || '';
  const myPhotoUrl = profilePic || null;
  const [showPicModal, setShowPicModal] = useState(false);
  // Stays an array, because every consumer counts it and the SOS sheet is
  // handed the count. What is null-until-loaded here is the KNOWLEDGE: an
  // empty list and a list nobody could read are the same zero, and on a safety
  // screen those two are not the same thing at all. trustedContactsLoaded
  // turns true only when a read actually lands, so "No trusted contacts yet"
  // can never be drawn by a failed one. Same rule as pastFlocks.
  const [trustedContacts, setTrustedContacts] = useState([]);
  const [trustedContactsLoaded, setTrustedContactsLoaded] = useState(false);
  const [trustedContactsError, setTrustedContactsError] = useState('');
  const [safetyOn, setSafetyOn] = useState(() => localStorage.getItem('flock_safety_on') !== 'false');
  const setSafetyEnabled = useCallback((on) => {
    setSafetyOn(on);
    lsSet('flock_safety_on', on ? 'true' : 'false');
    queueSync({ safetyOn: on ? 'true' : 'false' });
  }, []);
  // Crowd alerts, the pre-peak "about to get busy" push.
  const [crowdAlertsOn, setCrowdAlertsOn] = useState(() => localStorage.getItem('flock_crowd_alerts') !== 'false');
  const setCrowdAlertsEnabled = useCallback((on) => {
    setCrowdAlertsOn(on);
    lsSet('flock_crowd_alerts', on ? 'true' : 'false');
    queueSync({ crowdAlerts: on ? 'true' : 'false' });
  }, []);

  // Flock Pro — entitlements come from the backend (users.is_premium via the
  // RevenueCat webhook), fetched once at boot and re-fetched after a purchase.
  const [entitlements, setEntitlements] = useState(null); // { isPremium, paywallEnabled, birdie }
  const [paywallTrigger, setPaywallTrigger] = useState(null); // 'birdie' | 'forecast' | 'settings' | null
  // The venue a locked forecast opened the sheet on, so the trip back from Stripe can
  // reopen it.
  const [paywallPlace, setPaywallPlace] = useState(null);
  const openPaywall = useCallback((trigger, place) => {
    setPaywallPlace(typeof place === 'string' && place ? place : null);
    setPaywallTrigger(trigger);
  }, []);
  const isPro = !!entitlements?.isPremium;
  // WHETHER isPro IS AN ANSWER OR A DEFAULT. isPro is false both for an account
  // the server said is not Pro and for one whose snapshot never arrived: before
  // the first read lands, or when every read so far failed (refreshEntitlements
  // swallows the error). A screen that must not stay quiet to a paying account,
  // the subscription warning on the deletion sheet, treats this as "may be Pro".
  const entitlementsUnknown = typeof entitlements?.isPremium !== 'boolean';
  // Two readers ask for this snapshot and their answers can come back out of
  // order: a read sent on resume, before a purchase's webhook lands, can arrive
  // after the upgrade poll's newer "you're Pro" and flip the app back to free
  // with the poll already stopped. Answers are numbered as they are sent, and
  // one older than the last applied is dropped.
  const entitlementsSentRef = useRef(0);
  const entitlementsAppliedRef = useRef(0);
  // Whether the answer applied last says Pro, for the upgrade poll below to
  // ask before it says Pro has not switched on.
  const proAppliedRef = useRef(false);
  const applyEntitlements = useCallback((seq, data) => {
    if (seq < entitlementsAppliedRef.current) return;
    entitlementsAppliedRef.current = seq;
    setEntitlements(data);
    proAppliedRef.current = data?.isPremium === true;
    // The boot fetch never seeded the meter, so the "chirps left" line was
    // hidden until the first reply of every session.
    if (typeof data?.birdie?.remaining === 'number') {
      setAiRemaining(data.birdie.remaining);
      // And when the box opens again.
      if (data.birdie.remaining > 0) setAiResetsAt(null);
      else {
        const at = aiResetsAtFromReply(data.birdie);
        if (at) setAiResetsAt(at);
      }
    }
  }, []);
  const refreshEntitlements = useCallback(() => {
    const seq = ++entitlementsSentRef.current;
    (takeBootRead('entitlements') || getEntitlements()).then((data) => applyEntitlements(seq, data)).catch(() => {});
  }, [applyEntitlements]);
  // A purchase only becomes premium once RevenueCat's webhook reaches our
  // backend, which can land after the app asks. One request could lose that
  // race and leave a paying user locked out, so retry on a short, finite
  // schedule and stop the moment premium shows up. Before every read the
  // server is asked to read RevenueCat itself (POST /api/pro/sync): a restore
  // sends no new webhook, so a purchase whose webhook was missed would
  // otherwise never become Pro however long this polled. Every try, not only
  // the first, so one sync that fails on a RevenueCat hiccup is tried again
  // instead of leaving the rest of the poll reading an account nothing will
  // update.
  //
  // AND IT SAYS SO WHEN IT GIVES UP AFTER A PURCHASE. The Pro sheet calls this
  // with what the App Store just did: 'purchase' after a purchase that went
  // through, whether or not Pro came back with it (and after a restore that
  // matched such a payment to Pro), and 'restore' after any other restore
  // that found Pro. A poll that ended quietly after a purchase left a person
  // who had just paid still metered, with nothing on screen to say why or
  // what to do, so that one ends in an error toast that stays until it is
  // closed; Restore purchases, in the sheet the You tab's Flock Pro row opens,
  // is the fix to try first. A restore took no payment, so it never ends in
  // that sentence, and an account the server already counts as Pro never
  // comes here at all (the sheet's onAlreadyPro is refreshEntitlements, one
  // read and no poll).
  const upgradePollRef = useRef(null);
  const confirmUpgrade = useCallback((after) => {
    const delays = [0, 1500, 3000, 5000, 8000]; // 5 tries over ~17s, then stop
    let attempt = 0;
    const again = () => {
      attempt += 1;
      if (attempt >= delays.length) {
        // The flag spelled out, so a build that sells nothing carries none of
        // this sentence (lib/purchasesBuild.js); nothing there runs the poll.
        if ((process.env.REACT_APP_PURCHASES !== 'off') && after === 'purchase' && !proAppliedRef.current) {
          showToast("Your Flock Pro is paid for, but it isn't on for this account yet. In a minute, open Flock Pro in You and tap Restore purchases. If it still isn't on, write to social@flockcorp.com.", 'error');
        }
        return;
      }
      upgradePollRef.current = setTimeout(check, delays[attempt]);
    };
    const check = () => {
      syncProFromStore()
        .catch(() => {})
        .then(() => {
          // Numbered when it is sent, after the sync, so it outranks any read
          // sent while the sync ran.
          const seq = ++entitlementsSentRef.current;
          return getEntitlements().then((data) => {
            applyEntitlements(seq, data);
            // Keeps asking on its own answer even when a newer one was applied
            // first: the poll stops only on a Pro answer it read itself.
            if (!data?.isPremium) again();
          });
        })
        .catch(() => again());
    };
    clearTimeout(upgradePollRef.current);
    check();
  }, [applyEntitlements, showToast]);
  useEffect(() => () => clearTimeout(upgradePollRef.current), []);
  // Back from a web checkout or the billing portal (PRO_RETURN, read at the
  // bottom of this file). A purchase confirms, then waits up to ~30s for Pro
  // to show, then re-reads the same entitlements snapshot the boot fetch
  // reads. The portal only needs that re-read: a cancel or a card change may
  // have just happened. Only in a build that sells on the web: off and the
  // App Store build (iap) have no web checkout to come back from.
  useEffect(() => {
    if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return undefined;
    const ret = PRO_RETURN;
    if (!ret) return undefined;
    if (ret.kind === 'manage') {
      PRO_RETURN = null;
      refreshEntitlements();
      return undefined;
    }
    let cancelled = false;
    settleProCheckout({
      sessionId: ret.sessionId,
      confirm: confirmProCheckout,
      getStatus: getProStatus,
      isCancelled: () => cancelled,
    }).then((outcome) => {
      if (outcome === 'cancelled') return;
      PRO_RETURN = null;
      refreshEntitlements();
      if (outcome === 'pro') {
        // The plan is not known on this side of the redirect; the event
        // records the store and leaves the plan 'unknown' rather than guess.
        trackPurchaseCompleted('web');
        showToast("You're Pro.");
        if (ret.from === 'forecast' && ret.place) openVenueDetail(ret.place, null, { panMap: true });
        else if (ret.from === 'birdie') setAiChatMode('panel');
      } else if (outcome === 'pending') showToast('Your payment went through. Pro can take a few minutes to switch on.', 'info');
      else if (outcome === 'incomplete') showToast('That checkout has not finished. If you paid, Pro will switch on shortly.', 'info');
      else showToast('We could not confirm your purchase yet. If you paid, Pro will switch on shortly.', 'info');
    });
    return () => { cancelled = true; };
  }, [refreshEntitlements, showToast, openVenueDetail]);
  useEffect(() => {
    refreshEntitlements();
    // Safe no-op on web; on iOS links RevenueCat's app_user_id to our user id so the
    // webhook can flip is_premium for the right row.
    if (process.env.REACT_APP_PURCHASES !== 'off' && authUser?.id) {
      import('./services/purchases')
        .then(({ initPurchases }) => initPurchases(authUser.id))
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Pro bought somewhere else (flockcorp.com, another device) reaches this
  // copy only through the server, and nothing above re-read it for an app
  // that was already open: someone who hit the Birdie limit, paid on the
  // website and switched back still found Birdie locked until a restart.
  useEffect(() => {
    let lastRead = Date.now();
    const onForeground = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastRead < 30000) return;
      lastRead = Date.now();
      refreshEntitlements();
    };
    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    return () => {
      document.removeEventListener('visibilitychange', onForeground);
      window.removeEventListener('focus', onForeground);
    };
  }, [refreshEntitlements]);

  // Draggable FAB positions — snap to corners, persisted in localStorage
  // corner format: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right'
  const [birdieCorner, setBirdieCorner] = useState(() => localStorage.getItem('flock_birdie_corner') || 'bottom-left');
  // SOS stays DOCKED to the bottom row (see FAB DOCK GEOMETRY below): a top corner parked
  // it over the Discover search bar / screen headers.
  const [sosCorner, setSosCorner] = useState(() => {
    const saved = localStorage.getItem('flock_sos_corner') || 'bottom-right';
    return saved.includes('left') ? 'bottom-left' : 'bottom-right';
  });
  const dragRef = useRef(null);
  const [showAddContact, setShowAddContact] = useState(false);
  const [editingContact, setEditingContact] = useState(null);
  const [newContact, setNewContact] = useState({ name: '', phone: '', email: '', relationship: '' });
  const [safetyLoading, setSafetyLoading] = useState(false);
  const [sosAlertSending, setSosAlertSending] = useState(false);
  const [sosArmed, setSosArmed] = useState(false); // two-step confirm: first tap arms, second fires

  /* The live alert, and why it outlives this component When an alert goes out, contacts
     hold it until somebody tells them otherwise. */
  const [sosAlertAt, setSosAlertAt] = useState(() => {
    try {
      const raw = window.localStorage.getItem('flock.sosAlertAt');
      const n = raw ? Number(raw) : 0;
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch (_) {
      // Private mode, or storage disabled. The band simply does not appear;
      // nothing else on this screen depends on it.
      return 0;
    }
  });
  /* This is what the band's sentence rests on. */
  const [sosContactsReached, setSosContactsReached] = useState(() => {
    try {
      return window.localStorage.getItem('flock.sosContactsReached') !== '0';
    } catch (_) {
      return true;
    }
  });
  const sosAlertMemoryRef = useRef({ at: sosAlertAt, reached: sosContactsReached });
  const [sosStandingDown, setSosStandingDown] = useState(false);

  const rememberSosAlert = useCallback((at, contactsReached = true) => {
    const prev = sosAlertMemoryRef.current;
    const prevLive = prev.at > 0 && (Date.now() - prev.at) < SOS_CANCEL_WINDOW_MS;
    const reached = !!at && (!!contactsReached || (prevLive && prev.reached));
    sosAlertMemoryRef.current = { at, reached };
    setSosAlertAt(at);
    setSosContactsReached(reached);
    try {
      if (at) {
        window.localStorage.setItem('flock.sosAlertAt', String(at));
        window.localStorage.setItem('flock.sosContactsReached', reached ? '1' : '0');
      } else {
        window.localStorage.removeItem('flock.sosAlertAt');
        window.localStorage.removeItem('flock.sosContactsReached');
      }
    } catch (_) { /* see above */ }
  }, []);

  const sosAlertLive = sosAlertAt > 0 && (Date.now() - sosAlertAt) < SOS_CANCEL_WINDOW_MS;

  /* So the numbers below are the real heights of the bottom chrome. */
  // Both measured in a browser at 390x844 (no home-indicator inset).
  const TAB_BAR_H = 82;             // nav[aria-label="Main"]
  const DISCOVER_FILTER_BAR_H = 49; // Discover's Filters row sits above the tab bar
  const FAB_DOCK_GAP = 12;
  // The docked button itself: SafetyButton draws a 52px disc.
  const FAB_SIZE = 52;
  // How far a button keeps from the side of the screen it rests on.
  const FAB_EDGE = 12;
  const dockedRowHeight = FAB_DOCK_GAP + FAB_SIZE;
  // The Nest's strip above the tabs (components/nest/NestDock.js): the docked
  // row and 8px over it. The Nest's scroll ends at its top, so nothing on the
  // page ever passes under SOS.
  const nestDockHeight = FAB_DOCK_GAP + FAB_SIZE + NEST_DOCK_EXTRA;

  // Distance from the bottom of the phone frame to the bottom of a docked FAB.
  const fabDockBottom = useMemo(() => {
    const chrome = TAB_BAR_H + (currentTab === 'explore' ? DISCOVER_FILTER_BAR_H : 0) + FAB_DOCK_GAP;
    return `calc(var(--safe-bottom) + ${chrome}px)`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTab]);

  // Corner positions for FABs, `inset` px in from the side of the screen.
  const cornerStyle = useCallback((corner, inset) => {
    const isTop = corner.startsWith('top');
    const isLeft = corner.includes('left');
    const pos = {};
    if (isTop) { pos.top = '60px'; } else { pos.bottom = fabDockBottom; }
    if (isLeft) { pos.left = `${inset}px`; } else { pos.right = `${inset}px`; }
    return pos;
  }, [fabDockBottom]);


  /* THE MAP'S GOOGLE MARK NEVER RESTS UNDER SOS (2026-11-06). On Discover the
     docked row sits right on the map: the dock bottom counts the Filters row,
     and the map ends at that row's top, so a docked disc covers 12..64px above
     the map's bottom edge. The map's "Google Maps" mark rests in its bottom
     left corner 40px up, so SOS dragged to the left covered "Google", and
     Google's attribution has to stay readable while the pins show. With SOS on
     the left the map is told how far the docked row reaches up over that
     corner, and the mark stands above it (googleMarkBottom in
     MapLibreMapView.js). On the right, or with Safety off, it is 0 and the
     mark stays where it was. Keyed on Safety being on, as Birdie's inset is:
     the button also hides while its own sheet or Birdie's panel is drawn over
     that corner, and the mark should not drop into its spot and lift out
     again around it. */
  const discoverMapLeftClear = safetyOn && sosCorner === 'bottom-left' ? dockedRowHeight : 0;

  // Drag FABs — smooth 60fps transform, snap to nearest corner on release
  const handleFabPointerDown = useCallback((e, id) => {
    const el = e.currentTarget;
    try { el.setPointerCapture(e.pointerId); } catch (_) { /* synthetic/stale pointer ids have no capture */ }
    dragRef.current = { id, el, startX: e.clientX, startY: e.clientY, moved: false };
    // A glide still landing must not switch the transition back on mid-drag.
    stopFabGlide(el);
    el.style.transition = 'none';
    el.style.willChange = 'transform';
    el.style.zIndex = '30';
  }, []);

  const handleFabPointerMove = useCallback((e) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    d.moved = true;
    d.el.style.transform = `translate(${dx}px, ${dy}px) scale(1.08)`;
    d.el.style.cursor = 'grabbing';
  }, []);

  const handleFabPointerUp = useCallback((e) => {
    const d = dragRef.current;
    if (!d) return false;
    const wasDrag = d.moved;
    // Where the button is drawn as the finger lets go, the drag's transform
    // included: the glide home starts here.
    const dropped = wasDrag ? d.el.getBoundingClientRect() : null;
    d.el.style.transform = '';
    d.el.style.willChange = '';
    d.el.style.cursor = 'grab';
    d.el.style.zIndex = '20';
    if (wasDrag) {
      // Snap to nearest corner based on pointer position
      const container = d.el.parentElement;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const isLeft = cx < rect.width / 2;
      const isTop = cy < rect.height / 2;
      const corner = `${isTop ? 'top' : 'bottom'}-${isLeft ? 'left' : 'right'}`;
      // Committed now rather than after this handler, so the corner is in the
      // DOM for the glide to measure.
      if (d.id === 'birdie') {
        flushSync(() => setBirdieCorner(corner));
        lsSet('flock_birdie_corner', corner);
        queueSync({ birdieCorner: corner });
      } else {
        // SOS only moves left/right — it stays docked above the tab bar.
        const sos = isLeft ? 'bottom-left' : 'bottom-right';
        flushSync(() => setSosCorner(sos));
        lsSet('flock_sos_corner', sos);
        queueSync({ sosCorner: sos });
      }
      glideFabHome(d.el, dropped);
    } else {
      // A tap moved nothing: the transition the drag switched off comes back.
      d.el.style.transition = '';
    }
    dragRef.current = null;
    return wasDrag;
  }, []);

  // Interests. The default is nothing, and that is the whole point of it.
  //
  // It used to be ['Live Music', 'Cocktails', 'Nightlife']. Because the effect
  // below runs on mount, every brand new account silently wrote those three to
  // localStorage AND synced them to the server, and nobody was ever asked:
  // there is no interests question anywhere in signup or first run. So the
  // settings row read "3 interests" to a user who had picked none, and
  // getFeaturedEvents was handed them as the search terms behind that
  // account's recommendations. The enforced age floor is 13, which means
  // Cocktails was being recorded as a declared interest of children and used
  // to pick what events they were shown.
  const [userInterests, setUserInterests] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('flock_interests') || 'null');
      if (Array.isArray(saved)) return saved;
    } catch { /* malformed: fall through to no interests */ }
    return [];
  });
  // The mount pass does not sync.
  const interestsSyncedRef = useRef(false);
  useEffect(() => {
    lsSet('flock_interests', JSON.stringify(userInterests));
    if (!interestsSyncedRef.current) {
      interestsSyncedRef.current = true;
      accountListsRef.current.userInterests = JSON.stringify(userInterests);
      return;
    }
    if (sameAsAccount(accountListsRef.current, 'userInterests', userInterests)) return;
    queueSync({ userInterests });
  }, [userInterests]);
  const [newInterest, setNewInterest] = useState('');
  // Anyone can still type their own.
  const suggestedInterests = ['Sports', 'Food', 'Dancing', 'Karaoke', 'Comedy', 'Art', 'Trivia', 'Pool', 'Darts', 'Gaming'];

  // Featured events were fetched from four places (first location fix, the
  // Events button, the search box, the clear-search button) and every one of
  // them ended in a console line or an empty catch. The screen has one empty
  // state, "No events found nearby", so a Ticketmaster outage, a dead key and
  // a quiet week all looked identical, and the screen told the user to go
  // searching for something the app had not managed to ask about. Loading,
  // loaded and failed are now three separate answers, and the caller picks
  // between the featured list and a search by passing a query or not.
  const featuredSeqRef = useRef(0);
  const fetchFeaturedEvents = useCallback((locStr, query) => {
    if (!locStr) return;
    const seq = ++featuredSeqRef.current;
    setFeaturedEventsLoading(true);
    setFeaturedEventsError('');
    const trimmed = (query || '').trim();
    const request = trimmed ? searchEvents(locStr, trimmed) : getFeaturedEvents(locStr, userInterests);
    request
      .then(data => {
        if (seq !== featuredSeqRef.current) return;
        // The server answers a Ticketmaster failure with 200 and an empty list (cached
        // briefly), flagged `degraded`.
        if (data?.degraded) {
          setFeaturedEvents(null);
          setFeaturedEventsError('Ticketmaster is not answering right now.');
          return;
        }
        setFeaturedEvents(data.events || []);
      })
      .catch((err) => {
        if (seq !== featuredSeqRef.current) return;
        console.error('[Events] Fetch failed:', err);
        setFeaturedEvents(null);
        setFeaturedEventsError(userMessage(err, "Events aren't loading right now."));
      })
      .finally(() => { if (seq === featuredSeqRef.current) setFeaturedEventsLoading(false); });
  }, [userInterests]);

  useEffect(() => {
    if (!showEventsView || !userLocation) return;
    if (featuredEvents || featuredEventsLoading || featuredEventsError) return;
    fetchFeaturedEvents(`${userLocation.lat},${userLocation.lng}`, eventsSearchQuery);
  }, [showEventsView, userLocation, featuredEvents, featuredEventsLoading, featuredEventsError, eventsSearchQuery, fetchFeaturedEvents]);

  // pullSettings() broadcasts the account's stored settings once it has them.
  // Adopt the two this screen owns so a second device agrees with the first.
  const appliedPullRef = useRef(0);
  useEffect(() => {
    const onSettings = (e) => {
      if (e.pullSeq) appliedPullRef.current = Math.max(appliedPullRef.current, e.pullSeq);
      const s = e.detail || {};
      const fresh = (key) => s[key] !== undefined && s[key] !== null;
      // What the account holds now, so adopting it below is not sent back.
      ['userInterests', 'pinnedFlockIds', 'flockOrder'].forEach((key) => {
        if (fresh(key) && Array.isArray(s[key])) accountListsRef.current[key] = JSON.stringify(s[key]);
      });
      if (fresh('safetyOn')) {
        const on = String(s.safetyOn) !== 'false';
        setSafetyOn(on);
        lsSet('flock_safety_on', on ? 'true' : 'false');
      }
      if (fresh('crowdAlerts')) {
        const on = String(s.crowdAlerts) !== 'false';
        setCrowdAlertsOn(on);
        lsSet('flock_crowd_alerts', on ? 'true' : 'false');
      }
      if (fresh('userInterests') && Array.isArray(s.userInterests)) setUserInterests(s.userInterests);
      // The rest of the synced keys reached localStorage and nothing else
      // (settings audit, 2026-09-05): Location switched off on one device read
      // On here until a force quit, and the Explore tab kept asking for a
      // position. The location toggle is the same handler the switch uses,
      // so Off drops the stored position too. userMode and mapType stay
      // boot-time reads on purpose: the map owns its own state, and flipping
      // the whole app mid-session is not a sync.
      if (fresh('locationEnabled')) {
        const on = String(s.locationEnabled) !== 'false';
        if (on !== locationEnabledRef.current) toggleLocation(on, { fromAccount: true });
      }
      if (fresh('pinnedFlockIds') && Array.isArray(s.pinnedFlockIds)) setPinnedFlockIds(s.pinnedFlockIds);
      if (fresh('flockOrder') && Array.isArray(s.flockOrder)) setFlockOrder(s.flockOrder);
      // The Birdie and SOS buttons' places.
      if (fresh('birdieCorner') && /^(top|bottom)-(left|right)$/.test(String(s.birdieCorner))) setBirdieCorner(String(s.birdieCorner));
      if (fresh('sosCorner')) setSosCorner(String(s.sosCorner).includes('left') ? 'bottom-left' : 'bottom-right');
    };
    window.addEventListener('flock-settings-loaded', onSettings);
    // Take it now if so (latestPull in services/userSettings.js), once.
    const missed = latestPull();
    if (missed && missed.seq > appliedPullRef.current) onSettings({ detail: missed.values, pullSeq: missed.seq });
    return () => window.removeEventListener('flock-settings-loaded', onSettings);
  }, [toggleLocation]);

  // Modals
  const [showSOS, setShowSOS] = useState(false);
  // The alert's arm goes with the sheet, however it closes.
  useEffect(() => {
    if (!showSOS) setSosArmed(false);
  }, [showSOS]);

  // Admin Mode (for Revenue Simulator access)
  const [showAdminPrompt, setShowAdminPrompt] = useState(false);

  // Venue Dashboard (for venue owners)
  const [venueTier, setVenueTier] = useState('free'); // 'free', 'premium', 'pro'
  // The dashboard gates on this, not on the profile.
  const [venueTierKnown, setVenueTierKnown] = useState(false);
  // When the plan ends, or null for no end date.
  const [venueTierEndsAt, setVenueTierEndsAt] = useState(null);
  // `tier_source` is one of comp / admin / stripe (migration 040) and `tier_reason` is
  // one of founding_comp / paid / admin / demo (the admin grant route's whitelist).
  const [venueTierSource, setVenueTierSource] = useState(null);
  const [venueTierReason, setVenueTierReason] = useState(null);
  // Whether venue billing is on at all (VENUE_BILLING_ENABLED).
  const [venueBillingOn, setVenueBillingOn] = useState(true);
  const [venueTab, setVenueTab] = useState('analytics'); // Lifted to App level to persist across re-renders
  const [adminTab, setAdminTab] = useState('overview'); // Lifted to App level to persist across re-renders. Overview is the money hub (screens/RevenueScreen.js).

  const [numVenues, setNumVenues] = useState(20);
  const [subscriptionPrice, setSubscriptionPrice] = useState(99); // Roost's list price, the one venue plan; a seed off any other price opens the simulator on a plan no venue can buy (it was 67, the midpoint of Roost and the retired middle plan)
  const [eventsPerVenue, setEventsPerVenue] = useState(12);
  const [avgSpend, setAvgSpend] = useState(120);
  // The field stays for a what-if.
  const [takeRate, setTakeRate] = useState(0);
  const [operatingCosts, setOperatingCosts] = useState(2000);
  // 'placeholder' until the hub's burn replaces it once ('seeded'), or the
  // owner types a figure ('typed'), which nothing then overwrites.
  const [operatingCostsSource, setOperatingCostsSource] = useState('placeholder');

  // A ref rather than a state guard, because the obvious `if (!researchLiveData)`
  // version retries forever the moment the request fails: the failure leaves the
  // data null, the loading flag flips back, the effect re-runs. Once per session
  // on entry; after that the toggle and the Try again button are the ways to
  // ask.
  const researchAskedRef = useRef(false);
  useEffect(() => {
    if (adminTab !== 'research' || researchAskedRef.current) return;
    researchAskedRef.current = true;
    fetchResearchLive(true);
  }, [adminTab, fetchResearchLive]);

  // Same once-per-session read for the cost panel.
  const costsAskedRef = useRef(false);
  useEffect(() => {
    if ((adminTab !== 'costs' && adminTab !== 'projections') || costsAskedRef.current) return;
    costsAskedRef.current = true;
    fetchCosts(true);
  }, [adminTab, fetchCosts]);

  // Check URL for admin/venue mode on mount — gated by role.
  const urlModeHandledRef = useRef(false);
  useEffect(() => {
    if (urlModeHandledRef.current || !authUser) return;
    urlModeHandledRef.current = true;
    const urlParams = new URLSearchParams(window.location.search);
    const wantsAdmin = urlParams.get('admin') === 'true';
    if (wantsAdmin) {
      // Off the address bar, so a reload after leaving the console does not open it
      // again.
      try {
        urlParams.delete('admin');
        const query = urlParams.toString();
        const onWebRoot = window.location.pathname === '/' && !window.Capacitor?.isNativePlatform?.();
        const path = onWebRoot ? '/app' : window.location.pathname;
        if (window.history && typeof window.history.replaceState === 'function') {
          window.history.replaceState(window.history.state, '', `${path}${query ? `?${query}` : ''}${window.location.hash || ''}`);
        }
      } catch { /* the console still opens; only the tidy-up is lost */ }
    }
    if (wantsAdmin && authUser?.role === 'admin') {
      launchChoseScreenRef.current = true;
      venueRouteGenRef.current += 1;
      // The link asks for the console by name, so it is the same choice as the mode
      // picker's Admin Dashboard and Access (handleAdminModeSelect).
      rememberMode('admin');
      setUserMode('admin');
      setShowModeSelection(false);
      setCurrentScreen('adminRevenue');
    }
    if (urlParams.get('venue') === 'true' && (authUser?.role === 'venue_owner' || authUser?.role === 'admin')) {
      // The server is the only thing that decides a tier; the profile load below supplies
      // it.
      setCurrentScreen('venueDashboard');
    }
  }, [authUser]); // eslint-disable-line react-hooks/exhaustive-deps

  // Out here it would have run once, found null, and never run again.


  // Birdie is a helper for the screen you are on, not a follower.
  useEffect(() => {
    setAiChatMode('bubble');
  }, [currentTab, currentScreen]);

  // Map venues loaded from Google Places API
  // Start empty — venues load from API based on user's actual location
  const [allVenues, setAllVenues] = useState([]);
  const [mapVenuesLoaded, setMapVenuesLoaded] = useState(false);

  // A failure now says it failed.

  // Ref to track if initial venue load has been attempted (survives re-renders)
  const venueLoadAttemptedRef = useRef(false);

  const venuesFromLabel = userLocation ? null : NO_LOCATION_VIEW.label;

  // Load diverse popular chain venues for vote panels (independent of map search)
  const loadPopularVenues = useCallback(() => {
    const at = userLocation || NO_LOCATION_VIEW;
    const locStr = `${at.lat},${at.lng}`;
    const cacheKey = `popular_vote|${locStr}`;
    const cached = searchCacheRef.current[cacheKey];
    if (cached && Date.now() - cached.timestamp < 300000) {
      setPopularVenues(venuesToMapPins(cached.data));
      return;
    }
    searchVenues('popular restaurants cafes bars fast food', locStr)
      .then(data => {
        const venues = data.venues || [];
        searchCacheRef.current[cacheKey] = { data: venues, timestamp: Date.now() };
        setPopularVenues(venuesToMapPins(venues));
      })
      .catch(() => {});
  }, [userLocation, venuesToMapPins]);

  // Core venue loading function Venues around a point WITHOUT claiming the user is
  // standing on it.
  const browseVenuesAt = useCallback((lat, lng) => {
    const locStr = `${lat},${lng}`;
    const cacheKey = `nearby|${locStr}`;
    const cached = searchCacheRef.current[cacheKey];
    if (cached && Date.now() - cached.timestamp < 300000) {
      setAllVenues(venuesToMapPins(cached.data));
      setPinsFor('');
      setMapVenuesLoaded(true);
      // A cache HIT is a successful answer and has to clear a failure the same way the
      // fetch path does.
      setVenueLoadError('');
      requestCrowdScores(cached.data);
      return;
    }
    searchVenues('popular restaurants cafes bars fast food', locStr)
      .then((data) => {
        const venues = data.venues || [];
        searchCacheRef.current[cacheKey] = { data: venues, timestamp: Date.now() };
        setAllVenues(venuesToMapPins(venues));
        setPinsFor('');
        setMapVenuesLoaded(true);
        setVenueLoadError('');
        requestCrowdScores(venues);
      })
      .catch((err) => {
        // THE SAME ANSWER ITS SIBLING GIVES, and for the same reason. This
        // catch was a console line and nothing else, so a refused search left
        // mapVenuesLoaded false and venueLoadError empty: zero pins, a banner
        // blaming the location, and a Try again that re-ran the search that
        // had just failed. The Discover tab handler re-runs this on every
        // switch back, so it spent Places quota on the same refusal all
        // session with nothing on screen ever saying why.
        console.error('[Geo] Fallback venue browse failed:', err);
        setAllVenues([]);
        setPinsFor('');
        setMapVenuesLoaded(true);
        setVenueLoadError(userMessage(err, 'Venues are not loading right now. Try again in a moment.'));
      });
  }, [venuesToMapPins, requestCrowdScores]);

  const loadVenuesAtLocation = useCallback((lat, lng) => {
    setLocationError('');
    setUserLocation({ lat, lng });
    lsSet('flock_user_lat', String(lat));
    lsSet('flock_user_lng', String(lng));
    const locStr = `${lat},${lng}`;
    const cacheKey = `nearby|${locStr}`;
    const cached = searchCacheRef.current[cacheKey];
    if (cached && Date.now() - cached.timestamp < 300000) {
      setAllVenues(venuesToMapPins(cached.data));
      setPinsFor('');
      setMapVenuesLoaded(true);
      // A cache HIT is a successful answer and has to clear a failure the same way the
      // fetch path does.
      setVenueLoadError('');
      requestCrowdScores(cached.data);
      return;
    }

    // Single query for popular venues nearby (1 API call instead of 8)
    searchVenues('popular restaurants cafes bars fast food', locStr)
      .then((data) => {
        const venues = data.venues || [];
        searchCacheRef.current[cacheKey] = { data: venues, timestamp: Date.now() };
        setAllVenues(venuesToMapPins(venues));
        setPinsFor('');
        setMapVenuesLoaded(true);
        setVenueLoadError('');
        // Score it like any other list.
        requestCrowdScores(venues);
      })
      .catch((err) => {
        console.error('[Geo] Nearby venue search failed:', err);
        setAllVenues([]);
        setPinsFor('');
        setMapVenuesLoaded(true);
        setVenueLoadError(userMessage(err, 'Venues are not loading right now. Try again in a moment.'));
      });

    // Fetch featured events (non-blocking)
    if (!featuredEventsFetchedRef.current) {
      featuredEventsFetchedRef.current = true;
      fetchFeaturedEvents(locStr);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venuesToMapPins, requestCrowdScores]);
  // toggleLocation, far above, starts this when Location is turned on, so it
  // reads it through a ref (it is declared after toggleLocation).
  const loadVenuesAtLocationRef = useRef(loadVenuesAtLocation);
  loadVenuesAtLocationRef.current = loadVenuesAtLocation;

  // Write freshly landed batch scores back into the pin list. Without this,
  // scores that resolved AFTER venuesToMapPins ran stayed in crowdPredictions
  // only: the list rows found them on the next lookup, but the map pins and
  // the heatmap (both fed from allVenues) kept quoting nothing — the
  // first-open heatmap was empty until a second search rebuilt the list.
  useEffect(() => {
    setAllVenues(prev => {
      let changed = false;
      const next = prev.map(v => {
        const p = crowdPredictions[v.place_id];
        if (p && typeof p.score === 'number' && v.crowd !== p.score) {
          changed = true;
          return { ...v, crowd: p.score, crowdLabel: p.label || v.crowdLabel };
        }
        // A row the server withheld (a spent month, a venue not opened this
        // month) takes back a number an earlier, unlocked read left behind.
        if (p && p.crowdLocked && (v.crowd != null || v.crowdLabel != null)) {
          changed = true;
          return { ...v, crowd: null, crowdLabel: null };
        }
        return v;
      });
      return changed ? next : prev;
    });
  }, [crowdPredictions]);

  // Request user geolocation and load venues
  // forceRefresh=true forces fresh GPS + reloads popular chains near user
  const requestUserLocation = useCallback((forceRefresh = false) => {
    const savedLat = localStorage.getItem('flock_user_lat');
    const savedLng = localStorage.getItem('flock_user_lng');

    // Use saved location immediately so map has data right away
    if (!forceRefresh && savedLat && savedLng) {
      const lat = parseFloat(savedLat);
      const lng = parseFloat(savedLng);
      setUserLocation({ lat, lng }); // Set blue dot immediately
      loadVenuesAtLocation(lat, lng);
    }

    if (!geolocationAvailable()) {
      if (!savedLat) {
        setLocationError('This browser cannot share a location, so nothing here knows where you are. Showing Philadelphia. Search any place by name to look somewhere else.');
        browseVenuesAt(NO_LOCATION_VIEW.lat, NO_LOCATION_VIEW.lng);
      }
      return;
    }

    setLocationLoading(true);
    const ask = locationAskRef.current;
    getCurrentPosition(
      (pos) => {
        if (ask !== locationAskRef.current) return;
        const { latitude, longitude } = pos.coords;
        setLocationLoading(false);
        if (!locationEnabledRef.current) return;
        deviceFixRef.current = stampFix(latitude, longitude);
        loadVenuesAtLocation(latitude, longitude);
        if (forceRefresh && window.__flockGoToMyLocation) {
          window.__flockGoToMyLocation();
        }
      },
      (err) => {
        console.warn('[Geo] Geolocation error:', err.code, err.message);
        if (ask !== locationAskRef.current) return;
        setLocationLoading(false);
        trackLocationError(err, 'discover');
        if (savedLat && savedLng && !forceRefresh) {
          // Already loaded from saved above
        } else {
          // A refused permission answers getCurrentPosition in a single frame,
          // so tapping Try again cleared the banner and set it right back to the
          // identical sentence with nothing a person could see having changed.
          setLocationError(err && err.code === 1
            ? (forceRefresh
                ? 'Location is still off, so this is Philadelphia, not you. Turn it on in your device Settings, then come back. Or search any place by name.'
                : 'Location is off, so this is Philadelphia, not you. Turn it on in Settings, or search any place by name.')
            : 'Could not get your location just now, so this is Philadelphia. Try again, or search any place by name.');
          // Something real and searchable to look at while that banner is up.
          // Venues only: no blue dot, nothing stored, no distances computed.
          browseVenuesAt(NO_LOCATION_VIEW.lat, NO_LOCATION_VIEW.lng);
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: forceRefresh ? 0 : 30000 }
    );
  }, [loadVenuesAtLocation, browseVenuesAt]);

  // on the first mount after signup, over an empty home screen, before the user
  // had seen a map or anything else that says what location is for. Nothing on
  // the home tab reads a coordinate, so the prompt bought nothing either.
  //
  // Every context-ful trigger already exists and is unchanged: tapping the
  // Explore tab calls requestUserLocation, so does the All category chip, so
  // does Try again on the location banner, and so does the settings toggle. In
  // each of those the reason for the prompt is the thing the user just tapped.
  useEffect(() => {
    if (venueLoadAttemptedRef.current) return;
    venueLoadAttemptedRef.current = true;
    if (localStorage.getItem('flock_location_enabled') === 'false') return;
    const alreadyAnswered = localStorage.getItem('flock_location_enabled') === 'true'
      || localStorage.getItem('flock_user_lat') !== null;
    if (alreadyAnswered) requestUserLocation();
  }, [requestUserLocation]);

  // Tapping an assistant whose whole job is what is open and busy nearby is as
  // context-ful as tapping Explore, which already prompts.
  useEffect(() => {
    if (aiChatMode !== 'panel' && aiChatMode !== 'fullscreen' && aiChatMode !== 'inline') return;
    if (localStorage.getItem('flock_location_enabled') === 'false') return;
    if (userLocation || localStorage.getItem('flock_user_lat') !== null) return;
    requestUserLocation();
  }, [aiChatMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // No `|| flocks[0]` fallback, and its absence is the point.
  const getSelectedFlock = useCallback(() => flocks.find(f => f.id === selectedFlockId), [flocks, selectedFlockId]);

  // Haversine distance between two lat/lng points
  const distanceKm = useCallback((lat1, lng1, lat2, lng2) => {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }, []);

  // Printed in miles or kilometres by the device's region (lib/distance.js),
  // the one format the search list, the results list and the events share.
  const calcDistance = useCallback((lat1, lng1, lat2, lng2) => formatDistance(distanceKm(lat1, lng1, lat2, lng2)), [distanceKm]);

  // Local YYYY-MM-DD. toISOString() would shift the key by a day for anyone
  // east of UTC, which put their plans on the wrong calendar cell.
  const formatDateStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const getDaysInMonth = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const getFirstDayOfMonth = (d) => new Date(d.getFullYear(), d.getMonth(), 1).getDay();

  // Flocks with a real time ARE plans, so they belong on the Plans calendar without
  // anyone having to press "add to calendar" first.
  const calendarSourceFlocks = onCalendarTab ? flocks : null;
  const flockCalendarEvents = useMemo(() => (calendarSourceFlocks ? calendarSourceFlocks
    .filter(f => f.eventTime && f.status !== 'cancelled')
    .map(f => {
      const when = new Date(f.eventTime);
      if (isNaN(when.getTime())) return null;
      return {
        id: `flock-${f.id}`,
        flockId: f.id,
        derived: true,
        title: f.name,
        venue: f.venue && f.venue !== 'TBD' ? f.venue : 'Venue TBD',
        date: formatDateStr(when),
        time: localeTime(when, [], { hour: 'numeric', minute: '2-digit' }),
        minutes: when.getHours() * 60 + when.getMinutes(),
        color: colors.navy,
        members: f.memberCount || (f.members || []).length || 1,
      };
    })
    .filter(Boolean) : NO_FLOCK_EVENTS), [calendarSourceFlocks, colors.navy]);

  const getEventsForDate = useCallback(
    (dateStr) => inDayOrder([...calendarEvents, ...flockCalendarEvents].filter(e => e.date === dateStr)),
    [calendarEvents, flockCalendarEvents],
  );

  const removedTempCalendarIdsRef = useRef(new Set());

  // The DELETE half of the calendar, shared by the remove button and by the create's
  // .then.
  const deleteSavedCalendarEvent = useCallback((row) => {
    calendarWritesRef.current += 1;
    deleteCalendarEvent(row.id).then(() => {
      calendarWritesRef.current += 1;
      // A list that was read just before the delete landed can have put it back.
      setCalendarEvents(prev => prev.filter(e => e.id !== row.id));
    }).catch((err) => {
      calendarWritesRef.current += 1;
      // "Event not found" is already gone, most often removed on another
      // device, and that is what the tap asked for.
      if (err?.status === 404) return;
      setCalendarEvents(prev => (prev.some(e => e.id === row.id) ? prev : [...prev, row]));
      if (err?.sessionExpired) return;
      const lead = "That didn't get removed from your calendar.";
      showToast(`${lead} ${userMessage(err, 'Try again.')}`, 'error');
    });
  }, [showToast]);

  // The old catch kept the optimistic row and said nothing, under a comment
  // calling it "offline: keep the optimistic local copy for this session".
  const addEventToCalendar = useCallback((title, venue, date, time, color) => {
    const dateStr = typeof date === 'string' ? date : formatDateStr(date);
    const tempId = `tmp-${Date.now()}`;
    calendarWritesRef.current += 1;
    setCalendarEvents(prev => [...prev, { id: tempId, title, venue, date: dateStr, time, color: color || colors.navy, members: 1 }]);
    createCalendarEvent({ title, date: dateStr, venue, time, color: color || colors.navy })
      .then(saved => {
        calendarWritesRef.current += 1;
        if (removedTempCalendarIdsRef.current.delete(tempId)) {
          if (typeof saved?.id === 'number') deleteSavedCalendarEvent(saved);
          return;
        }
        setCalendarEvents(prev => prev.filter(e => e.id !== saved?.id).map(e => e.id === tempId ? saved : e));
      })
      .catch((err) => {
        calendarWritesRef.current += 1;
        removedTempCalendarIdsRef.current.delete(tempId);
        setCalendarEvents(prev => prev.filter(e => e.id !== tempId));
        if (err?.sessionExpired) return;
        const lead = "That didn't get added to your calendar.";
        showToast(`${lead} ${userMessage(err, 'Try again.')}`, 'error');
      });
  }, [colors.navy, showToast, deleteSavedCalendarEvent]);

  // The remove button used to be an inline `setCalendarEvents(filter)` followed
  // by `deleteCalendarEvent(id).catch(() => {})`. A refused DELETE took the row
  // off the calendar anyway: the event looked deleted, the user stopped planning
  // around it, and it was back on the calendar at the next launch. That is the
  // add-path incident run backwards, and it shipped while the add path was being
  // fixed, so the two paths now share one contract.
  const removeCalendarEvent = useCallback((event) => {
    if (!event) return;
    setCalendarEvents(prev => prev.filter(e => e.id !== event.id));
    if (typeof event.id !== 'number') { removedTempCalendarIdsRef.current.add(event.id); return; }
    deleteSavedCalendarEvent(event);
  }, [deleteSavedCalendarEvent]);

  // Every reader in this file already guards.
  const addMessageToFlock = useCallback((flockId, message) => {
    setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, messages: [...(f.messages || []), message] } : f));
  }, []);

  // Pull the persisted tallies (members + guest-link votes) for one flock.
  const votesLoadedRef = useRef(new Set());
  // Each plan's line of vote writes (updateFlockVotes): the newest tap's number, how many
  // are still open, the last one to wait on, and the tally a refusal goes back to.
  const voteWritesRef = useRef(new Map());
  // A tally nobody could read is not a tally of nothing. The vote panel is a
  // decision surface, and it said "No votes yet. Be the first to suggest a
  // venue" when the read had failed.
  const [votesError, setVotesError] = useState('');
  /*
     WHICH flock's tally is in flight, not a bare boolean.

     This exists because the vote panel had votesError but no loading flag, so
     between opening a flock and its tally arriving it rendered "No votes yet.
     Be the first to suggest a venue!" over votes that already existed. That is
     the exact thing ListSkeleton's header forbids: an empty state is a claim
     about the user's data and must not be made before the data arrives. */
  const [votesLoadingFor, setVotesLoadingFor] = useState(null);
  /* chatDetailProps is shorthand-only by contract (a test pins it), and every name in it
     must bind to something never reassigned. */
  const votesLoading = votesLoadingFor === selectedFlockId;
  /* A ref rather than state because nothing renders off the set itself; the flock id it
     is narrowed to is what changes. */
  const votesLoaded = votesLoadedRef.current.has(selectedFlockId);

  // Settles when the read does, so the screen entry can tell whether its
  // answer had a row to land in (READS THAT BEAT THE LIST).
  const loadFlockVotes = useCallback((flockId) => {
    if (typeof flockId !== 'number') return Promise.resolve();
    setVotesLoadingFor(flockId);
    return getFlockVotes(flockId)
      .then((data) => {
        votesLoadedRef.current.add(flockId);
        setVotesError('');
        setFlocks(prev => prev.map(f => (
          f.id === flockId ? { ...f, votes: normalizeVotes(data?.votes, meRef.current, f.votes) } : f
        )));
      })
      .catch((err) => setVotesError(userMessage(err, 'The votes are not loading right now.')))
      // Both settlements, or a failed load leaves the panel loading for ever.
      .finally(() => setVotesLoadingFor((cur) => (cur === flockId ? null : cur)));
  }, []);

  // Birdie's hands, the confirm half.
  const confirmBirdieDraft = useCallback(async (draft) => {
    // A card that already started its plan does not start another. It stays in
    // the transcript, and reopening Birdie and tapping it again used to.
    if (birdieBusyRef.current || !draft?.name || draft.startedFlockId) return;
    birdieBusyRef.current = true;
    setBirdieActionBusy(true);
    try {
      const data = await apiCreateFlock({
        name: draft.name,
        venue_name: draft.venue?.name || undefined,
        venue_id: draft.venue?.place_id || undefined,
        venue_address: draft.venue?.address || undefined,
        event_time: draft.event_time || undefined,
        invited_user_ids: [],
      });
      const f = data.flock || data;
      const newFlock = {
        id: f.id,
        name: f.name || draft.name,
        host: authUser?.name || 'You',
        creatorId: f.creator_id,
        hostId: f.creator_id,
        memberStatus: 'accepted',
        members: [],
        memberPreviews: [],
        memberCount: f.going_count ?? f.member_count ?? 1,
        // What a bill actually divides by.
        billableCount: f.billable_count ?? f.member_count ?? null,
        time: formatEventTime(f.event_time || draft.event_time || null),
        eventTime: f.event_time || draft.event_time || null,
        status: f.status === 'planning' || !f.status ? 'voting' : f.status,
        venue: f.venue_name || draft.venue?.name || 'TBD',
        venueAddress: f.venue_address || draft.venue?.address || null,
        venueId: f.venue_id || draft.venue?.place_id || null,
        venueLat: f.venue_latitude || null,
        venueLng: f.venue_longitude || null,
        venuePhoto: resolveVenuePhoto(f.venue_photo_url),
        venueRating: f.venue_rating || null,
        cashPool: null,
        budgetEnabled: f.budget_enabled || false,
        budgetContext: f.budget_context || null,
        budgetLocked: false,
        budgetCeiling: null,
        ghostModeEnabled: f.ghost_mode_enabled || false,
        votes: [],
        messages: [],
      };
      hapticSuccess();
      newlyCreatedFlockRef.current = f.id;
      setFlocks(prev => [...prev, newFlock]);
      // The card remembers the plan it started, and offers to open it instead.
      setAiMessages(prev => prev.map(m => (m.flockDraft === draft ? { ...m, flockDraft: { ...draft, startedFlockId: f.id } } : m)));
      setSelectedFlockId(f.id);
      setCurrentScreen('chatDetail');
      setAiChatMode('bubble');
      showToast(`${newFlock.name} is on. Drop the invite link in your group chat.`);
    } catch (err) {
      if (!needsEmailVerification(err, 'start a flock')) showToast(userMessage(err, "That didn't get set up. Try again."), 'error');
    } finally {
      birdieBusyRef.current = false;
      setBirdieActionBusy(false);
    }
  }, [authUser, needsEmailVerification, showToast]);

  const confirmBirdieVoteStage = useCallback(async (stage) => {
    if (birdieBusyRef.current || !stage?.flock_id || !stage?.venue?.name) return;
    birdieBusyRef.current = true;
    setBirdieActionBusy(true);
    try {
      await voteForVenue(stage.flock_id, stage.venue.name, stage.venue.place_id || null);
      loadFlockVotes(stage.flock_id);
      setSelectedFlockId(stage.flock_id);
      setCurrentScreen('chatDetail');
      setAiChatMode('bubble');
      showToast(`Your vote for ${stage.venue.name} is in.`);
    } catch (err) {
      showToast(userMessage(err, "That vote didn't land. Try again."), 'error');
    } finally {
      birdieBusyRef.current = false;
      setBirdieActionBusy(false);
    }
  }, [loadFlockVotes, showToast]);

  // This used to end in `.catch(() => {})`. A vote tapped with no signal
  // flipped the tile, never left the browser, was never put back and was
  // silently gone on the next load, so the user believed they had voted and
  // the group believed they had not. Same rollback shape as updateFlockVenue
  // below, for the same reason: hold what was on screen, put it back when the
  // write is refused, and say which action did not happen.
  const updateFlockVotes = useCallback((flockId, newVotes) => {
    const optimistic = Array.isArray(newVotes) ? newVotes : [];
    // Captured before the optimistic write, so a refusal restores the tallies
    // the user was actually looking at.
    const before = flocksRef.current.find(f => f.id === flockId) || null;
    const previousVotes = before ? (before.votes || []) : null;
    setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, votes: optimistic } : f));
    if (typeof flockId !== 'number') return;
    // One vote per person per flock.
    hapticTap();
    const myVote = optimistic.find(v => (v.voters || []).includes('You'));
    // the last tally the server answered with, or the tiles from before the
    // first tap of this burst, not whatever an unsaved earlier tap left.
    const line = voteWritesRef.current.get(flockId) || { seq: 0, open: 0, tail: null, base: null };
    voteWritesRef.current.set(flockId, line);
    if (line.open === 0) line.base = previousVotes;
    line.seq += 1;
    line.open += 1;
    const seq = line.seq;
    const newest = () => line.seq === seq;
    const send = () => {
      if (!newest()) return Promise.resolve({ replaced: true });
      return myVote
        ? voteForVenue(flockId, myVote.venue, myVote.place_id || null)
        : clearVenueVote(flockId);
    };
    const sync = line.tail ? line.tail.then(send) : send();
    line.tail = sync.then(() => {}, () => {});
    sync
      .finally(() => {
        line.open -= 1;
        if (line.open === 0) line.tail = null;
      })
      .then((data) => {
        if (data?.replaced) return;
        // What the server holds now, whichever tap this was.
        if (Array.isArray(data?.votes)) line.base = normalizeVotes(data.votes, meRef.current, line.base || []);
        if (!newest()) return;
        setFlocks(prev => prev.map(f => (
          f.id === flockId ? { ...f, votes: normalizeVotes(data?.votes, meRef.current, f.votes) } : f
        )));
        // Saved, and the tally read after it failed (routes/venues.js tallyAfterCommit
        // answers votes: null).
        if (data?.tallyUnavailable) loadFlockVotes(flockId);
        // The answer carries the whole tally. When the read on entry had
        // failed, the home screen still went by the list's older "has not
        // voted" and kept "Needs your vote" over a plan just voted on.
        else if (Array.isArray(data?.votes)) votesLoadedRef.current.add(flockId);
      })
      .catch((err) => {
        // A newer tap owns the tiles now, and its own answer will settle them.
        if (!newest()) return;
        const back = line.base;
        if (back) setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, votes: back } : f));
        hapticRefused(err, !!back);
        if (err?.sessionExpired) return;
        const lead = myVote ? "Your vote didn't save." : "Clearing your vote didn't save.";
        showToast(`${lead} ${userMessage(err, 'Try again.')}`, 'error');
      });
  }, [showToast, loadFlockVotes]);

  // This used to be a bare fetch() that read the token out of localStorage and
  // ended in `.catch(console.error)`, so every refusal — 403 (not the creator),
  // 404 (deleted flock), 400 — rendered as success and then reverted on the
  // next load with nothing said. Worse, it sent `venue_latitude: null` for any
  // venue with no coordinates, and express-validator's `.optional()` skips
  // `undefined` only: that 400'd the whole request, so confirming a venue with
  // no lat/lng or no rating could never save at all. saveFlockVenue() in the
  // api layer strips nullish keys instead of sending them, and routes the call
  // through request(), which owns auth, session expiry and honest error copy.
  const updateFlockVenue = useCallback((flockId, venue) => {
    const vName = venue.name;
    const vAddr = venue.addr || venue.formatted_address || '';
    const vId = venue.place_id || null;
    const vLat = venue.lat || venue.location?.latitude || null;
    const vLng = venue.lng || venue.location?.longitude || null;
    const vPhoto = venue.photo_url || null;
    const vRating = venue.stars || venue.rating || null;
    const vPriceLevel = venue.price_level || null;
    // What is on screen right now, so a refusal can put it back rather than
    // leaving the user looking at a venue the flock is not actually at.
    const before = flocksRef.current.find(f => f.id === flockId) || null;
    const previous = before && {
      venue: before.venue, venueAddress: before.venueAddress, venueId: before.venueId,
      venueLat: before.venueLat, venueLng: before.venueLng, venuePhoto: before.venuePhoto,
      venueRating: before.venueRating, venuePriceLevel: before.venuePriceLevel,
    };
    // Confirming in the same write. The vote panel's Confirm used to save the
    // venue and then call confirmFlockPlan for a second PUT.
    const confirming = venue.status === 'confirmed';
    const previousStatus = before ? before.status : null;
    const lockingIn = confirming && previousStatus !== 'confirmed' && previousStatus !== 'locked';
    if (lockingIn) {
      setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, status: 'confirmed' } : f));
      hapticLocked();
    }
    setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, venue: vName, venueAddress: vAddr, venueId: vId, venueLat: vLat, venueLng: vLng, venuePhoto: vPhoto, venueRating: vRating, venuePriceLevel: vPriceLevel } : f));
    // A flock that exists only in local state (no numeric id) has nothing to
    // save against; the optimistic write is the whole story.
    if (typeof flockId !== 'number') return Promise.resolve(true);
    return saveFlockVenue(flockId, { name: vName, addr: vAddr, place_id: vId, lat: vLat, lng: vLng, rating: vRating, photo_url: vPhoto, status: confirming ? 'confirmed' : undefined })
      .then((data) => {
        // Assigning the raw value would point an <img> at the frontend origin.
        const saved = data?.flock;
        if (!saved) return;
        setFlocks(prev => prev.map(f => f.id === flockId ? {
          ...f,
          venue: saved.venue_name ?? f.venue,
          venueAddress: saved.venue_address ?? f.venueAddress,
          venueId: saved.venue_id ?? f.venueId,
          venueLat: saved.venue_latitude ?? f.venueLat,
          venueLng: saved.venue_longitude ?? f.venueLng,
          venuePhoto: resolveVenuePhoto(saved.venue_photo_url) ?? f.venuePhoto,
          venueRating: saved.venue_rating ?? f.venueRating,
          status: saved.status === 'planning' ? 'voting' : (saved.status || f.status),
        } : f));
        if (confirming) showToast('Locked in. Everyone in the flock has been told.');
        return true;
      })
      .catch((err) => {
        if (previous) setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, ...previous, status: previousStatus || f.status } : f));
        // Only a lock-in that was on screen and has just been taken back.
        hapticRefused(err, lockingIn && !!previous);
        // A dead session already announced itself through api.js's own toast.
        if (!err?.sessionExpired) showToast(userMessage(err, confirming ? "Couldn't lock this in" : "Couldn't save that venue"), 'error');
        return false;
      });
  }, [showToast]);

  // Lock a plan in: planning -> confirmed.
  const confirmFlockPlan = useCallback((flockId) => {
    const before = flocksRef.current.find(f => f.id === flockId) || null;
    const previousStatus = before ? before.status : null;
    if (previousStatus === 'confirmed' || previousStatus === 'locked') return Promise.resolve(true);
    setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, status: 'confirmed' } : f));
    // The plan's biggest moment, felt as it lands on screen, on the same beat the status
    // changes.
    hapticLocked();
    if (typeof flockId !== 'number') return Promise.resolve(true);
    return setFlockStatus(flockId, 'confirmed')
      .then(() => {
        // The server pushes "It's happening!" to every other accepted member
        // after it answers, so this only has to speak to the person who tapped.
        showToast('Locked in. Everyone in the flock has been told.');
        return true;
      })
      .catch((err) => {
        if (previousStatus) setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, status: previousStatus } : f));
        hapticRefused(err, !!previousStatus);
        if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't lock this in"), 'error');
        return false;
      });
  }, [showToast]);

  // Open the "who showed up" sheet for a flock.
  const [rosterError, setRosterError] = useState(false);
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const retryRoster = useCallback(() => { setRosterError(false); setRosterAttempt(n => n + 1); }, []);
  const openAttendanceSheet = useCallback((flockId) => {
    const flock = flocksRef.current.find(f => f.id === flockId);
    if (!flock || String(flock.creatorId) !== String(meRef.current?.id)) return false;
    const accepted = (flock.members || []).filter(m => m.status === 'accepted');
    if (accepted.length === 0) return false;
    setAttendanceFlockId(flockId);
    setAttendanceMembers(accepted);
    // Seeded from the roster, not from true.
    const checks = {};
    accepted.forEach(m => { checks[m.id] = (m.attendance || 'unmarked') !== 'no_show'; });
    setAttendanceChecks(checks);
    setShowAttendanceModal(true);
    return true;
  }, []);

  // Mark a flock as completed (post-hangout).
  const markFlockCompleted = useCallback((flockId) => {
    const before = flocksRef.current.find(f => f.id === flockId) || null;
    const previousStatus = before ? before.status : null;
    setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, status: 'completed' } : f));
    if (typeof flockId !== 'number') return Promise.resolve();
    return setFlockStatus(flockId, 'completed')
      .then(async () => {
        if (openAttendanceSheet(flockId)) return;
        // No roster in memory (the read failed, or the screen never loaded one): fetch it
        // and try once more, so the night's attendance is not silently skipped.
        try {
          const data = await getFlock(flockId);
          const members = (data.members || []).map(m => ({ id: m.id, name: m.name, image: m.profile_image_url || null, status: m.status, reconfirmed: m.reconfirmed === true, attendance: m.attendance || 'unmarked' }));
          flocksRef.current = flocksRef.current.map(f => f.id === flockId ? { ...f, members } : f);
          setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, members } : f));
          if (openAttendanceSheet(flockId)) return;
        } catch (err) { /* said below */ }
        showToast('Marked done. Open the flock again to mark who showed up.');
      })
      .catch((err) => {
        if (previousStatus) setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, status: previousStatus } : f));
        if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't mark this done"), 'error');
      });
  }, [showToast, openAttendanceSheet]);

  // Call a live plan off: planning or confirmed -> cancelled.
  const cancelFlockPlan = useCallback((flockId) => (
    setFlockStatus(flockId, 'cancelled')
      .then(() => {
        setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, status: 'cancelled', reconfirm: null } : f));
        showToast('Plan cancelled. Everyone in the flock has been told.');
        return true;
      })
      .catch((err) => {
        if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't cancel this plan"), 'error');
        return false;
      })
  ), [showToast]);

  // Set or change a flock's time.
  const saveFlockEventTime = useCallback(async (flockId, isoString) => {
    const data = await setFlockEventTime(flockId, isoString);
    const saved = data?.flock?.event_time || isoString;
    const windowClosed = !!data?.flock && !data.flock.reconfirm_opened_at;
    setFlocks(prev => prev.map(f => {
      if (f.id !== flockId) return f;
      const moved = { ...f, eventTime: saved, time: formatEventTime(saved), momentum: f.momentum ? { ...f.momentum, hasTime: true } : f.momentum };
      if (!windowClosed) return moved;
      const unanswer = (rows) => (Array.isArray(rows)
        ? rows.map(r => (r && typeof r === 'object' && r.reconfirmed ? { ...r, reconfirmed: false } : r))
        : rows);
      return { ...moved, reconfirm: null, members: unanswer(f.members), guests: unanswer(f.guests) };
    }));
    return saved;
  }, []);

  // AI Response - powered by Gemini via backend
  const sendAiMessage = useCallback(async () => {
    if (aiSendingRef.current) return;
    const currentAiInput = aiInputValueRef.current;
    if (!currentAiInput.trim()) return;
    if (outOfChirpsRef.current) return;
    // Nothing goes to Gemini before the person has said yes.
    if (!birdieConsentedRef.current) return;
    aiSendingRef.current = true;
    const userMessage = currentAiInput.trim();
    const userEntry = { role: 'user', text: userMessage };
    const newMessages = [...withoutFailedTry(aiMessages, userMessage), userEntry];
    setAiMessages(newMessages);
    aiInputValueRef.current = '';
    // The ref has to come down with the state.
    aiInputHasTextRef.current = false;
    setAiInputHasText(false);
    if (aiInputRef.current) aiInputRef.current.value = '';
    setAiTyping(true);

    try {
      // Use app's existing location state (read fresh from ref to avoid stale closure)
      const ctx = birdieContextRef.current || {};
      const loc = ctx.userLocation;
      const location = loc ? { lat: loc.lat, lng: loc.lng } : null;
      // How old that position is, when it is a fix the device answered, so Birdie says
      // how far a venue is only from where the person actually is
      // (lib/birdieLocation.js).
      const locationAgeSec = birdieLocationAgeSec(location, deviceFixRef.current);

      // Snapshot of where the user is in the app right now — lets Birdie answer
      // questions like "is this place busy?" or "who's in this flock?"
      const currentContext = toAiWireContext(ctx);

      // Send the last AI_CHAT_MAX_MESSAGES turns, which is everything the server will
      // take.
      let outgoing = trimAiHistory(newMessages);
      const carded = toAiCarded(outgoing);
      if (carded.length > 0) currentContext.carded = carded;

      let response;
      try {
        response = await sendAiChat(toAiWireMessages(outgoing), location, currentContext, locationAgeSec);
      } catch (err) {
        // Exactly once, and only when the retry would actually send FEWER
        // messages than the attempt that just failed. A retry that resends the
        // same payload is a request that cannot succeed, and looping on it
        // would spend the daily meter on nothing.
        const serverMax = Number(err?.data?.maxMessages);
        if (err?.code !== 'CONVERSATION_TOO_LONG'
          || !Number.isInteger(serverMax) || serverMax < 1 || serverMax >= outgoing.length) throw err;
        outgoing = trimAiHistory(outgoing, serverMax);
        response = await sendAiChat(toAiWireMessages(outgoing), location, currentContext, locationAgeSec);
      }
      if (typeof response.remaining === 'number') {
        setAiRemaining(response.remaining);
        // The same timer the 429 below arms, from the reply that spent the
        // last chirp; any other reply clears it.
        setAiResetsAt(aiResetsAtFromReply(response));
      }
      setAiMessages(prev => [...prev, { role: 'assistant', text: response.text, venues: response.venues || [], navigate: response.navigate || null, flockDraft: response.flock_draft || null, voteStage: response.vote_stage || null }]);
    } catch (err) {
      if (err?.code === 'UPGRADE_REQUIRED') {
        // Free-tier daily meter hit — Birdie pitches Pro in character, then the paywall
        // sheet opens with the birdie-specific headline.
        const resetsAt = err?.data?.resetsAt || null;
        setAiResetsAt(resetsAt);
        const back = resetsAt ? `after ${localeTime(new Date(resetsAt), [], { hour: 'numeric', minute: '2-digit' })}` : 'tomorrow';
        // A REACT_APP_PURCHASES=off build sells nothing, so it states the limit and when
        // it lifts, and opens no sheet.
        const limitText = (process.env.REACT_APP_PURCHASES !== 'off')
          ? `that's my 10 free chirps for today. Flock Pro bumps me to 150 a day, or catch me ${back}.`
          : `You've reached today's limit. Try again ${back}.`;
        setAiMessages(prev => [...prev, { role: 'assistant', error: true, text: limitText }]);
        setAiRemaining(0);
        if ((process.env.REACT_APP_PURCHASES !== 'off')) setPaywallTrigger('birdie');
      } else if (err?.code === 'BIRDIE_CONSENT_REQUIRED') {
        // Take the question back out of the thread, put it back in the box, and let the
        // panel ask; after Allow it is one tap to resend.
        setAiMessages(prev => prev.filter(m => m !== userEntry));
        aiInputValueRef.current = userMessage;
        aiInputHasTextRef.current = true;
        setAiInputHasText(true);
        if (aiInputRef.current) aiInputRef.current.value = userMessage;
        if (onUserPatch) onUserPatch({ birdie_ai_consent_at: null });
      } else if (err?.code === 'CONVERSATION_TOO_LONG') {
        // Reaching here means the retry above could not make the payload any
        // smaller, so trimming is not the answer and saying "try again" would
        // be a suggestion that cannot work. New chat is a real button in the
        // header, two inches from this sentence.
        setAiMessages(prev => [...prev, { role: 'assistant', error: true, text: "this thread got long for me. tap New chat up top and ask me that again." }]);
      } else {
        const serverSaid = birdieRefusalText(err);
        const failed = { role: 'assistant', error: true, text: serverSaid || 'hmm gimme a sec, hit me again' };
        // Only over an empty box: the person may already be typing the next
        // thing. A refusal written for them ("type something first") is not
        // one to send again.
        const mayRetry = !serverSaid || err?.status === 429;
        if (mayRetry) failed.retryOf = userMessage;
        setAiMessages(prev => [...prev, failed]);
        if (mayRetry && !aiInputValueRef.current) {
          aiInputValueRef.current = userMessage;
          aiInputHasTextRef.current = true;
          setAiInputHasText(true);
          if (aiInputRef.current) aiInputRef.current.value = userMessage;
        }
      }
    } finally {
      aiSendingRef.current = false;
      setAiTyping(false);
      // Back to the box only while a sheet is open.
      const modeNow = aiChatModeRef.current;
      if (aiInputRef.current && (modeNow === 'panel' || modeNow === 'fullscreen')) aiInputRef.current.focus();
    }
  }, [aiMessages]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every control that puts words in Birdie's box goes through here.
  const fillAiInput = useCallback((text, { send = false } = {}) => {
    const value = typeof text === 'string' ? text : '';
    aiInputValueRef.current = value;
    aiInputHasTextRef.current = !!value;
    setAiInputHasText(!!value);
    if (aiInputRef.current) aiInputRef.current.value = value;
    if (send && !aiSendingRef.current) {
      setTimeout(() => sendAiMessage(), 50);
      return;
    }
    aiInputRef.current?.focus();
  }, [sendAiMessage]);

  // Clear the thread and start over.
  const startNewAiChat = useCallback(() => {
    if (aiSendingRef.current) return;
    setAiMessages([]);
    aiInputValueRef.current = '';
    aiInputHasTextRef.current = false;
    setAiInputHasText(false);
    if (aiInputRef.current) {
      aiInputRef.current.value = '';
      aiInputRef.current.focus();
    }
  }, []);

  // Keep Birdie's context ref fresh — sendAiMessage's useCallback closure
  // would otherwise capture stale screen/flock/venue values.
  useEffect(() => {
    // Only while they are on it.
    const onFlock = currentScreen === 'chatDetail' || currentScreen === 'detail';
    const flock = onFlock ? (flocks.find(f => f.id === selectedFlockId) || null) : null;
    birdieContextRef.current = {
      currentScreen,
      currentTab,
      userLocation,
      flock,
      activeVenue,
    };
  }, [currentScreen, currentTab, userLocation, selectedFlockId, flocks, activeVenue]);

  // The counter stays here, handed over as a prop, so that what the reader has already
  // seen survives closing and reopening Birdie.
  const aiMsgCountRef = useRef(0);

  // No `|| flocks[0]` fallback here either (see getSelectedFlock).
  const selectedFlock = useMemo(
    () => flocks.find(f => f.id === selectedFlockId),
    [flocks, selectedFlockId]
  );
  // Shared budget-filtered venue list — used in search results overlay and share-to-chat modal.
  // Placed high so unrelated state changes (typing) don't recompute.
  const budgetMaxPL = useMemo(
    () => (budgetStatus?.isReady && budgetStatus?.ceiling ? getMaxPriceLevel(budgetStatus.ceiling) : 4),
    [budgetStatus, getMaxPriceLevel]
  );
  const budgetFilteredVenues = useMemo(
    () => allVenues.filter(v => !v.price_level || v.price_level <= budgetMaxPL),
    [allVenues, budgetMaxPL]
  );
  // Keyed on the LAST message, not on how many there are.

  // Writing through to localStorage in the same place keeps the stored copy and the ref
  // from ever disagreeing.
  const [docVisible, setDocVisible] = useState(() => (
    typeof document === 'undefined' || document.visibilityState === 'visible'
  ));
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVis = () => setDocVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // an hour after it, an event leaving Live Events as it starts, "set 3 min ago", the
  // calendar's today, a check-in window opening.
  const [, setClockMinute] = useState(0);
  useEffect(() => {
    if (!docVisible) return undefined;
    let timer = null;
    const arm = () => {
      timer = setTimeout(() => {
        setClockMinute(Math.floor(Date.now() / 60000));
        arm();
      }, 60000 - (Date.now() % 60000) + 50);
    };
    arm();
    return () => clearTimeout(timer);
  }, [docVisible]);

  const readPutRef = useRef('');
  useEffect(() => {
    if (currentScreen !== 'chatDetail' || !selectedFlockId || !docVisible) return;
    const newest = newestFromOthers(selectedFlock?.messages);
    if (newest === null) return;
    const seen = flockSeenRef.current || {};
    if ((seen[selectedFlockId] || 0) < newest) {
      const next = { ...seen, [selectedFlockId]: newest };
      flockSeenRef.current = next;
      try { localStorage.setItem('flock_chat_seen', JSON.stringify(next)); } catch {}
    }
    const key = `${selectedFlockId}:${newest}`;
    if (readPutRef.current !== key) {
      readPutRef.current = key;
      // Best effort, same contract as markDmRead: a failed mark is a stale badge on the
      // next load, not a lost message.
      markFlockRead(selectedFlockId, newest).catch(() => {
        if (readPutRef.current === key) readPutRef.current = '';
      });
    }
  }, [currentScreen, selectedFlockId, selectedFlock?.messages, docVisible]);

  // The row badge clears the moment the chat is open, exactly like a DM row.
  // The cursor PUT above is what keeps it cleared across reloads.
  useEffect(() => {
    // Same visibility gate as the cursor PUT above, for the same reason: a
    // hidden tab is not reading anything.
    if (currentScreen !== 'chatDetail' || !selectedFlockId || !docVisible) return;
    setFlocks(prev => {
      const fi = prev.findIndex(f => f.id === selectedFlockId && (f.unread || 0) !== 0);
      if (fi === -1) return prev;
      const next = [...prev];
      next[fi] = { ...next[fi], unread: 0 };
      return next;
    });
  }, [currentScreen, selectedFlockId, selectedFlock?.messages, selectedFlock?.unread, docVisible]);

  // The receipt that names a person (migration 065)
  const openPutRef = useRef('');
  useEffect(() => {
    if (currentScreen !== 'chatDetail' || !selectedFlockId || !docVisible) return;
    const newest = newestFromOthers(selectedFlock?.messages);
    if (newest === null) return;
    const key = `${selectedFlockId}:${newest}`;
    if (openPutRef.current === key) return;
    openPutRef.current = key;
    if (sendFlockOpen(selectedFlockId, newest)) return;
    markFlockOpened(selectedFlockId, newest).catch(() => {
      if (openPutRef.current === key) openPutRef.current = '';
    });
  }, [currentScreen, selectedFlockId, selectedFlock?.messages, docVisible]);

  // Load suggested users when opening Create screen
  useEffect(() => {
    if (currentScreen === 'create') loadSuggestedUsers();
    if (currentScreen === 'addFriends') loadAddFriendsData();
  }, [currentScreen, loadSuggestedUsers, loadAddFriendsData]);

  // One effect rather than a call at each of the twelve navigations, because the twelfth
  // is the one somebody forgets.
  useEffect(() => {
    trackScreenView(currentScreen);
  }, [currentScreen]);

  const [messagesLoading, setMessagesLoading] = useState(false);
  // Screen entry sets it; the reconnect catch-up does not, because that runs under a
  // thread the user is already reading and must not replace it with a skeleton.
  const [dmMessagesLoading, setDmMessagesLoading] = useState(false);

  /* A THREAD NOBODY COULD READ IS NOT AN EMPTY THREAD. Both history loaders
     caught a refused read, released the catch-up throttle and set nothing
     else, so the screen fell through to its empty state: "Nothing here yet.
  */
  const [messagesError, setMessagesError] = useState('');
  const [dmMessagesError, setDmMessagesError] = useState('');
  const prevFlockIdRef = useRef(null);
  const newlyCreatedFlockRef = useRef(null);

  // Shared by the X and by the Turn on button on the notifications row in a flock chat.
  const dismissNotifAsk = useCallback(() => {
    setNotifAskDismissed(true);
    try { localStorage.setItem('flock_notif_ask_dismissed', 'true'); } catch (err) { /* private mode */ }
  }, []);
  const sharingLocationRef = useRef(sharingLocationForFlock);
  sharingLocationRef.current = sharingLocationForFlock;
  // One flock's roster, guests and momentum, refetched.
  const refreshFlockRoster = useCallback(async (flockId) => {
    if (!flockId) return;
    try {
      const data = await getFlock(flockId);
      const accepted = (data.members || []).filter(m => m.status === 'accepted');
      const members = accepted
        .filter(m => !blockedIdsRef.current.has(String(m.id)))
        // Attendance is what the banner reads. AttendanceModal writes it back
        // onto these rows when a sheet is saved, precisely so "Who showed up?"
        .map(m => ({
          id: m.id,
          name: m.name,
          image: m.profile_image_url || null,
          status: m.status || 'accepted',
          attendance: m.attendance || 'unmarked',
          reconfirmed: m.reconfirmed === true,
        }));
      // The headcount has to come down with the faces.
      const hidden = Math.max(0, (data.flock?.member_count ?? accepted.length) - members.length);
      // Guests RSVP from the public share link and have no account.
      const guests = (data.guests || []).map(g => ({
        id: g.id, guestId: guestRsvpId(g), name: g.name, status: g.status, isGuest: true, reconfirmed: g.reconfirmed === true,
      }));
      const eventTime = data.flock?.event_time || null;
      setFlocks(prev => prev.map(f => f.id === flockId
        ? {
            ...f,
            members,
            guests,
            // Everyone the server listed, whatever they answered, for the plan screen's
            // "Going (3 of 5)".
            askedIds: askedMemberIds(data.members, blockedIdsRef.current),
            memberCount: Math.max(0, (data.momentum?.accepted ?? accepted.length) - hidden),
            hiddenAccepted: hidden,
            // The bill divides by the server's accepted roster, blocks included, so this
            // is the count BEFORE the strip above.
            billableCount: data.flock?.billable_count ?? data.flock?.member_count ?? accepted.length,
            momentum: data.momentum || null,
            // The night-of window while one is open: { open, deadline, count,
            // total, me }. Null for a plan that is not being asked.
            reconfirm: data.reconfirm || null,
            eventTime: eventTime || f.eventTime || null,
          }
        : f));
    } catch { /* keep the roster already on screen */ }
  }, []);

  // Stamped at the START of a fetch, so the reconnect catch-up below cannot fire a second
  // read on top of one that is still in flight.
  const historyReadAtRef = useRef({});

  // THE NEWEST READ OF EACH CONVERSATION, by number, on the same keys. Two
  // reads of one thread can answer in either order, and the older answer used
  // to win whenever it landed last: it replaced the pins and the page with how
  // they stood before whatever the newer read already knew about. The re-read
  // a block starts is the usual newer one, so a slow read from before the
  // block brought the blocked person's pinned and quoted words back. An answer
  // a later read has overtaken now changes nothing.
  const historyReadSeqRef = useRef({});

  const socketDropsRef = useRef(0);
  const historyCurrentRef = useRef({});
  const historyIsCurrent = useCallback((key) => (
    historyCurrentRef.current[key] === socketDropsRef.current && !!getSocket()?.connected
  ), []);

  // Written through noteRetraction; a ref, so no hook has to list it as a dependency.
  const retractionsRef = useRef({ seq: 0, log: [] });

  // One flock-chat history read, shared by screen entry and the reconnect
  // catch-up so the two cannot drift in how they merge.
  const loadFlockMessages = useCallback((flockId, { showSpinner = false, keepOlder = false, anchor = null } = {}) => {
    historyReadAtRef.current[`flock:${flockId}`] = Date.now();
    // This read's place in line (historyReadSeqRef). Once a later read of the
    // same chat has started, this answer, success or failure, changes nothing.
    const turn = (historyReadSeqRef.current[`flock:${flockId}`] || 0) + 1;
    historyReadSeqRef.current[`flock:${flockId}`] = turn;
    const overtaken = () => historyReadSeqRef.current[`flock:${flockId}`] !== turn;
    const since = retractionsRef.current.seq;
    const held = heldServerIds((flocksRef.current.find(f => f.id === flockId) || {}).messages);
    const reach = anchor || held;
    // This read owns the flags from here (see historyReadSeqRef).
    const spin = showSpinner ? `flock:${flockId}#${turn}` : null;
    if (spin) { historyReadSeqRef.current['spinner:flock'] = spin; setMessagesLoading(true); }
    historyReadSeqRef.current['last:flock'] = `flock:${flockId}`;
    setMessagesError('');
    // Whether this read can leave the plan current (historyCurrentRef): only
    // if the socket is up as it goes out, so what arrives after it comes live.
    const drops = getSocket()?.connected ? socketDropsRef.current : null;
    return getMessages(flockId)
      .then((data) => {
        if (overtaken()) return;
        const msgs = (data.messages || []).map(m => mapFlockRow(m, meRef.current?.id));
        const drop = retractedSince(retractionsRef.current.log, since, 'flock');
        // Another member's identical line is not yours landing, and neither is an older
        // one of yours.
        const stored = readFailedFlockMessages(flockId);
        const onScreen = ((flocksRef.current.find(f => f.id === flockId) || {}).messages || [])
          .filter(m => !m.pending && !m.failed && isServerId(m.id)).map(m => m.id);
        const landed = landedSends(stored, msgs, onScreen);
        const failed = stored.filter(fm => !landed.has(fm));
        writeFailedFlockMessages(flockId, failed);
        // A keepOlder read whose full page reaches none of `reach` truncates the same way
        // (mergeHistory, point 3), so the rows it skipped are one "Load earlier" away.
        if (!keepOlder || pageAgainstHeld(msgs, reach) === 'gap') {
          setFlockAtTop(t => {
            if (!t[flockId]) return t;
            const next = { ...t };
            delete next[flockId];
            return next;
          });
        }
        // The roster behind "Opened by 3" (migration 065).
        const readers = Array.isArray(data.readers) ? data.readers : [];
        const gone = retractedIdsIn(msgs, drop);
        if (Array.isArray(data.pins)) data.pins = dropRetractedPins(data.pins, gone, drop);
        const pins = Array.isArray(data.pins) ? data.pins : [];
        setFlocks(prev => prev.map(f => {
          if (f.id !== flockId) return f;
          const have = new Set((f.messages || []).map(m => m.id));
          const localWithFailed = [...(f.messages || []), ...failed.filter(fm => !have.has(fm.id))];
          return { ...f, messages: mergeHistory(localWithFailed, msgs, { keepOlder, drop, held, reach }), readers: liftReaders(readers, f.readers), pins };
        }));
        if (drops === null) delete historyCurrentRef.current[`flock:${flockId}`];
        else historyCurrentRef.current[`flock:${flockId}`] = drops;
        // The open half is the effect further down, and it asks whether a person is
        // actually looking.
        const newestHere = msgs.reduce((best, m) => (isServerId(m.id) && m.id > best ? m.id : best), 0);
        if (newestHere > 0) sendFlockAck(flockId, newestHere);
      })
      .catch((err) => {
        // Overtaken: the later read owns the throttle stamp and the error line.
        if (overtaken()) return;
        // A failed read must not look like a successful one to the throttle,
        // or a reconnect into a still-broken backend would be rate-limited
        // out of the retry it actually needs.
        historyReadAtRef.current[`flock:${flockId}`] = 0;
        // And it must not look like an empty one to the reader either, as
        // long as the reader is still on this conversation.
        if (historyReadSeqRef.current['last:flock'] === `flock:${flockId}`) {
          setMessagesError(userMessage(err, 'This conversation did not load.'));
        }
      })
      .finally(() => { if (spin && historyReadSeqRef.current['spinner:flock'] === spin) setMessagesLoading(false); });
  }, []);

  // One plan per list read, only when the browser is idle, and never on a metered
  // connection or while the app is hidden.
  const prefetchUnreadThread = useCallback((order) => {
    if (onMeteredConnection()) return;
    const go = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      // Chosen at idle time, from the list as it stands then: a plan opened
      // or read since the list landed is no longer a candidate.
      const held = flocksRef.current || [];
      const target = (order || [])
        .map((id) => held.find((f) => f.id === id))
        .find((f) => f && f.memberStatus === 'accepted' && (f.unread || 0) > 0 && !(f.messages && f.messages.length));
      if (!target) return;
      const key = `flock:${target.id}`;
      // A read of this plan is already out or has landed (the person opened
      // it meanwhile), and that read is the one that counts.
      if (historyReadAtRef.current[key]) return;
      historyReadAtRef.current[key] = Date.now();
      const turn = (historyReadSeqRef.current[key] || 0) + 1;
      historyReadSeqRef.current[key] = turn;
      const overtaken = () => historyReadSeqRef.current[key] !== turn;
      const since = retractionsRef.current.seq;
      getMessages(target.id)
        .then((data) => {
          if (overtaken()) return;
          const msgs = (data.messages || []).map((m) => mapFlockRow(m, meRef.current?.id));
          const drop = retractedSince(retractionsRef.current.log, since, 'flock');
          const gone = retractedIdsIn(msgs, drop);
          const pins = Array.isArray(data.pins) ? dropRetractedPins(data.pins, gone, drop) : [];
          const readers = Array.isArray(data.readers) ? data.readers : [];
          setFlocks((prev) => prev.map((f) => (f.id !== target.id ? f
            : { ...f, messages: mergeHistory(f.messages || [], msgs, { drop }), readers: liftReaders(readers, f.readers), pins })));
        })
        .catch(() => {
          // A miss costs the skeleton on open, which is where this started,
          // and must not count as a read to the catch-up throttle.
          if (!overtaken()) historyReadAtRef.current[key] = 0;
        });
    };
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(go, { timeout: 4000 });
    } else {
      setTimeout(go, 1500);
    }
  }, []);
  prefetchUnreadRef.current = prefetchUnreadThread;

  // The DM twin of loadFlockMessages, for the same two callers.
  const loadDmMessages = useCallback((userId, { keepOlder = false, showSkeleton = false, anchor = null } = {}) => {
    historyReadAtRef.current[`dm:${userId}`] = Date.now();
    // The flock twin's place in line: an answer a later read of this thread
    // has overtaken changes nothing, a stale "blocked" included.
    const turn = (historyReadSeqRef.current[`dm:${userId}`] || 0) + 1;
    historyReadSeqRef.current[`dm:${userId}`] = turn;
    const overtaken = () => historyReadSeqRef.current[`dm:${userId}`] !== turn;
    const since = retractionsRef.current.seq;
    // The flock twin's `held` and `reach`, for the same two rules.
    const held = heldServerIds((directMessagesRef.current.find(d => d.userId === userId) || {}).messages);
    const reach = anchor || held;
    // The flock twin's flag ownership (see historyReadSeqRef).
    const spin = showSkeleton ? `dm:${userId}#${turn}` : null;
    if (spin) { historyReadSeqRef.current['spinner:dm'] = spin; setDmMessagesLoading(true); }
    historyReadSeqRef.current['last:dm'] = `dm:${userId}`;
    setDmMessagesError('');
    // Whether this read can leave the thread current (historyCurrentRef): only
    // if the socket is up as it goes out, so what arrives after it comes live.
    const drops = getSocket()?.connected ? socketDropsRef.current : null;
    return getDMs(userId)
      .then((data) => {
        if (overtaken()) return;
        // A block in either direction.
        if (data.blocked) {
          setDmBlocked(prev => (prev[String(userId)] ? prev : { ...prev, [String(userId)]: true }));
          setDirectMessages(prev => prev.map(d => (d.userId === userId
            ? { ...d, messages: [], unread: 0 }
            : d)));
          return;
        }
        const drop = retractedSince(retractionsRef.current.log, since, 'dm');
        if (drop && drop.senders.has(String(userId))) return;
        setDmBlocked(prev => {
          if (!prev[String(userId)]) return prev;
          const next = { ...prev };
          delete next[String(userId)];
          return next;
        });
        const msgs = (data.messages || []).map(m => mapDmRow(m, meRef.current?.id));
        if (!keepOlder || pageAgainstHeld(msgs, reach) === 'gap') {
          setDmAtTop(t => {
            if (!t[userId]) return t;
            const next = { ...t };
            delete next[userId];
            return next;
          });
        }
        setDirectMessages(prev => {
          // The row is made here from the thread itself; the list read that lands after
          // keeps these messages and fills in the rest.
          if (!prev.some(d => d.userId === userId)) {
            const me = meRef.current?.id;
            const fromThem = (data.messages || []).find(m => String(m.sender_id) !== String(me));
            const last = (data.messages || [])[(data.messages || []).length - 1];
            return [...prev, {
              userId,
              name: fromThem?.sender_name || 'Unknown',
              image: fromThem?.sender_image || null,
              messages: dropRetracted(msgs, drop),
              lastMessage: last?.message_text || '',
              lastMessageTime: last?.created_at || null,
              lastMessageIsYou: last ? String(last.sender_id) === String(me) : false,
              unread: 0,
            }];
          }
          return prev.map(d => d.userId === userId
            ? { ...d, messages: mergeHistory(d.messages, msgs, { keepOlder, drop, held, reach }), unread: 0 }
            : d);
        });
        if (drops === null) delete historyCurrentRef.current[`dm:${userId}`];
        else historyCurrentRef.current[`dm:${userId}`] = drops;
        // The DM half of the delivery receipt, and the flock twin's comment above applies
        // word for word: delivered, never opened.
        sendDmAck(userId);
      })
      .catch((err) => {
        if (overtaken()) return;
        historyReadAtRef.current[`dm:${userId}`] = 0;
        if (historyReadSeqRef.current['last:dm'] === `dm:${userId}`) {
          setDmMessagesError(userMessage(err, 'This conversation did not load.'));
        }
      })
      .finally(() => { if (spin && historyReadSeqRef.current['spinner:dm'] === spin) setDmMessagesLoading(false); });
  }, []);

  /* The Try again behind a failed history read, one per surface.
  */
  const reloadFlockMessages = useCallback(
    () => { if (selectedFlockId) loadFlockMessages(selectedFlockId, { showSpinner: true }); },
    [loadFlockMessages, selectedFlockId],
  );
  const reloadDmMessages = useCallback(
    () => { if (selectedDmId) loadDmMessages(selectedDmId, { showSkeleton: true }); },
    [loadDmMessages, selectedDmId],
  );

  // ── Scrollback ──────────────────────────────────────────────────────────
  // Both message routes take a `before` message-id cursor and have taken one
  // for rounds. Nothing sent it, so every conversation in this app was the
  // newest 50 messages and a hard floor: a thread with three hundred messages
  // in it had two hundred and fifty that no screen could reach, and the only
  // thing that moved the floor was sending more messages, which pushed the
  // oldest reachable one further out of view. These are the two readers that
  // walk backwards.
  const [olderLoading, setOlderLoading] = useState(false);
  const [dmAtTop, setDmAtTop] = useState({});
  const [flockAtTop, setFlockAtTop] = useState({});

  // The screen already holds the message list it is rendering, so it can name the cursor.
  const loadOlderDms = useCallback((userId, cursor) => {
    if (!isServerId(cursor)) return;
    setOlderLoading(true);
    // See loadOlderFlockMessages: a page older than a retraction drops it.
    const since = retractionsRef.current.seq;
    getDMs(userId, { before: cursor })
      .then((data) => {
        const rows = data.messages || [];
        const drop = retractedSince(retractionsRef.current.log, since, 'dm');
        // Nothing at all from a thread whose other side was blocked since.
        if (drop && drop.senders.has(String(userId))) return;
        const older = dropRetracted(rows.map(m => mapDmRow(m, meRef.current?.id)), drop);
        if (rows.length < DM_PAGE_SIZE) setDmAtTop(t => ({ ...t, [userId]: true }));
        setDirectMessages(cur => cur.map(d => (d.userId === userId
          ? { ...d, messages: prependOlder(d.messages, older) }
          : d)));
      })
      .catch((err) => showToast(userMessage(err, "Couldn't load earlier messages. Try again."), 'error'))
      .finally(() => setOlderLoading(false));
  }, [showToast]);

  const loadOlderFlockMessages = useCallback((flockId, cursor) => {
    if (!isServerId(cursor)) return;
    setOlderLoading(true);
    // Same rule as the entry read: an older page that went out before an
    // unsend or a block does not get to bring those rows back.
    const since = retractionsRef.current.seq;
    getMessages(flockId, { before: cursor })
      .then((data) => {
        const rows = data.messages || [];
        const older = dropRetracted(rows.map(m => mapFlockRow(m, meRef.current?.id)),
          retractedSince(retractionsRef.current.log, since, 'flock'));
        if (rows.length < DM_PAGE_SIZE) setFlockAtTop(t => ({ ...t, [flockId]: true }));
        setFlocks(cur => cur.map(f => (f.id === flockId
          ? { ...f, messages: prependOlder(f.messages, older) }
          : f)));
      })
      .catch((err) => showToast(userMessage(err, "Couldn't load earlier messages. Try again."), 'error'))
      .finally(() => setOlderLoading(false));
  }, [showToast]);

  // The money state of an open chat: the budget, and the bill when there could be one.
  const [moneyError, setMoneyError] = useState('');
  const moneyStateSeqRef = useRef(0);
  const loadMoneyState = useCallback((flockId) => {
    // Same guard openVenueDetail uses on its own async result.
    const seq = ++moneyStateSeqRef.current;
    const current = () => seq === moneyStateSeqRef.current;
    setMoneyError('');
    getBudgetStatus(flockId)
      .then(data => { if (!current()) return; if (data.budgetEnabled) setBudgetStatus(data); else setBudgetStatus(null); })
      .catch((err) => {
        if (!current()) return;
        setBudgetStatus(null);
        if (err?.status !== 404) setMoneyError(userMessage(err, 'The money side of this plan did not load.'));
      });
    /* The leave route then refused everyone it named with "settle your share first", and
       nothing on screen could. */
    setBillSplit(prev => (prev && String(prev.flockId) !== String(flockId) ? null : prev));
    getBillSplit(flockId)
      .then(data => { if (current()) setBillSplit(data.bill); })
      .catch((err) => {
        if (!current()) return;
        setBillSplit(null);
        if (err?.status !== 404) setMoneyError(userMessage(err, 'The money side of this plan did not load.'));
      });
  }, []);

  /* The Try again behind a failed money read. Same reason as
     reloadFlockMessages: the prop bag binds names, so the id closes over
     here, and it sits below loadMoneyState because it names it in a
     dependency array. */
  const reloadMoneyState = useCallback(
    () => { if (selectedFlockId) loadMoneyState(selectedFlockId); },
    [loadMoneyState, selectedFlockId],
  );

  // A notification tap on a cold start opens a plan before GET /api/flocks
  // has answered: the flock branch of the push router sets the screen at once
  // (only an invite waits for the lists). The plan's own reads then race the
  // list, and every one of them writes into the plan's row with a map over the
  // rows held. A map over an empty list does nothing, so whichever answered
  // first was thrown away. The row then arrived from the list with no
  // messages, no roster and no votes, and nothing read again: the chat said
  // "Nothing here yet" over a live conversation, the vote nudge said nobody
  // had picked a place, and the plan screen said "Loading members..." for
  // good. The DM twin builds a missing row itself (loadDmMessages). A plan's
  // row carries too much that only the list knows for that, so a read that
  // found no row to land in is noted here, by plan and by read, and run again
  // the moment the row is there.
  const rowlessReadsRef = useRef(new Map());
  const noteRowlessRead = useCallback((flockId, read) => {
    if (flocksRef.current.some(f => f.id === flockId)) return;
    const reads = rowlessReadsRef.current.get(flockId) || new Set();
    reads.add(read);
    rowlessReadsRef.current.set(flockId, reads);
    // A tally with no row to land in was not read, whatever loadFlockVotes
    // recorded on its way through, so the nudge waits for the real one.
    if (read === 'votes') votesLoadedRef.current.delete(flockId);
  }, []);
  // Only for the plan still on screen. The row can land after the person has
  // moved to another plan, and the history read's spinner and error line are
  // the chat screen's, not the plan's, so a late row flashed a skeleton over
  // a different chat; the retry count re-runs the plan screen's read for
  // whatever plan it shows. A plan that has been left needs nothing here: the
  // screen that opens it next reads all of it on the way in.
  const rereadRowlessFlock = useCallback((flockId) => {
    const reads = rowlessReadsRef.current.get(flockId);
    if (!reads) return;
    rowlessReadsRef.current.delete(flockId);
    if (selectedFlockId !== flockId) return;
    const inChat = currentScreen === 'chatDetail';
    const onPlan = currentScreen === 'detail';
    if (!inChat && !onPlan) return;
    if (reads.has('roster')) refreshFlockRoster(flockId);
    if (reads.has('votes')) loadFlockVotes(flockId);
    if (inChat && reads.has('messages')) loadFlockMessages(flockId, { showSpinner: true });
    // The plan screen's read is its effect below, which its retry count runs
    // again.
    if (onPlan && reads.has('plan')) setRosterAttempt(n => n + 1);
  }, [refreshFlockRoster, loadFlockVotes, loadFlockMessages, selectedFlockId, currentScreen]);
  // Checked whenever the list changes, which is when a row can arrive.
  React.useLayoutEffect(() => {
    if (rowlessReadsRef.current.size === 0) return;
    for (const flockId of [...rowlessReadsRef.current.keys()]) {
      if (flocks.some(f => f.id === flockId)) rereadRowlessFlock(flockId);
    }
  }, [flocks, rereadRowlessFlock]);

  useEffect(() => {
    if (currentScreen === 'chatDetail' && selectedFlockId) {
      // Leave previous room — unless a live location share is still running in it.
      if (prevFlockIdRef.current && prevFlockIdRef.current !== selectedFlockId
          && sharingLocationRef.current !== prevFlockIdRef.current) {
        leaveFlock(prevFlockIdRef.current);
      }
      prevFlockIdRef.current = selectedFlockId;

      // Join socket room
      joinFlock(selectedFlockId);

      // The three reads below write into this plan's row.
      const enteredId = selectedFlockId;

      // Fetch flock members + momentum
      refreshFlockRoster(enteredId).then(() => noteRowlessRead(enteredId, 'roster'));

      // Votes already cast (members + guests), so the panel isn't blank
      loadFlockVotes(enteredId).then(() => noteRowlessRead(enteredId, 'votes'));

      // Skip message fetch for just-created flocks (we already have the messages locally)
      if (newlyCreatedFlockRef.current === selectedFlockId) {
        newlyCreatedFlockRef.current = null;
      } else {
        // Fetch message history via HTTP
        loadFlockMessages(enteredId, { showSpinner: true }).then(() => noteRowlessRead(enteredId, 'messages'));
      }
      // Load budget status and bill split
      loadMoneyState(selectedFlockId);

    } else if (currentScreen !== 'chatDetail' && prevFlockIdRef.current) {
      // Don't leave socket room if actively sharing location (need to keep receiving updates)
      if (!sharingLocationRef.current || sharingLocationRef.current !== prevFlockIdRef.current) {
        leaveFlock(prevFlockIdRef.current);
      }
      prevFlockIdRef.current = null;
      // Retire any money read still in flight for the chat being left.
      moneyStateSeqRef.current += 1;
      setBudgetStatus(null);
      setBillSplit(null);
      setShowChatPool(false);
      setShowCreateBill(false);
    }
  }, [currentScreen, selectedFlockId, loadFlockVotes, refreshFlockRoster, loadFlockMessages, loadMoneyState, noteRowlessRead]);

  // Liveness is sampled, not subscribed to. socket.io's 'connect' fires on the
  // instance, and binding to whatever getSocket() returns is precisely the
  // coupling socket.js's registry exists to remove — the instance is replaced
  // on a token swap, a fatal-auth teardown or a session expiry, and a listener
  // welded to the old one goes quiet for good. Reading `.connected` on a timer
  // is instance-agnostic and costs a boolean. The price is that a drop shorter
  // than one sample is never seen; that is the deliberate trade, and the socket
  // reconnect itself takes longer than a sample in every real case.
  const socketAliveRef = useRef(null); // null until the first sample
  const [reconnectTick, setReconnectTick] = useState(0);
  // References to state the app already holds, not copies.
  const heldWhileUpRef = useRef(null);
  const catchUpOwedRef = useRef(false);
  useEffect(() => {
    const id = setInterval(() => {
      const live = !!getSocket()?.connected;
      if (live && socketAliveRef.current !== false && !catchUpOwedRef.current) {
        heldWhileUpRef.current = { flocks: flocksRef.current, dms: directMessagesRef.current };
      }
      if (socketAliveRef.current === live) return;
      const firstSample = socketAliveRef.current === null;
      socketAliveRef.current = live;
      // A drop the disconnect event did not report still ends every thread's
      // claim to be current (historyCurrentRef).
      if (!live) socketDropsRef.current += 1;
      // A first connect is not a RE-connect: the screen that needs history
      // fetches its own on entry.
      if (live && !firstSample) {
        catchUpOwedRef.current = true;
        setReconnectTick(n => n + 1);
      }
    }, SOCKET_SAMPLE_MS);
    const offDisconnect = onSocketDisconnect(() => { socketAliveRef.current = false; socketDropsRef.current += 1; });
    return () => { clearInterval(id); offDisconnect(); };
  }, []);

  // What a catch-up would target, read at fire time rather than closed over.
  const catchUpTargetRef = useRef(null);
  catchUpTargetRef.current = { screen: currentScreen, flockId: selectedFlockId, dmId: selectedDmId };
  const catchUpTimerRef = useRef(null);
  const catchUpPendingRef = useRef(false);
  const runCatchUpRef = useRef(null);
  // readDmVenueSlots is declared further down, with the DM's own effects.
  const readDmVenueSlotsRef = useRef(null);

  // `force` skips the minimum gap, for the one caller that has to: the return to the
  // foreground with the socket gone (the visibility handler below says why).
  const runCatchUp = useCallback(({ force = false } = {}) => {
    // Nobody is looking. Hold the intent and flush it when they are, rather
    // than either spending the request or losing the gap.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      catchUpPendingRef.current = true;
      return;
    }
    catchUpPendingRef.current = false;
    const { screen, flockId, dmId } = catchUpTargetRef.current || {};
    let key = null;
    let read = null;
    if (screen === 'chatDetail' && typeof flockId === 'number') {
      key = `flock:${flockId}`;
      // Votes, joins and leaves are socket-only with no replay, so a pocketed
      // phone came back to the tally and roster from before.
      read = (anchor) => { loadFlockMessages(flockId, { keepOlder: true, anchor }); loadMoneyState(flockId); loadFlockVotes(flockId); refreshFlockRoster(flockId); };
    } else if (screen === 'dmDetail' && dmId) {
      key = `dm:${dmId}`;
      read = (anchor) => { loadDmMessages(dmId, { keepOlder: true, anchor }); readDmVenueSlotsRef.current?.(dmId); };
    } else if (screen === 'detail' && typeof flockId === 'number') {
      // The screen's own entry read runs again (roster, guests, momentum and votes),
      // stamped so a flapping connection gets one read per window, not one per reconnect.
      const planKey = `plan:${flockId}`;
      key = planKey;
      read = () => { historyReadAtRef.current[planKey] = Date.now(); setRosterAttempt(n => n + 1); };
    }
    // No conversation open, nothing to catch up on. Nothing is owed either:
    // the next one opened reads fresh, so the snapshot can move on.
    if (!key) {
      catchUpOwedRef.current = false;
      return;
    }
    const waitMs = force ? 0 : CATCHUP_MIN_GAP_MS - (Date.now() - (historyReadAtRef.current[key] || 0));
    if (waitMs <= 0) {
      // A deferred read is now redundant — this one covers the same window.
      if (catchUpTimerRef.current) {
        clearTimeout(catchUpTimerRef.current);
        catchUpTimerRef.current = null;
      }
      // Taken as the read goes out, and the sampler is free to move the snapshot on after
      // it.
      const anchor = heldBeforeDrop(heldWhileUpRef.current, screen === 'chatDetail' ? { flockId } : { dmId });
      catchUpOwedRef.current = false;
      read(anchor);
      return;
    }
    if (catchUpTimerRef.current) return;
    catchUpTimerRef.current = setTimeout(() => {
      catchUpTimerRef.current = null;
      runCatchUpRef.current?.();
    }, waitMs);
  }, [loadFlockMessages, loadDmMessages, loadMoneyState, loadFlockVotes, refreshFlockRoster]);
  runCatchUpRef.current = runCatchUp;

  useEffect(() => {
    if (reconnectTick) runCatchUp();
  }, [reconnectTick, runCatchUp]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!getSocket()?.connected) runCatchUp({ force: true });
      else if (catchUpPendingRef.current) runCatchUp();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (catchUpTimerRef.current) {
        clearTimeout(catchUpTimerRef.current);
        catchUpTimerRef.current = null;
      }
    };
  }, [runCatchUp]);

  // Fetch flock members + momentum when opening flock detail overview
  useEffect(() => {
    if (currentScreen === 'detail' && selectedFlockId) {
      setRosterError(false);
      getFlock(selectedFlockId)
        .then((data) => {
          // Same block filter as refreshFlockRoster, and for the same reason: the server
          // still lists a blocked member here.
          const members = (data.members || []).filter(m => !blockedIdsRef.current.has(String(m.id))).map(m => ({ id: m.id, name: m.name, image: m.profile_image_url || null, status: m.status, reconfirmed: m.reconfirmed === true, attendance: m.attendance || 'unmarked' }));
          const guests = (data.guests || []).map(g => ({
            id: g.id, guestId: guestRsvpId(g), name: g.name, status: g.status, isGuest: true, reconfirmed: g.reconfirmed === true,
          }));
          const acceptedCount = (data.members || []).filter(m => m.status === 'accepted').length;
          // Measured against the SERVER'S count, as refreshFlockRoster's `hidden` is.
          const hiddenAccepted = Math.max(0, (data.flock?.member_count ?? acceptedCount) - members.filter(m => m.status === 'accepted').length);
          const eventTime = data.flock?.event_time || null;
          // hiddenAccepted rides on the flock so a live going count (a guest answering,
          // below) can subtract the same blocked members this does.
          setFlocks(prev => prev.map(f => f.id === selectedFlockId ? { ...f, members, guests, hiddenAccepted, memberCount: Math.max(0, (data.momentum?.accepted ?? acceptedCount) - hiddenAccepted), askedIds: askedMemberIds(data.members, blockedIdsRef.current), momentum: data.momentum || null, reconfirm: data.reconfirm || null, eventTime: eventTime || f.eventTime || null } : f));
          noteRowlessRead(selectedFlockId, 'plan');
        })
        .catch(() => setRosterError(true));
      loadFlockVotes(selectedFlockId).then(() => noteRowlessRead(selectedFlockId, 'votes'));
    }
  }, [currentScreen, selectedFlockId, loadFlockVotes, rosterAttempt, noteRowlessRead]);

  // Listen for real-time messages via WebSocket
  useEffect(() => {
    const unsub = onNewMessage((msg) => {
      if (String(msg.sender_id) === String(authUser?.id)) {
        // The send's own client id now comes back on the echo and decides (echoMatches);
        // content is only for a server that does not send it.
        const entry = [...pendingEchoRef.current.entries()]
          .find(([, p]) => p.flockId === msg.flock_id && echoMatches(p, msg));
        if (entry) {
          clearTimeout(entry[1].timer);
          pendingEchoRef.current.delete(entry[0]);
        }
        // A bubble the failure timer gave up on, reclaimed below: its copy in
        // the reload store goes too, or it came back failed on the next open.
        if (!entry) {
          const held = (flocksRef.current.find(f => f.id === msg.flock_id) || {}).messages || [];
          const gaveUp = held.find(m => m.failed && echoMatches(m, msg));
          if (gaveUp) removeFailedFlockMessage(msg.flock_id, gaveUp.id);
        }
        setFlocks(prev => {
          const fi = prev.findIndex(f => f.id === msg.flock_id);
          if (fi === -1) return prev;
          const msgs = prev[fi].messages || [];
          const at = entry
            ? msgs.findIndex(m => m.id === entry[0])
            : msgs.findIndex(m => (m.pending || m.failed) && echoMatches(m, msg));
          // Return the SAME array so React bails out instead of re-rendering the whole
          // tree on every echo.
          if (msgs.some(m => m.id === msg.id)) {
            if (at === -1) return prev;
            const next = [...prev];
            next[fi] = { ...prev[fi], messages: msgs.filter((_, i) => i !== at) };
            return next;
          }
          const updated = [...msgs];
          if (at === -1) {
            // This account sent it from another device.
            updated.push(withoutBlockedQuote(mapFlockRow(msg, authUser?.id), blockedIdsRef.current));
          } else {
            // `status` off the echo and never a literal.
            updated[at] = { ...updated[at], id: msg.id, pending: false, failed: false, status: msg.status || null, time: localeTime(new Date(msg.created_at), [], { hour: 'numeric', minute: '2-digit' }), sentAt: msg.created_at || updated[at].sentAt || null };
          }
          const next = [...prev];
          next[fi] = { ...prev[fi], messages: orderByServerId(updated) };
          return next;
        });
        return;
      }
      // The same for a row whose unsend or takedown this client has already applied.
      if (blockedIdsRef.current.has(String(msg.sender_id))) return;
      if (retractionsRef.current.log.some(e => e.kind === 'flock' && String(e.messageId) === String(msg.id))) return;
      // The history read's own mapper, so a live row and a reloaded one are the same
      // object: the quote a reply carries and the kind a plan event carries both arrive
      // with it.
      const mapped = withoutBlockedQuote(mapFlockRow(msg, authUser?.id), blockedIdsRef.current);
      // Unread rides the append: the badge is server truth on every list load and this is
      // the live half between loads.
      const target = catchUpTargetRef.current || {};
      const chatOpen = target.screen === 'chatDetail'
        && Number(target.flockId) === Number(msg.flock_id)
        && (typeof document === 'undefined' || document.visibilityState === 'visible');
      setFlocks(prev => prev.map(f => {
        if (f.id !== msg.flock_id) return f;
        // Deduplicate — skip if message ID already exists
        if ((f.messages || []).some(m => m.id === msg.id)) return f;
        // In id order, not arrival order: see orderByServerId.
        return { ...f, messages: orderByServerId([...(f.messages || []), mapped]), unread: chatOpen ? (f.unread || 0) : (f.unread || 0) + 1 };
      }));
    });
    return unsub;
  }, [authUser]);

  // ── RECEIPTS ARRIVING (migration 065) ────────────────────────────────────
  const departedSeatsRef = useRef(new Set());
  useEffect(() => {
    // The DM pair is a property of the ROW: two events carrying the exact ids that moved,
    // addressed to the sender's room alone.
    const applyDmReceipt = (word) => (ev) => {
      const withUserId = Number(ev?.withUserId);
      if (!Number.isInteger(withUserId)) return;
      const ids = new Set((ev?.messageIds || []).map(Number).filter(isServerId));
      if (ids.size === 0) return;
      setDirectMessages((prev) => {
        const at = prev.findIndex((d) => Number(d.userId) === withUserId);
        if (at === -1) return prev;
        let touched = false;
        const messages = (prev[at].messages || []).map((m) => {
          if (!ids.has(Number(m.id))) return m;
          if (m.status === word) return m;
          // 'opened' outranks 'delivered' everywhere in this feature, including in
          // backend/utils/messageStatus.js, so a late delivery event leaves an opened row
          // alone.
          if (word === 'delivered' && m.status === 'opened') return m;
          touched = true;
          return { ...m, status: word };
        });
        // The same array back when nothing moved, so React bails out instead
        // of re-rendering an open thread on every no-op receipt.
        if (!touched) return prev;
        const next = prev.slice();
        next[at] = { ...prev[at], messages };
        return next;
      });
    };
    const unsubDelivered = onDmDelivered(applyDmReceipt('delivered'));
    const unsubOpened = onDmOpened(applyDmReceipt('opened'));

    // MERGED ON userId, NEVER ON NAME, and the name is treated as optional
    // because it IS optional: the send-time delivery sweep in
    // backend/sockets/handlers.js updates every online member in one statement
    // and has their ids and nothing else, so it emits `name: null`. A client
    // that keyed on the name would lose every one of those, and a client that
    // overwrote the roster's name with the event's would erase the names it
    // needs for "Opened by Ava and Bo".
    const unsubFlockRead = onFlockRead((ev) => {
      const flockId = Number(ev?.flockId);
      const userId = Number(ev?.userId);
      if (!Number.isInteger(flockId) || !Number.isInteger(userId) || userId <= 0) return;
      // Your own receipt is not a receipt about you.
      if (meRef.current?.id != null && Number(meRef.current.id) === userId) return;
      const delivered = Number(ev.lastDeliveredMessageId) || 0;
      const opened = Number(ev.lastOpenedMessageId) || 0;
      // Which membership the marks belong to (null from an older server).
      const seatId = Number(ev.seatId) || null;
      setFlocks((prev) => {
        const at = prev.findIndex((f) => Number(f.id) === flockId);
        if (at === -1) return prev;
        const list = Array.isArray(prev[at].readers) ? prev[at].readers : [];
        const seat = list.findIndex((r) => Number(r.userId) === userId);
        if (seat === -1) {
          // Only a seated event can add somebody.
          if (seatId == null || departedSeatsRef.current.has(seatId)) return prev;
          const next = prev.slice();
          next[at] = {
            ...prev[at],
            readers: [...list, {
              userId,
              name: ev.name || null,
              lastDeliveredMessageId: delivered,
              lastOpenedMessageId: opened,
              seatId,
            }],
          };
          return next;
        }
        const cur = list[seat];
        const name = cur.name || ev.name || null;
        // A different seat is a different membership, and seats are ordered
        // (services/flockReaders.js): a rejoin always gets the higher one.
        const curSeat = Number(cur.seatId) || null;
        // A seatless event cannot be ordered against a seated row: it may be
        // about the membership before this one. It changes nothing.
        if (seatId == null && curSeat != null) return prev;
        if (seatId != null && seatId !== curSeat) {
          if (curSeat != null && seatId < curSeat) return prev;
          const readers = list.slice();
          readers[seat] = { ...cur, name, seatId, lastDeliveredMessageId: delivered, lastOpenedMessageId: opened };
          const next = prev.slice();
          next[at] = { ...prev[at], readers };
          return next;
        }
        const curDelivered = Number(cur.lastDeliveredMessageId) || 0;
        const curOpened = Number(cur.lastOpenedMessageId) || 0;
        // Forward only, on both marks. A watermark that went backwards would
        // be a message un-delivering itself.
        const nextDelivered = Math.max(curDelivered, delivered);
        const nextOpened = Math.max(curOpened, opened);
        if (nextDelivered === curDelivered && nextOpened === curOpened && name === cur.name) return prev;
        const readers = list.slice();
        readers[seat] = { ...cur, name, lastDeliveredMessageId: nextDelivered, lastOpenedMessageId: nextOpened };
        const next = prev.slice();
        next[at] = { ...prev[at], readers };
        return next;
      });
    });

    /* The PIN list changed (migration 068). */
    const unsubPins = onFlockPinsChanged((ev) => {
      const flockId = Number(ev?.flockId);
      if (!Number.isInteger(flockId)) return;
      const pins = (Array.isArray(ev?.pins) ? ev.pins : []).filter(p => !saidByAny(p && p.senderId, blockedIdsRef.current));
      setFlocks(prev => {
        let touched = false;
        const next = prev.map(f => {
          if (f.id !== flockId) return f;
          // Same array back when nothing moved, so an open thread does not
          // re-render on a pin event that changed nothing for this reader.
          const before = f.pins || [];
          if (before.length === pins.length
            && before.every((p, i) => String(p.id) === String(pins[i].id))) return f;
          touched = true;
          return { ...f, pins };
        });
        return touched ? next : prev;
      });
    });

    return () => { unsubDelivered(); unsubOpened(); unsubFlockRead(); unsubPins(); };
  }, []);

  // Listen for typing indicators via WebSocket (scoped to current flock, multi-user)
  const typingUsersRef = useRef({}); // { [userId]: name }
  // What the chat shows is DRAWN from that ref (below the listener), and a change asks
  // for a draw only while the chat is the screen on show.
  const [, repaintTyping] = useState(0);
  const typingDrawnRef = useRef('false|');
  useEffect(() => {
    const expiry = {};
    const show = () => {
      const names = Object.values(typingUsersRef.current);
      const pair = `${names.length > 0}|${typingLabel(names)}`;
      if (catchUpTargetRef.current?.screen === 'chatDetail' && pair !== typingDrawnRef.current) repaintTyping((n) => n + 1);
    };
    const forget = (userId) => {
      clearTimeout(expiry[userId]);
      delete expiry[userId];
      if (!(userId in typingUsersRef.current)) return;
      const next = { ...typingUsersRef.current };
      delete next[userId];
      typingUsersRef.current = next;
      show();
    };
    const unsubTyping = onUserTyping((data) => {
      if (data.flockId !== selectedFlockId) return; // scope to current flock
      typingUsersRef.current = { ...typingUsersRef.current, [data.userId]: data.name };
      clearTimeout(expiry[data.userId]);
      expiry[data.userId] = setTimeout(() => forget(data.userId), TYPING_EXPIRE_MS);
      show();
    });
    const unsubStop = onUserStoppedTyping((data) => {
      if (data.flockId !== selectedFlockId) return;
      forget(data.userId);
    });
    // Clear typing state when switching flocks
    typingUsersRef.current = {};
    show();
    return () => { unsubTyping(); unsubStop(); Object.values(expiry).forEach(clearTimeout); };
  }, [selectedFlockId]);
  const typingNames = Object.values(typingUsersRef.current);
  const isTyping = typingNames.length > 0;
  const typingUser = typingLabel(typingNames);
  typingDrawnRef.current = `${isTyping}|${typingUser}`;

  // While this person keeps typing, they keep saying so.
  useEffect(() => {
    typingActiveRef.current = false;
    if (!selectedFlockId) return undefined;
    const t = setInterval(() => {
      if (typingActiveRef.current) startTyping(selectedFlockId);
    }, TYPING_REFRESH_MS);
    return () => clearInterval(t);
  }, [selectedFlockId]);

  // --- Live location sharing ---

  // `travel` is optional: { intent, mode, seats }.
  const startSharingLocation = useCallback((flockId, travel = null) => {
    // Not into a plan that is over.
    const plan = flocksRef.current.find(f => f.id === flockId);
    if (plan && (plan.status === 'completed' || plan.status === 'cancelled')) {
      showToast('This plan is over, so there is nobody to share your location with.', 'error');
      return;
    }
    // Share location in a second plan's chat while a share runs in the first
    // moves the share: from here on every send goes to the second plan. The
    // first was never told. Nothing sent its stop, so its members kept the last
    // position under a live dot until the staleness sweep took it, and the
    // room the share had held open stayed joined for the rest of the session.
    const running = sharingLocationRef.current;
    if (running && running !== flockId) stopLocationSharingRef.current();
    setMyTravel(travel);
    myTravelRef.current = travel;
    // A device fix from the last minute is where the person is. Anything
    // else (a position restored from a previous session, a launch fix from
    // hours ago, no fix at all) is asked for again first, the way a DM share
    // already asks.
    const fix = deviceFixRef.current;
    if (fix && Date.now() - fix.at < SHARE_FIX_FRESH_MS) {
      emitLocation(flockId, fix.lat, fix.lng, travel);
      setSharingLocationForFlock(flockId);
      return;
    }
    // Asking for a fix IS what the tap means, and a tap is the gesture the browser wants
    // before it will prompt.
    if (!geolocationAvailable()) {
      showToast("This device can't share a location", 'error');
      return;
    }
    // The same stamp as the location toggle (locationAskRef).
    const ask = locationAskRef.current;
    getCurrentPosition(
      (pos) => {
        if (ask !== locationAskRef.current) return;
        const { latitude, longitude } = pos.coords;
        deviceFixRef.current = stampFix(latitude, longitude);
        setUserLocation({ lat: latitude, lng: longitude });
        emitLocation(flockId, latitude, longitude, travel);
        setSharingLocationForFlock(flockId);
      },
      (err) => {
        if (ask !== locationAskRef.current) return;
        trackLocationError(err, 'flock_share');
        showToast(err?.code === 1
          ? 'Flock needs location access to share where you are. Turn it on in Settings.'
          : "Couldn't get your location. Try again in a second.", 'error');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  }, [showToast]);

  const stopLocationSharing = useCallback(() => {
    const flockId = sharingLocationForFlock;
    if (!flockId) return;
    socketStopSharing(flockId);
    setMyTravel(null);
    myTravelRef.current = null;
    if (prevFlockIdRef.current !== flockId) leaveFlock(flockId);
    setSharingLocationForFlock(null);
  }, [sharingLocationForFlock]);
  // startSharingLocation, declared above, ends a share running in another plan
  // by calling exactly this, so it reads the current one here.
  const stopLocationSharingRef = useRef(stopLocationSharing);
  stopLocationSharingRef.current = stopLocationSharing;

  useEffect(() => {
    if (locationEnabled) return;
    if (sharingLocationRef.current) stopLocationSharingRef.current();
    if (dmSharingLocation) {
      dmStopSharingLocation(dmSharingLocation);
      setDmSharingLocation(null);
    }
  }, [locationEnabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Emit location every 10 seconds while sharing is active
  const userLocationRef = useRef(userLocation);
  userLocationRef.current = userLocation;
  const myTravelRef = useRef(myTravel);
  myTravelRef.current = myTravel;
  const sharingAnywhere = !!sharingLocationForFlock || !!dmSharingLocation;
  useEffect(() => {
    if (!sharingAnywhere || !geolocationAvailable()) return undefined;
    const id = watchPosition(
      (pos) => {
        const next = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        /* Writing it here keeps what goes out on the wire exact. */
        userLocationRef.current = next;
        deviceFixRef.current = stampFix(next.lat, next.lng);
        setUserLocation((prev) => (movedAtLeast(prev, next, 10) ? next : prev));
      },
      // A watch that stops answering must not stop the share: the last fix is
      // still the best thing known, and the emitters keep sending it.
      () => {},
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 }
    );
    return () => { if (id != null) clearWatch(id); };
  }, [sharingAnywhere]);

  useEffect(() => {
    // The device fix, never the map's position: see deviceFixRef.
    const fix = deviceFixRef.current;
    if (!sharingLocationForFlock || !fix) return;
    emitLocation(sharingLocationForFlock, fix.lat, fix.lng, myTravelRef.current);
    // Named in lib/livePins.js, because a receiver's staleness rule is a
    // multiple of it: the two cannot be changed apart.
    const interval = setInterval(() => {
      const loc = deviceFixRef.current;
      if (loc) emitLocation(sharingLocationForFlock, loc.lat, loc.lng, myTravelRef.current);
    }, LOCATION_EMIT_MS);
    return () => clearInterval(interval);
  }, [sharingLocationForFlock]); // eslint-disable-line react-hooks/exhaustive-deps

  // The loop keeps carrying the new value.
  const reconfirmFlock = useCallback(async (flockId) => {
    try {
      const r = await apiReconfirmFlock(flockId);
      setFlocks(prev => prev.map(f => f.id !== flockId ? f : {
        ...f,
        reconfirm: {
          ...(f.reconfirm || {}),
          open: true,
          me: true,
          count: r.count,
          total: r.total,
          deadline: r.deadline || (f.reconfirm && f.reconfirm.deadline) || null,
        },
      }));
      showToast("You're in.");
    } catch (err) {
      // A window that closed while the strip was on screen: the server said
      // so in words, and the roster refresh takes the strip down.
      refreshFlockRoster(flockId);
      showToast(userMessage(err, "Couldn't save that. Try again."), 'error');
    }
  }, [showToast, refreshFlockRoster]);

  const updateTravel = useCallback((travel) => {
    const next = travel && typeof travel === 'object' ? travel : null;
    setMyTravel(next);
    myTravelRef.current = next;
    const loc = deviceFixRef.current;
    if (sharingLocationForFlock && loc) emitLocation(sharingLocationForFlock, loc.lat, loc.lng, next);
  }, [sharingLocationForFlock]);

  const sharingFlockStatusRef = useRef(null);
  useEffect(() => {
    if (!sharingLocationForFlock) { sharingFlockStatusRef.current = null; return; }
    // THE STATUS IS KEPT WITH THE PLAN IT WAS READ FROM. A share can move
    // straight from one plan to another (Share location in a second chat while
    // the first share runs), and a bare status carried the first plan's over:
    // a share begun in a plan still being decided read as a plan that had just
    // left 'confirmed', and stopped after its first position. A plan this has
    // not looked at yet has no status here.
    const seen = sharingFlockStatusRef.current;
    const known = seen && seen.flockId === sharingLocationForFlock ? seen.status : null;
    const flock = flocks.find(f => f.id === sharingLocationForFlock);
    if (!flock) {
      if (known !== null) {
        stopLocationSharing();
        sharingFlockStatusRef.current = null;
      }
      return;
    }
    if (flock.status === 'completed' || flock.status === 'cancelled') {
      stopLocationSharing();
      sharingFlockStatusRef.current = null;
      return;
    }
    // The chat offers a share wherever somebody else is in the flock, so a share can
    // start while the plan is still being decided (status 'voting').
    const was = known;
    sharingFlockStatusRef.current = { flockId: sharingLocationForFlock, status: flock.status || '' };
    if (was === 'confirmed' && flock.status !== 'confirmed') {
      stopLocationSharing();
      sharingFlockStatusRef.current = null;
    }
  }, [flocks, sharingLocationForFlock, stopLocationSharing]);

  // Listen for member location updates
  useEffect(() => {
    const unsubLocation = onLocationUpdate((data) => {
      if (blockedIdsRef.current.has(String(data.userId))) return;
      setFlockMemberLocations(prev => ({
        ...prev,
        [data.userId]: { lat: data.lat, lng: data.lng, name: data.name, intent: data.intent, mode: data.mode, seats: data.seats, receivedAt: Date.now(), timestamp: data.timestamp, flockId: data.flockId },
      }));
    });
    const unsubStopped = onMemberStoppedSharing((data) => {
      setFlockMemberLocations(prev => {
        const current = prev[data.userId];
        if (!current) return prev;
        // A stop in flock A does not clear a position that belongs to flock
        // B. An entry with no flock (an older server) is cleared as before.
        if (current.flockId != null && data.flockId != null && String(current.flockId) !== String(data.flockId)) return prev;
        const next = { ...prev };
        delete next[data.userId];
        return next;
      });
    });
    return () => { unsubLocation(); unsubStopped(); };
  }, []);

  // A PIN THAT HAS STOPPED MOVING COMES OFF. member_stopped_sharing is sent
  // once and never replayed, so a stop this device missed while it was offline
  // or backgrounded left the pin on the map, live dot and all, until a reload.
  const hasMemberPins = Object.keys(flockMemberLocations).length > 0;
  useEffect(() => {
    if (!hasMemberPins) return undefined;
    const tick = setInterval(() => {
      setFlockMemberLocations(prev => withoutStalePins(prev, Date.now()));
    }, LOCATION_EMIT_MS);
    return () => clearInterval(tick);
  }, [hasMemberPins]);

  // A PLAN THAT IS OVER TAKES ITS PINS WITH IT. The host calling it off (the
  // Cancel plan confirm, or flock_updated for everyone else) and the plan
  // finishing (the host's done slide, or the completion sweep) end every share
  // in it (the auto-stop above), but a pin this device already holds only
  // comes off on a stop, and a stop can be missed. Asked only while there is a
  // pin, and only about the plans those pins name.
  useEffect(() => {
    const pinned = new Set(Object.values(flockMemberLocations)
      .map(entry => entry && entry.flockId)
      .filter(id => id != null)
      .map(String));
    if (pinned.size === 0) return;
    const over = flocks
      .filter(f => pinned.has(String(f.id)) && (f.status === 'completed' || f.status === 'cancelled'))
      .map(f => f.id);
    if (over.length > 0) setFlockMemberLocations(prev => withoutFlockPins(prev, over));
  }, [flocks, flockMemberLocations]);

  // Clean up location sharing on unmount. Through the ref: with [] deps this
  // cleanup closes over the MOUNT-TIME value, which is null, so the guard was
  // dead and the hook could never fire. Two other layers masked it (endSession
  // disconnects the socket, and the server announces member_stopped_sharing
  // on disconnect), which is why nobody saw it.
  useEffect(() => {
    return () => {
      const live = sharingLocationRef.current;
      if (live) socketStopSharing(live);
    };
  }, []);

  // Listen for real-time flock invite notifications
  useEffect(() => {
    const unsubInvite = onFlockInviteReceived((data) => {
      // The server reads the plan when it announces an invite and says whether it has
      // ended.
      if (data.finished) return;
      setPendingFlockInvites(prev => {
        if (prev.some(f => f.id === data.flockId)) return prev;
        return [...prev, {
          id: data.flockId,
          name: data.flockName,
          host: data.invitedBy.name,
          // NOT creatorId: whoever sent the invite need not be the creator, and
          // screens/FlockDetail.js gates its edit controls on creatorId. This is the
          // id behind the name on the invite row, nothing more.
          hostId: data.invitedBy.userId,
          memberStatus: 'invited',
          members: [],
          memberCount: data.goingCount || 1,
          time: data.eventTime ? formatEventTime(data.eventTime) : 'TBD',
          eventTime: data.eventTime || null,
          // 'voting', the client's word for planning: 'planning' printed as
          // "Locked in" on the optimistic row after an accept.
          status: 'voting',
          venue: data.venueName || 'TBD',
          messages: [],
          votes: [],
        }];
      });
      showToast(`${data.invitedBy.name} invited you to ${data.flockName}`);
    });

    const unsubResponse = onFlockInviteResponded((data) => {
      if (data.action === 'accepted') {
        setFlocks(prev => prev.map(f => {
          if (f.id !== data.flockId) return f;
          const alreadyMember = (f.members || []).some(m => m.id === data.userId);
          return {
            ...f,
            // The server's own count, read after the join, when the event carries one.
            memberCount: Number.isFinite(data.going)
              ? Math.max(0, Number(data.going) - (f.hiddenAccepted || 0))
              : (f.memberCount || 0) + 1,
            // The plan screen's loader keeps an invited member's row, so the joiner can
            // be here already, as 'invited'.
            members: alreadyMember
              ? f.members.map(m => (m.id === data.userId ? { ...m, status: 'accepted' } : m))
              : [...(f.members || []), { id: data.userId, name: data.userName, image: data.userImage || null, status: 'accepted' }],
            // The card draws memberPreviews when it has them (lifecycle audit,
            // 2026-09-05): a joiner's face appears, a leaver's goes.
            memberPreviews: Array.isArray(f.memberPreviews) && !f.memberPreviews.some(m => m.id === data.userId)
              ? [...f.memberPreviews, { id: data.userId, name: data.userName, profile_image_url: data.userImage || null }]
              : f.memberPreviews,
          };
        }));
      }
    });

    return () => { unsubInvite(); unsubResponse(); };
  }, [showToast]);

  // Listen for real-time friend request notifications.
  useEffect(() => {
    const unsubReq = onFriendRequestReceived((data) => {
      if (!data || data.fromUserId === undefined || data.fromUserId === null) return;
      const photo = data.fromUserImage ?? data.fromUserPhoto ?? data.profile_image_url ?? null;
      applyRelationship({ id: data.fromUserId, name: data.fromUserName, profile_image_url: typeof photo === 'string' ? photo : null, first_message: typeof data.firstMessage === 'string' ? data.firstMessage : null }, 'incoming');
      showToast(`${data.fromUserName} sent you a friend request`);
    });

    const unsubResp = onFriendRequestResponded((data) => {
      if (data.action === 'accepted') {
        applyRelationship({ id: data.fromUserId, name: data.fromUserName }, 'accepted');
        showToast(`${data.fromUserName} accepted your friend request.`);
      }
    });

    return () => { unsubReq(); unsubResp(); };
  }, [showToast, applyRelationship]);

  useEffect(() => {
    let lastReadAt = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastReadAt < FRIEND_REQUESTS_REREAD_MS) return;
      lastReadAt = Date.now();
      refreshFriendRequests();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshFriendRequests]);
  useEffect(() => {
    if (reconnectTick) refreshFriendRequests();
  }, [reconnectTick, refreshFriendRequests]);

  // Guest RSVPs arrive from the public share link, not from a member's client, so the
  // socket is the only path they reach us on.
  useEffect(() => {
    const unsub = onGuestRsvp((data) => {
      setFlocks(prev => prev.map(f => {
        if (String(f.id) !== String(data.flockId)) return f;
        const entry = { id: data.guestId, guestId: guestRsvpId(data), name: data.name, status: data.status === 'in' ? 'accepted' : 'declined', isGuest: true };
        const guests = [...(f.guests || []).filter(g => g.id !== data.guestId), entry];
        return { ...f, guests, memberCount: Math.max(0, Number(data.going) - (f.hiddenAccepted || 0)) };
      }));
    });
    return unsub;
  }, []);

  // The budget-set toast is DECIDED in the setBudgetStatus updater below, on the newest
  // state, and SHOWN by the layout effect after the listener as that update commits.
  const budgetSetToastRef = useRef(false);
  // Money layer socket listeners
  useEffect(() => {
    const unsubBudget = onBudgetUpdated((data) => {
      // The server sends a ceiling in exactly one budget_updated, the one that settles
      // the flock, and null in every other.
      if (data.ceiling) setFlocks(prev => prev.map(f => f.id === data.flockId ? { ...f, budgetCeiling: data.ceiling, budgetLocked: true } : f));
      if (data.reset) setFlocks(prev => prev.map(f => f.id === data.flockId ? { ...f, budgetCeiling: null, budgetLocked: false, iBudgetOpen: true } : f));
      // Update detailed status if viewing this flock
      if (data.flockId === selectedFlockId) {
        setBudgetStatus(prev => {
          if (prev && !prev.ceiling && data.ceiling) {
            budgetSetToastRef.current = true;
          }
          if (!prev) return prev;
          // An answer that crossed the settle on its way here carries a null ceiling and
          // must not take the number back off the sheet; a reset clears it.
          return mergeBudgetUpdate(prev, data);
        });
        if (data.reset) loadMoneyState(selectedFlockId);
      }
    });
    const unsubLocked = onBudgetLocked((data) => {
      // Always update flock-level state
      setFlocks(prev => prev.map(f => f.id === data.flockId ? { ...f, budgetLocked: true } : f));
      if (data.flockId === selectedFlockId) {
        setBudgetStatus(prev => prev ? { ...prev, budgetLocked: true, ceiling: data.ceiling } : prev);
      }
    });
    const unsubReminder = onBudgetReminder((data) => {
      showToast(`Submit your budget for ${data.flockName}`);
    });
    // The Nest's "you owe" (lib/nestAsks.js) follows the bill between two list
    // reads, for every plan and not only the one on screen: a bill posted the
    // morning after is exactly the one nobody has open. Each event is this
    // reader's own copy (per-member fan-out in routes/billing.js), and only
    // their own share moves their own flag.
    const setMyOwe = (flockId, owe) => setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, iOwe: owe } : f));
    const isMe = (userId) => userId != null && String(userId) === String(meRef.current?.id);
    const unsubBillCreated = onBillCreated((data) => {
      if (data.flockId === selectedFlockId) setBillSplit(data.bill);
      if (data.bill) setMyOwe(data.flockId, owesOnBill(data.bill, meRef.current?.id));
    });
    const unsubSettled = onShareSettled((data) => {
      if (isMe(data.userId)) setMyOwe(data.flockId, false);
      if (data.flockId === selectedFlockId) {
        // The array only; the counts arrive on bill_tally, see below.
        setBillSplit(prev => prev ? { ...prev, shares: prev.shares.map(s => s.userId === data.userId ? { ...s, settled: true, outstanding: 0 } : s) } : prev);
      }
    });
    const unsubUnsettled = onShareUnsettled((data) => {
      // A payment taken back is a debt again.
      if (isMe(data.userId)) setMyOwe(data.flockId, true);
      if (data.flockId === selectedFlockId) {
        // The figure comes back with the flag: a settled row is served with
        // outstanding 0, and leaving that in place read as nothing owed.
        setBillSplit(prev => prev ? { ...prev, shares: prev.shares.map(s => s.userId === data.userId ? { ...s, settled: false, settledAt: null, outstanding: owedOn(s) } : s) } : prev);
      }
    });
    // The tally over every row, from the server, after any settlement moves.
    const unsubTally = onBillTally((data) => {
      if (data.flockId === selectedFlockId) {
        setBillSplit(prev => prev ? {
          ...prev,
          shareCount: Number(data.shareCount) || 0,
          settledCount: Number(data.settledCount) || 0,
          fullySettled: !!data.fullySettled,
        } : prev);
      }
    });
    const unsubFullySettled = onBillFullySettled((data) => {
      if (data.flockId === selectedFlockId) showToast("Everyone's settled up");
    });
    // The payer's nudge, for somebody with the app open (the push covers the rest).
    const unsubBillReminder = onBillReminder((data) => {
      if (!data) return;
      if (data.flockId != null) setMyOwe(data.flockId, true);
      const who = data.fromName || 'The person who paid';
      showToast(data.flockName ? `${who} is waiting on your share for ${data.flockName}` : `${who} is waiting on your share`);
    });
    const unsubGhost = onGhostCommitted((data) => {
      if (data.flockId === selectedFlockId) {
        // The committer refetches for themselves; everybody else needs the same read when
        // the id is new.
        setBillSplit(prev => {
          if (!prev) return prev;
          const known = (prev.shares || []).some(s => String(s.userId) === String(data.userId));
          if (!known) {
            loadMoneyState(selectedFlockId);
            return prev;
          }
          return { ...prev, shares: prev.shares.map(s => s.userId === data.userId ? { ...s, committed: true } : s) };
        });
      }
    });
    return () => { unsubBudget(); unsubLocked(); unsubReminder(); unsubBillCreated(); unsubSettled(); unsubUnsettled(); unsubTally(); unsubFullySettled(); unsubBillReminder(); unsubGhost(); };
  }, [selectedFlockId, showToast, loadMoneyState]);
  React.useLayoutEffect(() => {
    if (!budgetSetToastRef.current) return;
    budgetSetToastRef.current = false;
    showToast('Budget set. Showing spots that work for everyone');
  });

  // Listen for real-time venue votes
  useEffect(() => {
    const unsub = onNewVote((data) => {
      if (!data) return;
      // Guest-link votes broadcast the venue name with no tallies attached.
      if (!Array.isArray(data.votes)) {
        loadFlockVotes(data.flockId);
        return;
      }
      setFlocks(prev => prev.map(f => {
        if (f.id !== data.flockId) return f;
        // Server rows are { venue_name, voters: [names] }; the UI reads
        // { venue, voters: [... 'You'] }.
        return { ...f, votes: normalizeVotes(data.votes, meRef.current, f.votes) };
      }));
    });
    return unsub;
  }, [loadFlockVotes]);

  // Listen for venue confirmed (flock status → confirmed)
  useEffect(() => {
    const unsub = onVenueSelected((data) => {
      // A server from before that sends none of those keys, and what this app holds
      // stays.
      const sent = (key) => Object.prototype.hasOwnProperty.call(data, key);
      setFlocks(prev => prev.map(f => {
        if (f.id !== data.flockId) return f;
        return {
          ...f,
          venue: data.venue_name,
          venueAddress: data.venue_address || null,
          venueId: data.venue_id || null,
          venueLat: sent('venue_latitude') ? (data.venue_latitude ?? null) : f.venueLat,
          venueLng: sent('venue_longitude') ? (data.venue_longitude ?? null) : f.venueLng,
          venueRating: sent('venue_rating') ? (data.venue_rating ?? null) : f.venueRating,
          venuePhoto: sent('venue_photo_url') ? resolveVenuePhoto(data.venue_photo_url) : f.venuePhoto,
          status: 'confirmed',
        };
      }));
      showToast(`${data.selected_by.name} confirmed the venue: ${data.venue_name}`);
    });
    return unsub;
  }, [showToast]);

  // Listen for flock message reactions (real-time)
  useEffect(() => {
    const unsubAdd = onFlockReactionAdded((data) => {
      setFlocks(prev => prev.map(f => ({
        ...f,
        messages: (f.messages || []).map(m => {
          if (m.id !== data.messageId) return m;
          const existing = (m.reactions || []);
          if (existing.some(r => r.emoji === data.emoji && r.user_id === data.userId)) return m;
          return { ...m, reactions: [...existing, { emoji: data.emoji, user_id: data.userId, user_name: data.userName }] };
        }),
      })));
    });
    const unsubRemove = onFlockReactionRemoved((data) => {
      setFlocks(prev => prev.map(f => ({
        ...f,
        messages: (f.messages || []).map(m => {
          if (m.id !== data.messageId) return m;
          return { ...m, reactions: (m.reactions || []).filter(r => !(r.emoji === data.emoji && r.user_id === data.userId)) };
        }),
      })));
    });
    return () => { unsubAdd(); unsubRemove(); };
  }, []);


  /* This interrupts, and that is the whole point of it. */
  const [safetyAlert, setSafetyAlert] = useState(null);
  // The alarm on screen, for the two ways a stand-down arrives (the live one
  // below and a tapped one), which decide against it outside a render.
  const safetyAlertRef = useRef(null);
  useEffect(() => { safetyAlertRef.current = safetyAlert; }, [safetyAlert]);

  useEffect(() => {
    const unsub = onSafetyAlert((data) => {
      if (!data || !data.fromUserId) return;
      // As for a tapped alarm: the maps sheet, above every overlay, would
      // cover this one, so it comes down first.
      closeMapsChooser();
      setSafetyAlert({
        userId: String(data.fromUserId),
        name: String(data.fromUserName || 'Someone on your plan').slice(0, 80),
        lat: Number.isFinite(data.latitude) ? data.latitude : null,
        lng: Number.isFinite(data.longitude) ? data.longitude : null,
        // The phone's radius for that fix, when it gave one, so a coarse fix
        // is drawn as an area rather than a spot (see sosAccuracyPhrase).
        ...(Number.isFinite(data.latitude) && Number.isFinite(Number(data.accuracy)) && Number(data.accuracy) > 0
          ? { accuracy: Number(data.accuracy) } : {}),
        // Absent stays absent: the sentence then says nothing it cannot know.
        ...(Number.isFinite(Number(data.contactsAlerted)) ? { contactsAlerted: Number(data.contactsAlerted) } : {}),
        at: data.at || new Date().toISOString(),
      });
    });
    return unsub;
  }, []);

  // The other half of the alarm.
  useEffect(() => {
    const unsub = onSafetyAlertCancelled((data) => {
      if (!data || !data.fromUserId) return;
      // Remembered, so the alarm's own notification still in the tray cannot
      // redraw the alarm when it is tapped later (pushNavigation.js).
      noteSafetyStandDown(data.fromUserId, data.at);
      // It calls off the alarms raised before it and never a newer one, by the two times
      // the server stamped (standDownCovers).
      const from = String(data.fromUserId);
      const shown = safetyAlertRef.current;
      if (shown && shown.userId === from && !standDownCovers(shown.at, data.at)) return;
      setSafetyAlert((prev) => (prev && prev.userId === from && standDownCovers(prev.at, data.at) ? null : prev));
      showToast(`${String(data.fromUserName || 'They').slice(0, 80)} says they are OK`);
    });
    return unsub;
  }, [showToast]);

  // Listen for flock deleted
  useEffect(() => {
    const unsub = onFlockDeleted((data) => {
      setFlocks(prev => prev.filter(f => f.id !== data.flockId));
      setPendingFlockInvites(prev => prev.filter(f => f.id !== data.flockId));
      // Every pin shown from the deleted plan comes off with it.
      setFlockMemberLocations(prev => withoutFlockPins(prev, data.flockId));
      if (selectedFlockId === data.flockId) {
        // 'main' is the name every other caller uses.
        if (currentScreen === 'chatDetail' || currentScreen === 'detail') setCurrentScreen('main');
        setSelectedFlockId(null);
      }
      // 'emptied' is the last member walking out: nobody deleted the plan, so
      // there is nobody to name, and the payload deliberately carries no name.
      showToast(data.reason === 'emptied'
        ? `Everybody left ${data.flockName || 'your plan'}, so it is closed.`
        : `${data.flockName || 'A flock'} was deleted by ${data.deletedBy}`);
    });
    return unsub;
  }, [selectedFlockId, currentScreen, showToast]);

  // Listen for flock updated (name, venue, time, status)
  useEffect(() => {
    const unsub = onFlockUpdated((data) => {
      // The actor's own optimistic flip already matches the payload, so they get no
      // second sentence.
      const before = flocksRef.current.find(f => f.id === data.flockId);
      if (before) {
        const name = data.name || before.name || 'Your plan';
        // A host calling the plan off.
        if (data.status === 'cancelled' && before.status !== 'cancelled' && data.updatedBy) {
          showToast(`${name} was cancelled by ${data.updatedBy}.`);
        } else if (data.status === 'confirmed' && before.status !== 'confirmed') {
          showToast(`${name} is locked in${data.venue_name ? ` at ${data.venue_name}` : ''}.`);
        } else if (data.event_time && before.eventTime && new Date(data.event_time).getTime() !== new Date(before.eventTime).getTime()) {
          showToast(`${name} moved to ${formatEventTime(data.event_time)}.`);
        } else if (data.event_time && !before.eventTime) {
          showToast(`${name} is set for ${formatEventTime(data.event_time)}.`);
        } else if (data.creator_id != null && String(data.creator_id) !== String(before.creatorId)
          && String(data.creator_id) === String(meRef.current?.id)) {
          showToast(`You're the host of ${name} now.`);
        }
      }
      // THE VENUE BLOCK IS TAKEN AS SENT. The PUT sends the row's whole
      // venue block on every update, and a move to a venue the body gave no
      // coordinates, photo, rating or place id for sends those as null, on
      // purpose (routes/flocks.js, A NEW VENUE IS ONE BLOCK). Read with `||`,
      // each null fell back to what this app already held, so every other
      // member kept Kome's pin, photo, rating and place id under the name
      // Joe's Bar, and Directions, ETAs and "near" all went to Kome until a
      // full reload. A key that is present is the row's value, null included;
      // only a key the event does not carry at all (the sweep sends a bare
      // { flockId, status }) leaves what this app holds.
      const sent = (key) => Object.prototype.hasOwnProperty.call(data, key);
      // Only that hand-on carries creator_id.
      const hostChanged = data.creator_id != null;
      setFlocks(prev => prev.map(f => {
        if (f.id !== data.flockId) return f;
        return {
          ...f,
          ...(hostChanged ? { creatorId: data.creator_id, hostId: data.creator_id, host: data.creator_name || 'Unknown' } : {}),
          name: data.name || f.name,
          venue: data.venue_name || f.venue,
          venueAddress: sent('venue_address') ? (data.venue_address || null) : f.venueAddress,
          venueId: sent('venue_id') ? (data.venue_id || null) : f.venueId,
          venueLat: sent('venue_latitude') ? (data.venue_latitude ?? null) : f.venueLat,
          venueLng: sent('venue_longitude') ? (data.venue_longitude ?? null) : f.venueLng,
          venueRating: sent('venue_rating') ? (data.venue_rating ?? null) : f.venueRating,
          venuePhoto: sent('venue_photo_url') ? resolveVenuePhoto(data.venue_photo_url) : f.venuePhoto,
          time: data.event_time ? formatEventTime(data.event_time) : f.time,
          eventTime: data.event_time || f.eventTime || null,
          status: data.status === 'planning' ? 'voting' : (data.status || f.status),
          // The sweep opens a fresh one at the new lead.
          reconfirm: data.reconfirm_reset ? null : f.reconfirm,
        };
      }));
      // Pending invitees hear it too (lifecycle audit, 2026-09-05): the card
      // follows the time and venue, and leaves when the plan finishes.
      setPendingFlockInvites(prev => prev.map(f => {
        if (f.id !== data.flockId) return f;
        return {
          ...f,
          name: data.name || f.name,
          venue: data.venue_name || f.venue,
          time: data.event_time ? formatEventTime(data.event_time) : f.time,
          eventTime: data.event_time || f.eventTime || null,
          status: data.status === 'planning' ? 'voting' : (data.status || f.status),
        };
      }).filter(f => f.status !== 'completed' && f.status !== 'cancelled'));
      // The account that handed the plan on was in its roster, and its
      // membership went with the account, so the faces are read again.
      if (hostChanged && before) refreshFlockRoster(data.flockId);
    });
    return unsub;
  }, [showToast, refreshFlockRoster]);

  // Opened by the server a few hours before a confirmed plan (one event per member,
  // wherever they are); each answer moves the count.
  useEffect(() => {
    const offOpened = onFlockReconfirmOpened((data) => {
      if (!data || !data.flockId) return;
      refreshFlockRoster(data.flockId);
      const f = flocksRef.current.find(x => x.id === data.flockId);
      showToast(`Still in? ${f?.name || 'Your plan'} is in a few hours.`);
    });
    // `me` is not derived here: the sender's own answer sets it in
    // reconfirmFlock below before any echo arrives, and the echo keeps it.
    const offAnswered = onFlockReconfirmed((data) => {
      if (!data || !data.flockId) return;
      setFlocks(prev => prev.map(f => f.id !== data.flockId ? f : {
        ...f,
        reconfirm: {
          ...(f.reconfirm || { deadline: null }),
          open: true,
          count: data.count,
          total: data.total,
          me: !!(f.reconfirm && f.reconfirm.me),
        },
        members: (f.members || []).map(m => (!data.isGuest && String(m.id) === String(data.userId)) ? { ...m, reconfirmed: true } : m),
        // A guest's answer from the link marks the guest's own roster row;
        // the server names it by the same namespaced id the roster carries.
        guests: (f.guests || []).map(g => (data.isGuest && String(g.id) === String(data.guestId)) ? { ...g, reconfirmed: true } : g),
      }));
    });
    return () => { offOpened(); offAnswered(); };
  }, [showToast, refreshFlockRoster]);

  // Unsent messages leave every open screen the moment the server confirms the tombstone.
  const clearUnsentFlockMessage = useCallback((flockId, messageId) => {
    // Already cleared once this session: the server's echo of an unsend this
    // device confirmed, or the same event twice. Nothing new to count.
    const seen = retractionsRef.current.log.some(e => e.kind === 'flock' && sameContentId(e.messageId, messageId));
    noteRetraction(retractionsRef, { kind: 'flock', messageId });
    // The count is the other members' messages after your read cursor, their
    // newest `unread` ones, so a message of theirs comes off it here only when
    // it is among those, and only when the plan held here can show which
    // those are: it ends at the server's newest row (historyIsCurrent) and
    // holds at least `unread` of theirs. Subtracting for any removed message
    // of theirs took a newer unread message's badge when an already-read one
    // was unsent, and a plan read before a drop, kept by the list read beside
    // the server's fresh count, can be missing the very messages counted. So
    // when the plan cannot show it, nothing is subtracted here and the count
    // is read again (loadFlocks, 'reread'). Likewise for a message never held
    // here, which may be one of the counted.
    const badge = (f) => {
      const unread = f.unread || 0;
      if (unread <= 0) return null;
      const theirs = (f.messages || []).filter(m => m.sender !== 'You');
      const at = theirs.findIndex(m => sameContentId(m.id, messageId));
      if (at === -1) {
        const yours = (f.messages || []).some(m => sameContentId(m.id, messageId));
        return yours || seen ? null : 'reread';
      }
      if (theirs.length < unread || !historyIsCurrent(`flock:${f.id}`)) return 'reread';
      return at >= theirs.length - unread ? 'drop' : null;
    };
    const needsReread = (f) => {
      const theirs = (f.messages || []).filter(m => m.sender !== 'You');
      if (!theirs.some(m => sameContentId(m.id, messageId))) {
        const yours = (f.messages || []).some(m => sameContentId(m.id, messageId));
        return !(yours || seen);
      }
      return !historyIsCurrent(`flock:${f.id}`) || theirs.length < (f.unread || 0);
    };
    const target = (flocksRef.current || []).find(f => String(f.id) === String(flockId));
    if (!target || needsReread(target)) loadFlocks();
    setFlocks(prev => {
      const next = applyTakedownToFlocks(prev, { contentType: 'flock_message', contentId: messageId, flockId });
      if (next === prev) return prev;
      return next.map((f, i) => {
        const was = prev[i];
        if (f === was) return f;
        return badge(was) === 'drop' ? { ...f, unread: (f.unread || 0) - 1 } : f;
      });
    });
    // And the reply bar, if it was quoting it: a send from there would be
    // refused ("That message is no longer there to reply to").
    setFlockReplyingTo((cur) => (cur && sameContentId(cur.id, messageId) ? null : cur));
  }, [historyIsCurrent, loadFlocks]);

  useEffect(() => {
    const unsub = onFlockMessageUnsent((data) => {
      clearUnsentFlockMessage(data.flockId, data.messageId);
    });
    return unsub;
  }, [clearUnsentFlockMessage]);

  // loadDmConversations is declared further down; the unsend handler below
  // reaches it through this.
  const loadDmConversationsRef = useRef(null);

  useEffect(() => {
    const unsub = onDmMessageUnsent((data) => {
      // Logged first, so a DM read already in flight cannot restore it.
      noteRetraction(retractionsRef, { kind: 'dm', messageId: data.messageId });
      // The badge, the flock twin's rule (clearUnsentFlockMessage): the row's
      // unread is a server count, and a message it counted that was removed
      // here is one it no longer includes. Never your own, and never one
      // already read: opening a thread reads everything in it, so the count is
      // their newest `unread` messages, and unsending an older one of theirs
      // leaves every one still waiting counted.
      //
      // "Their newest `unread` messages" is a fact about the server, and the
      // thread here says it only when it ends at the server's newest row
      // (historyIsCurrent) and holds at least `unread` of theirs. A thread
      // read before a drop does not: read 30, the socket drops, 31 arrives
      // unheard, and the list read on reconnect keeps the cached [30] beside
      // the server's unread 1, which counts 31. Taking 30 off that count left
      // 31 waiting with no badge. So when the thread cannot show which rows
      // were counted, nothing is subtracted here and the count is read again
      // from the server, which already leaves the unsent message out ('reread').
      const badge = (d) => {
        const unread = d.unread || 0;
        if (unread <= 0) return null;
        const theirs = (d.messages || []).filter(m => m.sender !== 'You');
        const at = theirs.findIndex(m => sameContentId(m.id, data.messageId));
        if (at === -1) return String(d.userId) === String(data.senderId) ? 'reread' : null;
        if (theirs.length < unread || !historyIsCurrent(`dm:${d.userId}`)) return 'reread';
        return at >= theirs.length - unread ? 'drop' : null;
      };
      // Decided from the list as last rendered, so not from that render's count
      // (clearUnsentFlockMessage says why: a message and its unsend can land in one
      // batch).
      const fromThem = data.senderId != null && String(data.senderId) !== String(meRef.current?.id);
      const needsReread = (d) => {
        if (String(d.userId) !== String(data.senderId)) return false;
        const theirs = (d.messages || []).filter(m => m.sender !== 'You');
        if (!theirs.some(m => sameContentId(m.id, data.messageId))) return true;
        return !historyIsCurrent(`dm:${d.userId}`) || theirs.length < (d.unread || 0);
      };
      const rendered = directMessagesRef.current || [];
      if (fromThem && (rendered.some(needsReread) || !rendered.some(d => String(d.userId) === String(data.senderId)))) {
        loadDmConversationsRef.current?.();
      }
      setDirectMessages(prev => {
        // The takedown helper, not a bare filter: it also nulls reply quotes
        // that would keep the unsent words on screen, and clears a preview
        // that a removal just emptied.
        const removed = applyTakedownToDms(prev, { contentType: 'dm', contentId: data.messageId });
        const cleaned = removed === prev ? prev : removed.map((d, i) => {
          const was = prev[i];
          if (d === was) return d;
          return badge(was) === 'drop' ? { ...d, unread: (d.unread || 0) - 1 } : d;
        });
        // A thread not loaded this session keeps only a stored lastMessage,
        // and nothing local can tell whether that preview IS the unsent
        // message. Clear it rather than leak: an empty preview until the
        // next list load beats unsent words sitting on the inbox screen.
        return cleaned.map(d => (
          d.userId === data.senderId && (!d.messages || d.messages.length === 0) && (d.lastMessage || d.lastMessageTime)
            ? { ...d, lastMessage: '', lastMessageTime: null, lastMessageIsYou: false }
            : d
        ));
      });
    });
    return unsub;
  }, [historyIsCurrent]);

  // The confirm half of unsend, one per chat.
  const unsendingRef = useRef(new Set());
  const handleUnsendFlockMessage = useCallback(async (flockId, messageId) => {
    const key = `flock:${messageId}`;
    if (unsendingRef.current.has(key)) return;
    unsendingRef.current.add(key);
    setFlocks(prev => markUnsending(prev, messageId, true));
    try {
      await unsendFlockMessage(flockId, messageId);
      clearUnsentFlockMessage(flockId, messageId);
      showToast('Message unsent.');
    } catch (err) {
      if (err?.status === 404) {
        clearUnsentFlockMessage(flockId, messageId);
        return;
      }
      setFlocks(prev => markUnsending(prev, messageId, false));
      if (!err?.sessionExpired) showToast(userMessage(err, "That didn't unsend. Try again."), 'error');
    } finally {
      unsendingRef.current.delete(key);
    }
  }, [showToast, clearUnsentFlockMessage]);

  const handleUnsendDm = useCallback(async (messageId) => {
    const key = `dm:${messageId}`;
    if (unsendingRef.current.has(key)) return;
    unsendingRef.current.add(key);
    setDirectMessages(prev => markUnsending(prev, messageId, true));
    const clearUnsentDm = () => {
      noteRetraction(retractionsRef, { kind: 'dm', messageId });
      // Same helper the takedown path uses: removal plus reply-quote nulling
      // plus preview clearing, so the unsent words leave every surface at
      // once instead of only the thread.
      setDirectMessages(prev => applyTakedownToDms(prev, { contentType: 'dm', contentId: messageId }));
    };
    try {
      await unsendDm(messageId);
      clearUnsentDm();
      showToast('Message unsent.');
    } catch (err) {
      if (err?.status === 404) {
        clearUnsentDm();
        return;
      }
      setDirectMessages(prev => markUnsending(prev, messageId, false));
      if (!err?.sessionExpired) showToast(userMessage(err, "That didn't unsend. Try again."), 'error');
    } finally {
      unsendingRef.current.delete(key);
    }
  }, [showToast]);

  // The server pushes the fresh score when a host marks attendance; the payload carries
  // it, so no refetch.
  useEffect(() => {
    const unsub = onReliabilityUpdated((data) => {
      if (data && data.reliabilityScore !== undefined) setReliabilityScore(readReliability(data.reliabilityScore));
    });
    return unsub;
  }, []);

  // Listen for flock member left
  useEffect(() => {
    const unsub = onFlockMemberLeft((data) => {
      // The seat that left, so a late receipt about it cannot put them back.
      const plan = (flocksRef.current || []).find(f => f.id === data.flockId);
      const leaving = plan && Array.isArray(plan.readers)
        ? plan.readers.find(r => Number(r.userId) === Number(data.userId))
        : null;
      if (leaving && Number(leaving.seatId)) departedSeatsRef.current.add(Number(leaving.seatId));
      setFlocks(prev => prev.map(f => {
        if (f.id !== data.flockId) return f;
        return {
          ...f,
          members: (f.members || []).filter(m => m.id !== data.userId),
          // Leaving deletes the membership row, so they were asked and are
          // not any more: the plan screen's "of 5" drops with their face.
          askedIds: Array.isArray(f.askedIds) ? f.askedIds.filter(a => a !== String(data.userId)) : f.askedIds,
          memberPreviews: Array.isArray(f.memberPreviews) ? f.memberPreviews.filter(m => m.id !== data.userId) : f.memberPreviews,
          // Their receipts go with their seat.
          readers: Array.isArray(f.readers) ? f.readers.filter(r => Number(r.userId) !== Number(data.userId)) : f.readers,
          memberCount: Math.max(0, (f.memberCount || 1) - 1),
        };
      }));
      // Their pin in that plan goes with their seat.
      setFlockMemberLocations(prev => withoutPersonPin(prev, data.userId, data.flockId));
      if (plan && Array.isArray(plan.votes) && plan.votes.length > 0) loadFlockVotes(data.flockId);
    });
    return unsub;
  }, [loadFlockVotes]);

  // Typing indicator — throttled: emit once, suppress until stopped
  const typingTimeoutRef = useRef(null);
  const typingActiveRef = useRef(false);
  const handleChatInputChange = useCallback((e) => {
    chatInputRef.current = e.target.value;
    // TRIMMED, and that word is the whole fix.
    const hasText = !!e.target.value.trim();
    setChatInputHasText(prev => prev !== hasText ? hasText : prev);
    if (selectedFlockId) {
      if (!typingActiveRef.current) {
        typingActiveRef.current = true;
        startTyping(selectedFlockId);
      }
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = setTimeout(() => {
        typingActiveRef.current = false;
        stopTyping(selectedFlockId);
      }, 2000);
    }
  }, [selectedFlockId]);

  // transmitFlockMessage keeps its dependency list short on purpose (it is
  // the identity the retry and send paths key on), so the avatar is read
  // through a ref: closed over, a picture changed via confirmCrop rode on
  // every optimistic bubble of the session as the OLD picture until a
  // history reload replaced it.
  const profilePicRef = useRef(profilePic);
  profilePicRef.current = profilePic;
  // Each change now waits for the one before it, and only the newest is allowed to change
  // what is on screen (isNewest).
  const pictureChainRef = useRef(Promise.resolve());
  const pictureChangeRef = useRef(0);
  const changePicture = useCallback((run) => {
    pictureChangeRef.current += 1;
    const mine = pictureChangeRef.current;
    const isNewest = () => mine === pictureChangeRef.current;
    const next = pictureChainRef.current.catch(() => {}).then(() => run(isNewest));
    pictureChainRef.current = next;
    return next;
  }, []);
  const transmitFlockMessage = useCallback(async (flockId, text, opts = {}) => {
    const image = opts.image_url || null;
    const venueData = opts.venue_data || null;
    const msgType = opts.message_type || (venueData ? 'venue_card' : image ? 'image' : 'text');
    // The quote travels as two things: an id for the server and a display shape for the
    // optimistic bubble, which has to draw the quote before any echo comes back.
    const replyToId = opts.reply_to_id || null;
    const replyQuote = replyToId ? (opts.reply_to || null) : null;
    // Derived here, once, so the socket and the HTTP fallback carry the same pair and a
    // retry regenerates it from the same bytes.
    const sentBy = currentAccount();
    const thumb = image ? await makeChatThumb(image) : null;
    if (image && currentAccount() !== sentBy) return;
    const clientId = opts.client_id || newClientId();
    const afterId = newestServerId((flocksRef.current.find(f => f.id === flockId) || {}).messages);
    // Optimistic local update
    const tempId = Date.now();
    addMessageToFlock(flockId, {
      id: tempId,
      sender: 'You',
      senderId: authUser?.id,
      senderImage: profilePicRef.current,
      time: 'Now',
      sentAt: new Date().toISOString(),
      text,
      reactions: [],
      message_type: msgType,
      reply_to: replyQuote,
      clientId,
      afterId,
      ...(image ? { image } : {}),
      ...(venueData ? { venue_data: venueData } : {}),
      pending: true,
    });

    // One emit, carrying whatever this message actually is.
    const sock = getSocket();
    const sentOverSocket = !!sock?.connected
      && socketSendMessage(flockId, text, { message_type: msgType, image_url: image, thumb_url: thumb, venue_data: venueData, client_id: clientId, reply_to_id: replyToId });
    if (sentOverSocket) {
      // The socket is the normal transport, so this is where the count of flock messages
      // actually lives.
      trackFlockMessageSent({ message_type: msgType, image_url: image, venue_data: venueData });
      // A connected socket doesn't prove persistence — rate limits, moderation, or a DB
      // failure drop the message with no echo.
      const timer = setTimeout(() => {
        if (!pendingEchoRef.current.has(tempId)) return;
        pendingEchoRef.current.delete(tempId);
        sendFailuresRef.current.set(tempId, {
          flockId,
          report: () => persistFailedFlockMessage(flockId, { id: tempId, sender: 'You', senderId: authUser?.id, time: 'Now', text, reactions: [], message_type: msgType, reply_to: replyQuote, clientId, afterId, ...(image ? { image } : {}), ...(venueData ? { venue_data: venueData } : {}), failed: true }),
        });
        setFlocks(prev => prev.map(f => {
          if (f.id !== flockId) return f;
          return { ...f, messages: (f.messages || []).map(m => (m.id === tempId && m.pending ? { ...m, pending: false, failed: true } : m)) };
        }));
        // The late-echo reclaim self-heals either way; the longer leash just stops the
        // fail-then-unfail theater.
      }, image ? 30000 : 8000);
      pendingEchoRef.current.set(tempId, { flockId, text, message_type: msgType, image, venue_data: venueData, clientId, timer });
    } else {
      try {
        const data = await apiSendMessage(flockId, text, { message_type: msgType, image_url: image || undefined, thumb_url: thumb || undefined, venue_data: venueData || undefined, client_id: clientId, reply_to_id: replyToId || undefined });
        const savedId = data?.message?.id;
        setFlocks(prev => prev.map(f => {
          if (f.id !== flockId) return f;
          // The row is the server's copy, so the bubble goes, which is what the echo does
          // in the same case.
          if (isServerId(savedId) && (f.messages || []).some(m => m.id === savedId)) {
            return { ...f, messages: (f.messages || []).filter(m => m.id !== tempId) };
          }
          // The REST twin echoes the same `status: 'sent'` on the sender's copy, so the
          // bubble picks up the first rung of the ladder on this transport too.
          return { ...f, messages: orderByServerId((f.messages || []).map(m => (m.id === tempId ? { ...m, ...(isServerId(savedId) ? { id: savedId } : {}), ...(data?.message?.created_at ? { sentAt: data.message.created_at } : {}), status: data?.message?.status || null, pending: false } : m))) };
        }));
      } catch (err) {
        // Failed only if the newest state still shows it sending, the echo timer's rule
        // (sendFailuresRef).
        sendFailuresRef.current.set(tempId, {
          flockId,
          report: () => {
            // The server words a moderation refusal ("that image can't be sent") and
            // api.js words the network cases.
            showToast(userMessage(err, "That didn't send. Tap it to retry."), 'error');
            persistFailedFlockMessage(flockId, { id: tempId, sender: 'You', senderId: authUser?.id, time: 'Now', text, reactions: [], message_type: msgType, reply_to: replyQuote, clientId, afterId, ...(image ? { image } : {}), ...(venueData ? { venue_data: venueData } : {}), failed: true });
          },
        });
        setFlocks(prev => prev.map(f => {
          if (f.id !== flockId) return f;
          return { ...f, messages: (f.messages || []).map(m => (m.id === tempId && m.pending ? { ...m, pending: false, failed: true } : m)) };
        }));
      }
    }
  }, [addMessageToFlock, authUser, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tap-to-retry: drop the failed bubble, send the same message fresh.
  const discardFailedMessage = useCallback((flockId, failedMsg) => {
    if (!flockId || !failedMsg) return;
    removeFailedFlockMessage(flockId, failedMsg.id);
    setFlocks(prev => prev.map(f => (f.id === flockId
      ? { ...f, messages: (f.messages || []).filter(m => m.id !== failedMsg.id) }
      : f)));
  }, []);

  /* PIN and unpin (migration 068). */
  const applyPins = useCallback((flockId, pins) => {
    const kept = (Array.isArray(pins) ? pins : []).filter(p => !saidByAny(p && p.senderId, blockedIdsRef.current));
    setFlocks(prev => prev.map(f => (f.id === flockId ? { ...f, pins: kept } : f)));
  }, []);

  /* The bar changes at once now, and the whole list the server answers with replaces it
     (applyPins), so anything else that moved meanwhile is the server's to say. */
  const pinBusyRef = useRef(new Set());
  const editPins = useCallback((flockId, edit) => {
    setFlocks(prev => prev.map(f => (f.id === flockId ? { ...f, pins: edit(f.pins || []) } : f)));
  }, []);

  const pinMessage = useCallback(async (flockId, messageId) => {
    const key = `${flockId}:${messageId}`;
    if (pinBusyRef.current.has(key)) return;
    pinBusyRef.current.add(key);
    const flock = flocksRef.current.find(f => f.id === flockId);
    const pins = (flock && flock.pins) || [];
    const message = flock ? (flock.messages || []).find(m => sameContentId(m.id, messageId)) : null;
    const isThisPin = (p) => sameContentId(p.messageId != null ? p.messageId : p.id, messageId);
    const me = meRef.current;
    // The row the server will answer with, built from the message on screen
    // (backend routes/messages.js pinPayload).
    const drawn = message && !pins.some(isThisPin) && pins.length < FLOCK_PIN_SEATS
      ? {
        id: messageId,
        messageId,
        text: typeof message.text === 'string' ? message.text : '',
        messageType: message.message_type || 'text',
        senderId: message.senderId != null ? message.senderId : null,
        senderName: message.sender === 'You' ? (me?.name || null) : (message.sender || null),
        pinnedBy: me?.id != null ? me.id : null,
      }
      : null;
    if (drawn) editPins(flockId, (list) => (list.some(isThisPin) ? list : [...list, drawn]));
    try {
      applyPins(flockId, await apiPinFlockMessage(flockId, messageId));
    } catch (err) {
      if (drawn) editPins(flockId, (list) => list.filter((p) => p !== drawn));
      if (!err?.sessionExpired) showToast(userMessage(err, "That didn't pin. Try again."), 'error');
    } finally {
      pinBusyRef.current.delete(key);
    }
  }, [applyPins, editPins, showToast]);

  const unpinMessage = useCallback(async (flockId, messageId) => {
    const key = `${flockId}:${messageId}`;
    if (pinBusyRef.current.has(key)) return;
    pinBusyRef.current.add(key);
    const flock = flocksRef.current.find(f => f.id === flockId);
    const pins = (flock && flock.pins) || [];
    const isThisPin = (p) => sameContentId(p.messageId != null ? p.messageId : p.id, messageId);
    const at = pins.findIndex(isThisPin);
    const taken = at === -1 ? null : pins[at];
    if (taken) editPins(flockId, (list) => list.filter((p) => !isThisPin(p)));
    try {
      applyPins(flockId, await apiUnpinFlockMessage(flockId, messageId));
    } catch (err) {
      if (taken) editPins(flockId, (list) => withRowAt(list, at, taken));
      if (!err?.sessionExpired) showToast(userMessage(err, "That didn't unpin. Try again."), 'error');
    } finally {
      pinBusyRef.current.delete(key);
    }
  }, [applyPins, editPins, showToast]);

  /* Take a DM's pinned venue down. */
  const unpinDmVenueNow = useCallback(async (userId) => {
    const previous = dmPinnedVenue;
    setDmPinnedVenue(null);
    try {
      await apiUnpinDmVenue(userId);
    } catch (err) {
      // Put back only into the thread it came from: a notification tap can
      // open another conversation while the request is out.
      if (dmVenueSlotsForRef.current === String(userId)) setDmPinnedVenue(previous);
      showToast(userMessage(err, "That didn't unpin."), 'error');
    }
  }, [dmPinnedVenue, showToast]);

  /* Optimistic like the unpin, and — like the unpin — it PUTS THE OLD VALUE BACK when the
     write fails. */
  const pinDmVenueNow = useCallback(async (userId, venue) => {
    const previous = dmPinnedVenue;
    setDmPinnedVenue(venue);
    // The socket path returns false when it could not emit at all; only then is REST the
    // fallback.
    if (dmPinVenue(userId, venue)) return;
    try {
      await pinDmVenue(userId, venue);
    } catch (err) {
      // Into the thread it came from only, as the unpin above.
      if (dmVenueSlotsForRef.current === String(userId)) setDmPinnedVenue(previous);
      showToast(userMessage(err, 'Could not pin that place. Try again.'), 'error');
    }
  }, [dmPinnedVenue, showToast]);

  const retryFailedMessage = useCallback((flockId, failedMsg) => {
    // The old failed bubble is dropped from state and from the reload store; the
    // resend below mints a fresh one that persists again only if it fails again.
    removeFailedFlockMessage(flockId, failedMsg.id);
    setFlocks(prev => prev.map(f => {
      if (f.id !== flockId) return f;
      return { ...f, messages: (f.messages || []).filter(m => m.id !== failedMsg.id) };
    }));
    transmitFlockMessage(flockId, failedMsg.text || '', {
      message_type: failedMsg.message_type,
      image_url: failedMsg.image || null,
      venue_data: failedMsg.venue_data || null,
      // A retry is the SAME message, so it quotes the same thing.
      reply_to_id: failedMsg.reply_to?.id || null,
      reply_to: failedMsg.reply_to || null,
      // And it keeps its id, so a send that had landed is not stored again.
      client_id: failedMsg.clientId || null,
    });
  }, [transmitFlockMessage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Send chat message — emit via WebSocket, fall back to HTTP
  const sendChatMessage = useCallback(async () => {
    const currentInput = chatInputRef.current;
    if (currentInput.trim()) {
      const text = currentInput;
      chatInputRef.current = '';
      setChatInputHasText(false);
      // See the note in setChatInput.
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        stopTyping(selectedFlockId);
      }
      // Resetting the throttle latch is not optional.
      typingActiveRef.current = false;
      // Read and cleared in the same act as the send, the way the DM composer does it.
      const quoting = flockReplyingTo;
      setFlockReplyingTo(null);
      transmitFlockMessage(selectedFlockId, text, quoting
        ? {
          reply_to_id: quoting.id,
          reply_to: {
            id: quoting.id,
            text: quoting.text,
            sender: quoting.sender,
            senderId: quoting.senderId,
            message_type: quoting.message_type || 'text',
          },
        }
        : {});
    }
  }, [selectedFlockId, transmitFlockMessage, flockReplyingTo]); // eslint-disable-line react-hooks/exhaustive-deps

  const getCategoryColor = useCallback((cat) => {
    switch(cat) {
      case 'Food': return colors.food;
      case 'Nightlife': return colors.nightlife;
      case 'Live Music': return colors.music;
      case 'Sports': return colors.sports;
      default: return colors.navy;
    }
  }, [colors]);

  // Relative time formatter
  const getRelativeTime = (timeStr) => {
    if (!timeStr) return '';
    if (timeStr === 'Now') return 'Just now';
    if (timeStr.includes('ago') || timeStr === 'Yesterday') return timeStr;
    const times = { '5m': '5m ago', '10m': '10m ago', '1h': '1h ago', '2h': '2h ago' };
    return times[timeStr] || timeStr;
  };

  // SVG icon set lives in components/ui/Icons.js (Tier C geometric system).

  // Activity feed fetch removed with the home-screen redesign.

  // Add reaction to message
  /*
     This function used to be the whole feature, and the whole feature was a
     local state edit. It toggled an emoji into `m.reactions` and stopped
     there: it never called the server, `addReaction` in services/api.js had
     no caller anywhere in the app, and nothing was ever written to
     emoji_reactions. Tapping a heart changed your own screen, reached nobody
     else in the flock, and was gone on reload. The backend has had POST and
     DELETE the whole time, and App.js has subscribed to flock_reaction_added
     and flock_reaction_removed the whole time; the only missing piece was the
     send, so the receive half could never fire either.
  */
  // One message's reactions as the server holds them, written over what this screen has.
  const refreshFlockReactions = useCallback((flockId, messageId) => {
    getFlockMessageReactions(flockId, messageId)
      .then((reactions) => {
        if (!Array.isArray(reactions)) return;
        setFlocks(prev => prev.map(f => (
          f.id === flockId
            ? { ...f, messages: (f.messages || []).map(m => (m.id === messageId ? { ...m, reactions } : m)) }
            : f
        )));
      })
      .catch(() => {});
  }, []);

  const addReactionToMessage = useCallback((flockId, messageId, emoji) => {
    setShowReactionPicker(null);
    const me = meRef.current;
    const myId = me?.id;
    if (myId == null) return;

    const before = flocksRef.current.find(f => f.id === flockId) || null;
    const message = before ? (before.messages || []).find(m => m.id === messageId) : null;
    const previousReactions = message ? (message.reactions || []) : null;
    const mine = (r) => r && String(r.user_id) === String(myId) && r.emoji === emoji;
    const hadIt = (previousReactions || []).some(mine);

    const next = hadIt
      ? (previousReactions || []).filter(r => !mine(r))
      : [...(previousReactions || []), { emoji, user_id: myId, user_name: me?.name || 'You' }];

    setFlocks(prev => prev.map(f => (
      f.id === flockId
        ? { ...f, messages: (f.messages || []).map(m => (m.id === messageId ? { ...m, reactions: next } : m)) }
        : f
    )));

    // An optimistic bubble still carries its Date.now() placeholder id until the server
    // echo lands.
    if (!isServerId(messageId) || typeof flockId !== 'number') return;

    (hadIt ? removeReaction(messageId, emoji) : addReaction(messageId, emoji))
      .catch((err) => {
        // An add answered "already reacted" means the reaction this tap drew IS on the
        // server, and a remove answered 404 means it is already gone.
        const alreadyThere = !hadIt && err?.status === 400
          && (err?.code === 'ALREADY_REACTED' || /already reacted/i.test(err?.message || ''));
        const alreadyGone = hadIt && err?.status === 404;
        if (alreadyThere || alreadyGone) {
          refreshFlockReactions(flockId, messageId);
          return;
        }
        if (previousReactions) {
          setFlocks(prev => prev.map(f => (
            f.id === flockId
              ? { ...f, messages: (f.messages || []).map(m => (m.id === messageId ? { ...m, reactions: previousReactions } : m)) }
              : f
          )));
        }
        if (err?.sessionExpired) return;
        const lead = hadIt ? "Removing your reaction didn't save." : "Your reaction didn't save.";
        showToast(`${lead} ${userMessage(err, 'Try again.')}`, 'error');
      });
  }, [showToast, refreshFlockReactions]);

  // Simulate typing indicator with user name
  // Typing indicators now driven by real WebSocket events
  const simulateTyping = useCallback(() => {}, []);

  // All three are gone by construction now: a venue card is just a message with an
  // attachment, and it takes the one send path text and photos take.
  const shareVenueToChat = useCallback((flockId, venue) => {
    const venueData = {
      place_id: venue.place_id || null,
      name: venue.name,
      type: venue.type,
      category: venue.category,
      addr: venue.addr,
      stars: venue.stars,
      rating: venue.rating || venue.stars || null,
      price: venue.price,
      price_level: venue.price_level || null,
      crowd: venue.crowd,
      photo_url: venue.photo_url || null,
      lat: venue.location?.latitude || null,
      lng: venue.location?.longitude || null,
    };
    transmitFlockMessage(flockId, `Check out ${venue.name}!`, {
      message_type: 'venue_card',
      venue_data: venueData,
    });
    setShowVenueShareModal(false);
  }, [transmitFlockMessage]);

  // The pending image is cleared FIRST so a second tap on Send cannot queue the same
  // photo twice while the first is still in flight.
  const shareImageToChat = useCallback((flockId) => {
    if (!pendingImage) return;
    const image = pendingImage;
    const caption = chatInputRef.current || '';
    // A photo picked while replying is the reply.
    const quoting = flockReplyingTo;
    setFlockReplyingTo(null);
    setPendingImage(null);
    setShowImagePreview(false);
    setChatInput('');
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      stopTyping(flockId);
    }
    typingActiveRef.current = false;
    transmitFlockMessage(flockId, caption, {
      message_type: 'image',
      image_url: image,
      ...(quoting ? {
        reply_to_id: quoting.id,
        reply_to: {
          id: quoting.id,
          text: quoting.text,
          sender: quoting.sender,
          senderId: quoting.senderId,
          message_type: quoting.message_type || 'text',
        },
      } : {}),
    });
  }, [pendingImage, transmitFlockMessage, setChatInput, flockReplyingTo]);

  // Handle image selection. The picked file is sized for sending BEFORE it
  // becomes the preview, so what is on screen is what goes out.
  const handleChatImageSelect = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Cleared on the refusal too: an input that still holds the file fires no
    // change event when the same photo is picked again.
    if (file.size > PICKED_PHOTO_MAX_BYTES) { e.target.value = ''; showToast(PICKED_PHOTO_TOO_BIG, 'error'); return; }
    // The conversation this photo was picked in (threadEpochRef). Left while
    // the photo was being read and sized, it arms nothing anywhere.
    const epoch = threadEpochRef.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (threadEpochRef.current !== epoch) return;
      prepareChatImage(reader.result).then(({ dataUrl, error }) => {
        if (threadEpochRef.current !== epoch) return;
        if (error) { showToast(error, 'error'); return; }
        setPendingImage(dataUrl);
        setShowImagePreview(true);
      });
    };
    reader.onerror = () => showToast("That photo couldn't be read. Try another one.", 'error');
    reader.readAsDataURL(file);
    e.target.value = '';
  }, [showToast]);

  /* stopCameraTracks() is the ONLY way a stream held in cameraStreamRef is released and
     it is called on close, on flip, on capture and on unmount. */
  const stopCameraTracks = useCallback(() => {
    const stream = cameraStreamRef.current;
    if (stream) {
      stream.getTracks().forEach(t => { try { t.stop(); } catch { /* already ended */ } });
      cameraStreamRef.current = null;
    }
    const v = cameraVideoRef.current;
    if (v) { try { v.srcObject = null; } catch { /* detached */ } }
  }, []);

  const readCameraCaps = useCallback(() => {
    const track = cameraStreamRef.current?.getVideoTracks?.()[0];
    if (!track || typeof track.getCapabilities !== 'function') { setCameraCaps({}); return; }
    let caps = {};
    try { caps = track.getCapabilities() || {}; } catch { caps = {}; }
    const settings = (() => { try { return track.getSettings() || {}; } catch { return {}; } })();
    setCameraCaps({
      torch: !!caps.torch,
      focus: Array.isArray(caps.focusMode) && caps.focusMode.length > 0,
      zoom: caps.zoom ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1 } : null,
    });
    if (caps.zoom) setCameraZoom(settings.zoom ?? caps.zoom.min);
  }, []);

  // Acquire (or re-acquire) the preview stream for one facing direction.
  const startCameraStream = useCallback(async (facing, session = cameraSessionRef.current) => {
    // A start for a viewfinder that has closed since does nothing. Stopping
    // tracks here would stop the stream of a viewfinder opened after it.
    if (cameraSessionRef.current !== session) return;
    stopCameraTracks();
    setCameraTorch(false);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, ...CAMERA_RES }, audio: false,
      });
    } catch {
      // Some devices have exactly one camera and reject the hint outright.
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { ...CAMERA_RES }, audio: false });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
    }
    if (cameraSessionRef.current !== session) {
      stream.getTracks().forEach(t => { try { t.stop(); } catch { /* already ended */ } });
      return;
    }
    cameraStreamRef.current = stream;
    const v = cameraVideoRef.current;
    if (v) {
      v.srcObject = stream;
      try { await v.play(); } catch { /* autoplay policy; the poster frame still shows */ }
    }
    readCameraCaps();
  }, [stopCameraTracks, readCameraCaps]);

  const openCameraViewfinder = useCallback(async (source) => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Camera not supported in this browser', 'error');
      return;
    }
    setShowCameraViewfinder(source); // 'flock' or 'dm'
    setCameraFacing('environment');
    setCameraCaps({});
    setCameraFocusPoint(null);
    // Noted before the wait, so a close inside it counts (cameraSessionRef).
    const session = cameraSessionRef.current;
    // One tick for the <video> to mount before the stream is attached.
    setTimeout(async () => {
      try {
        await startCameraStream('environment', session);
      } catch (err) {
        // Closed while it was being asked for: nobody is waiting on this
        // camera, and the teardown below would close a viewfinder opened since.
        if (cameraSessionRef.current !== session) return;
        console.error('Camera access error:', err);
        showToast(cameraErrorCopy(err, isNativeShell()), 'error');
        stopCameraTracks();
        setShowCameraViewfinder(null);
      }
    }, 120);
  }, [showToast, startCameraStream, stopCameraTracks]);

  const closeCameraViewfinder = useCallback(() => {
    cameraSessionRef.current += 1;
    stopCameraTracks();
    setShowCameraViewfinder(null);
    setCameraCaps({});
    setCameraTorch(false);
    setCameraFocusPoint(null);
    setCameraReview(null);
    setCameraBusy(false);
  }, [stopCameraTracks]);

  // Last line of defence: if this component ever unmounts with the viewfinder
  // open (logout, hot reload, an error boundary), the camera still goes dark.
  useEffect(() => () => stopCameraTracks(), [stopCameraTracks]);

  const flipCamera = useCallback(async () => {
    const next = cameraFacing === 'environment' ? 'user' : 'environment';
    setCameraFacing(next);
    setCameraFocusPoint(null);
    try {
      await startCameraStream(next);
    } catch {
      showToast('Could not switch cameras', 'error');
      try { await startCameraStream(cameraFacing); } catch { closeCameraViewfinder(); }
      setCameraFacing(cameraFacing);
    }
  }, [cameraFacing, startCameraStream, showToast, closeCameraViewfinder]);

  const toggleCameraTorch = useCallback(async () => {
    const track = cameraStreamRef.current?.getVideoTracks?.()[0];
    if (!track) return;
    const next = !cameraTorch;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setCameraTorch(next);
    } catch {
      showToast('This camera has no flash', 'error');
    }
  }, [cameraTorch, showToast]);

  const applyCameraZoom = useCallback(async (value) => {
    setCameraZoom(value);
    const track = cameraStreamRef.current?.getVideoTracks?.()[0];
    if (!track) return;
    try { await track.applyConstraints({ advanced: [{ zoom: value }] }); } catch { /* rejected mid-gesture */ }
  }, []);

  // Tap to focus. Chrome on Android honours pointsOfInterest; iOS does not
  // expose focusMode at all, so the ring is only drawn where it means
  // something and the tap is otherwise inert.
  const focusCameraAt = useCallback(async (e) => {
    const track = cameraStreamRef.current?.getVideoTracks?.()[0];
    if (!track || !cameraCaps.focus) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const at = Date.now();
    setCameraFocusPoint({ x: e.clientX - rect.left, y: e.clientY - rect.top, at });
    // Clear only THIS ring, so a quick second tap is not cut short by the
    // first tap's timer.
    setTimeout(() => setCameraFocusPoint(prev => (prev && prev.at === at ? null : prev)), 900);
    try {
      await track.applyConstraints({ advanced: [{ focusMode: 'single-shot', pointsOfInterest: [{ x, y }] }] });
    } catch { /* the ring still gives feedback; the lens just does not move */ }
  }, [cameraCaps.focus]);

  const capturePhoto = useCallback(() => {
    const video = cameraVideoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    // The front camera preview is mirrored (everyone expects to see themselves, not a
    // stranger), so the capture is mirrored to match.
    if (cameraFacing === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0);
    // Reviewed at the quality it was taken at. The wire-sizing pass happens on
    // accept instead, so what is judged on screen is the real frame.
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    setCameraShutter(true);
    setTimeout(() => setCameraShutter(false), 160);
    // The preview is a still, so the live track has no more work to do and the camera
    // light goes out while the photo is being looked at.
    setCameraReview({ dataUrl, source: showCameraViewfinder });
    setCameraFocusPoint(null);
    stopCameraTracks();
  }, [showCameraViewfinder, cameraFacing, stopCameraTracks]);

  // Back to the viewfinder, same lens as before.
  const retakePhoto = useCallback(async () => {
    setCameraReview(null);
    setCameraFocusPoint(null);
    try {
      await startCameraStream(cameraFacing);
    } catch {
      showToast('Could not reopen the camera', 'error');
      closeCameraViewfinder();
    }
  }, [cameraFacing, startCameraStream, showToast, closeCameraViewfinder]);

  const acceptCameraPhoto = useCallback(() => {
    if (!cameraReview || cameraBusy) return;
    const { dataUrl, source } = cameraReview;
    const epoch = threadEpochRef.current;
    setCameraBusy(true);
    prepareChatImage(dataUrl).then(({ dataUrl: sized, error }) => {
      if (threadEpochRef.current !== epoch) return;
      setCameraBusy(false);
      if (error) { showToast(error, 'error'); return; }
      closeCameraViewfinder();
      if (source === 'flock') {
        setPendingImage(sized);
        setShowImagePreview(true);
      } else if (source === 'dm') {
        setDmPendingImage(sized);
        setShowDmImagePreview(true);
      }
    });
  }, [cameraReview, cameraBusy, closeCameraViewfinder, showToast]);

  // Crop flow state
  const [cropImageSrc, setCropImageSrc] = useState(null); // raw image data URL for cropping
  const [cropZoom, setCropZoom] = useState(1);
  // Whether the picture in the cropper is wider than tall, known once it has loaded.
  const [cropWide, setCropWide] = useState(false);
  // Renders that DO happen mid-drag (a toast, a socket event) paint the ref's value, so
  // the picture never jumps back.
  const cropOffsetRef = useRef({ x: 0, y: 0 });
  // The two Edit Photo buttons reopen the cropper on a picture that is already saved and
  // centre it as they go, so the write has to stay something they can be handed.
  const setCropOffset = useCallback((next) => { cropOffsetRef.current = next; }, []);
  const cropDragRef = useRef(null);
  const cropImgRef = useRef(null);

  const handlePhotoUpload = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      showToast('Please upload a JPEG, PNG, GIF, or WebP image.', 'error');
      return;
    }
    if (file.size > PICKED_PHOTO_MAX_BYTES) {
      showToast(PICKED_PHOTO_TOO_BIG, 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setCropImageSrc(reader.result);
      setCropZoom(1);
      // A new picture opens centred, the way a new zoom does.
      cropOffsetRef.current = { x: 0, y: 0 };
      setShowPicModal(false);
    };
    reader.onerror = () => {
      console.error('[PhotoUpload] FileReader error:', reader.error);
      showToast("That photo couldn't be read. Pick another.", 'error');
    };
    reader.readAsDataURL(file);
  }, [showToast]);

  const confirmCrop = useCallback(async () => {
    const img = cropImgRef.current;
    if (!img || !cropImageSrc) return;

    // Draw cropped region to a square canvas.
    const canvas = document.createElement('canvas');
    const outputSize = AVATAR_EDGE;
    canvas.width = outputSize;
    canvas.height = outputSize;
    const ctx = canvas.getContext('2d');

    // Calculate crop area from zoom + offset
    const imgAspect = img.naturalWidth / img.naturalHeight;
    const containerSize = 280; // crop preview container
    let drawW, drawH;
    if (imgAspect > 1) {
      drawH = containerSize * cropZoom;
      drawW = drawH * imgAspect;
    } else {
      drawW = containerSize * cropZoom;
      drawH = drawW / imgAspect;
    }
    // The visible circle is centered in the container; compute source coords
    const visibleCenterX = containerSize / 2;
    const visibleCenterY = containerSize / 2;
    // The ref, not state: it is what the last pointermove wrote and what the
    // picture on screen is showing.
    const cropOffset = cropOffsetRef.current;
    const imgDrawX = (containerSize - drawW) / 2 + cropOffset.x;
    const imgDrawY = (containerSize - drawH) / 2 + cropOffset.y;
    // Source pixels
    const sx = ((visibleCenterX - containerSize / 2) - imgDrawX) / drawW * img.naturalWidth;
    const sy = ((visibleCenterY - containerSize / 2) - imgDrawY) / drawH * img.naturalHeight;
    const sSize = (containerSize / drawW) * img.naturalWidth;

    ctx.drawImage(img, sx, sy, sSize, sSize, 0, 0, outputSize, outputSize);

    const encoded = encodeAvatar(canvas);
    const blob = dataUrlToBlob(encoded);
    if (!blob) {
      showToast("That photo couldn't be read. Pick another.", 'error');
      return;
    }
    // Preview immediately, remembering what it replaces: a failed upload puts that back.
    const before = profilePicRef.current;
    setProfilePic(encoded);
    setCropImageSrc(null);

    // Upload, after any picture change still on the wire, and held to the
    // account that picked it.
    const account = currentAccount();
    try {
      const file = new File([blob], 'profile.jpg', { type: 'image/jpeg' });
      await changePicture(async (isNewest) => {
        const data = await uploadProfileImage(file, { account });
        const url = data.profile_image_url;
        if (isNewest()) setProfilePic(url.startsWith('data:') || url.startsWith('http') ? url : `${BASE_URL}${url}`);
      });
      showToast('Profile picture updated.', 'success');
    } catch (err) {
      console.error('Profile pic upload failed:', err);
      // Only if the failed preview is still what is showing: a later pick
      // that went through must not be undone by this one's failure.
      setProfilePic((cur) => (cur === encoded ? before : cur));
      showToast(userMessage(err, "That photo didn't upload. Try again."), 'error');
    }
  }, [cropImageSrc, cropZoom, showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  // Once per launch at most (the ref), and never again for a picture the
  // server has already refused (the marker): a refusal is an answer about that
  // picture, and asking again every launch would pay for the same screening
  // every time. A failure with no answer, like a dropped connection or an
  // expired session, writes no marker and the next launch tries again. The
  // marker is a flock_ key, so sign-out sweeps it (services/api.js).
  const avatarRefitTriedRef = useRef(false);
  useEffect(() => {
    const original = profilePic;
    if (avatarRefitTriedRef.current || !authUser?.id || !needsAvatarRefit(original)) return;
    avatarRefitTriedRef.current = true;
    const marker = `${authUser.id}:${original.length}`;
    if (lsGet(AVATAR_REFIT_MARKER_KEY) === marker) return;
    // Whose picture this is, taken before the redraw: a sign-out and another sign-in
    // while it drew uploaded the first person's picture onto the next account.
    const account = currentAccount();
    let ended = false;
    (async () => {
      const refit = await refitAvatar(original);
      const blob = dataUrlToBlob(refit);
      // The person may have picked a new photo while this was drawing, and
      // that one must not be overwritten by a copy of the old one.
      if (ended || !blob || profilePicRef.current !== original) return;
      try {
        await changePicture(async () => {
          if (ended || profilePicRef.current !== original) return;
          const data = await uploadProfileImage(new File([blob], 'profile.jpg', { type: 'image/jpeg' }), { account });
          const url = data?.profile_image_url;
          if (typeof url === 'string') setProfilePic((cur) => (cur === original ? url : cur));
        });
      } catch (err) {
        if (err?.status >= 400 && err?.status < 500 && err.status !== 401 && err.status !== 429) {
          lsSet(AVATAR_REFIT_MARKER_KEY, marker);
        }
        console.warn('[AvatarRefit] kept the stored avatar:', err?.status || err?.message);
      }
    })();
    return () => { ended = true; };
  }, [authUser?.id, profilePic]); // eslint-disable-line react-hooks/exhaustive-deps

  // This one drew the new avatar, closed the sheet, and sent the failure to the console.
  const generateAIAvatar = useCallback(async () => {
    const avatarStyles = ['adventurer', 'avataaars', 'bottts', 'personas', 'pixel-art'];
    const bytes = new Uint8Array(7);
    window.crypto.getRandomValues(bytes);
    const style = avatarStyles[bytes[6] % avatarStyles.length];
    const seed = Array.from(bytes.slice(0, 6), (b) => (b % 36).toString(36)).join('');
    const url = `${BASE_URL}/api/avatars/${style}/svg?seed=${seed}`;
    const previousPic = profilePic;
    setProfilePic(url);
    setShowPicModal(false);
    const account = currentAccount();

    let stillNewest = () => true;
    try {
      await changePicture(async (isNewest) => {
        stillNewest = isNewest;
        const saved = await saveProfileImageUrl(url, { account });
        // The server stores one canonical form; show the one it kept.
        if (typeof saved?.profile_image_url === 'string') {
          setProfilePic((cur) => (cur === url ? saved.profile_image_url : cur));
        }
      });
      showToast('Profile picture updated.', 'success');
    } catch (err) {
      console.error('Avatar save failed:', err);
      if (stillNewest()) setProfilePic((cur) => (cur === url ? previousPic : cur));
      // A dead session has already announced itself through api.js's own toast.
      if (err?.sessionExpired) return;
      showToast(userMessage(err, "That avatar didn't save. Try again."), 'error');
    }
  }, [profilePic, showToast, changePicture]);

  const removePhoto = useCallback(async () => {
    const previousPic = profilePic;
    setProfilePic(null);
    setShowPicModal(false);
    const account = currentAccount();
    let stillNewest = () => true;
    try {
      // After any upload still on the wire, so the removal is what stays.
      await changePicture((isNewest) => { stillNewest = isNewest; return removeProfileImage({ account }); });
      showToast('Photo removed.', 'success');
    } catch (err) {
      console.error('Photo removal failed:', err);
      // Only while the removal is still what is showing (no picture): an avatar or photo
      // picked during the wait stays.
      if (stillNewest()) setProfilePic((cur) => (cur === null ? previousPic : cur));
      if (err?.sessionExpired) return;
      showToast(userMessage(err, "That photo didn't come off. Try again."), 'error');
    }
  }, [profilePic, showToast, changePicture]);

  // Bottom Navigation — hidden only when actually on venue/admin dashboard screens
  const BottomNav = () => {
    if (currentScreen === 'venueDashboard' || currentScreen === 'adminRevenue') return null;
    if (showVenueOnboarding || showModeSelection) return null;

    const handleTabClick = (tabId) => {
      /* Tapping the tab you are already on takes you back to the top of it. */
      if (tabId === currentTab && currentScreen === 'main') {
        const el = scrollEls.current[tabId];
        if (el && el.scrollTop > 0) {
          TAB_SCROLL.set(tabId, 0);
          try { el.scrollTo({ top: 0, behavior: 'smooth' }); } catch { el.scrollTop = 0; }
        }
      }
      // The selection tick when the tab changes (iOS: selection feedback is
      // for a changed selection only), and none for the tab you are on.
      if (tabId !== currentTab) hapticSelection();
      setCurrentTab(tabId);
      setCurrentScreen('main');
      setProfileScreen('main');
      setActiveVenue(null);
      setShowConnectPanel(false);
      // Auto-load venues when switching to Discover, unless the person turned Location
      // services off.
      if (tabId === 'explore' && locationEnabled && (!mapVenuesLoaded || !userLocation)) {
        requestUserLocation();
      }
    };

    // One number over both chat lists: DM unread is server truth already and flock unread
    // is the migration 056 cursor.
    const messagesTabUnreadMessages = directMessages.reduce((sum, d) => sum + (Number(d.unread) || 0), 0)
      + flocks.reduce((sum, f) => sum + (Number(f.unread) || 0), 0);
    // An invite waits on the Messages tab, and nothing badged it: three
    // friends could invite you and the app opened to "2 flocks".
    const messagesTabInvites = pendingFlockInvites.length;
    const messagesTabUnread = messagesTabUnreadMessages + messagesTabInvites;
    // The badge is one number because the tab is one destination.
    const messagesTabParts = [];
    if (messagesTabUnreadMessages > 0) {
      messagesTabParts.push(`${messagesTabUnreadMessages > 99 ? 'more than 99' : messagesTabUnreadMessages} unread`);
    }
    if (messagesTabInvites > 0) {
      messagesTabParts.push(`${messagesTabInvites > 99 ? 'more than 99' : messagesTabInvites} ${messagesTabInvites === 1 ? 'invite' : 'invites'}`);
    }
    const messagesTabLabel = messagesTabParts.length ? `Messages, ${messagesTabParts.join(' and ')}` : undefined;

    return (
      // Landmark, not a bare div: this is the app's primary navigation and it
      // is how a screen-reader user jumps between the five screens.
      <nav aria-label="Main" style={{
        ...styles.bottomNav,
        boxShadow: 'var(--nav-shadow)',
        // No `padding` here on purpose.
      }}>
        {[
          { id: 'home', label: 'Nest' },
          { id: 'explore', label: 'Discover' },
          { id: 'calendar', label: 'Plans' },
          { id: 'chat', label: 'Messages' },
          { id: 'profile', label: 'You' },
        ].map(t => (
          <button className="hit44 main-nav-tab" key={t.id} onClick={() => handleTabClick(t.id)} data-press="tab"
            aria-current={currentTab === t.id ? 'page' : undefined}
            aria-label={t.id === 'chat' ? messagesTabLabel : undefined}
            style={{
              ...styles.navItem,
              borderRadius: 'var(--r-md)',
              padding: '8px 14px',
              position: 'relative'
            }}>
            {/* One flat red, white figures, 6.47:1. */}
            {t.id === 'chat' && messagesTabUnread > 0 && (
              <div aria-hidden="true" style={{ position: 'absolute', top: '2px', right: '6px', minWidth: '18px', height: '18px', borderRadius: 'var(--r-pill)', padding: '0 5px', boxSizing: 'border-box', backgroundColor: '#B91C1C', boxShadow: '0 0 0 2px var(--bg-nav)', color: '#ffffff', fontSize: 'var(--t-micro)', fontWeight: '700', lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{messagesTabUnread > 99 ? '99+' : messagesTabUnread}</div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              {/* The icon strokes currentColor, so this is where its colour comes from,
                  and it has to be here: `colors` is the live palette only inside
                  FlockAppInner. */}
              <div style={{ display: 'flex', color: currentTab === t.id ? colors.navy : colors.textTertiary }}>
                <NavIcon id={t.id} selected={currentTab === t.id} />
              </div>
              {/* One sign of the tab you are on: its icon and label in navy, the label at
                  600. */}
              <span style={{
                fontSize: 'var(--t-meta)',
                fontWeight: currentTab === t.id ? '600' : '500',
                color: currentTab === t.id ? colors.navy : 'var(--text-tertiary)',
                lineHeight: '16px',
                marginTop: '3px',
              }}>{t.label}</span>
            </div>
          </button>
        ))}
      </nav>
    );
  };

  // GET /api/auth/me, which is where `authUser` comes from, does not select
  // phone_discoverable.
  const [phoneDiscoverable, setPhoneDiscoverable] = useState(null);
  // Where the switch is heading while the write is out, or null.
  const [phoneDiscoveryTo, setPhoneDiscoveryTo] = useState(null);
  const phoneDiscoveryBusy = phoneDiscoveryTo !== null;
  const [phoneDiscoveryError, setPhoneDiscoveryError] = useState('');
  // Set when the server refuses because there is no usable number on the
  // account, which is the only failure with somewhere for the user to go.
  const [phoneDiscoveryNeedsNumber, setPhoneDiscoveryNeedsNumber] = useState(false);
  // The stored number, mirrored here because `authUser` is a prop that never
  // refreshes and Edit Profile has to seed its field from something current.
  const [profilePhone, setProfilePhone] = useState(authUser?.phone || '');
  // Whether there is a number to be found by at all, for Add Friends' "Let
  // friends find you" card, which sends somebody to Edit profile when not.
  const phoneOnFile = Boolean(profilePhone);
  useEffect(() => { setPhoneDiscoveryNeedsNumber(false); }, [profilePhone]);

  const loadPhoneDiscovery = useCallback(async () => {
    try {
      const data = await (takeBootRead('profile') || getUserProfile());
      setPhoneDiscoverable(Boolean(data.user?.phone_discoverable));
      setProfilePhone(data.user?.phone || '');
    } catch {
      // Leave it null. A switch that guesses its own state is worse than one
      // that admits it has not read it yet.
    }
  }, []);
  useEffect(() => { loadPhoneDiscovery(); }, [loadPhoneDiscovery]);

  const phoneDiscoveryBusyRef = useRef(false);
  // `want` is where the caller wants the switch: Add Friends' card says so (true, to turn
  // it on), and the settings row passes nothing, which flips it.
  const handleTogglePhoneDiscovery = useCallback(async (want) => {
    if (phoneDiscoveryBusyRef.current) return;
    if (typeof want === 'boolean' && phoneDiscoverable !== null && want === phoneDiscoverable) return;
    phoneDiscoveryBusyRef.current = true;
    const next = typeof want === 'boolean' ? want : !phoneDiscoverable;
    // The switch moves on the tap, except where the server is certain to say no: turning
    // it on with no number on the account.
    setPhoneDiscoveryTo(next && !profilePhone ? Boolean(phoneDiscoverable) : next);
    setPhoneDiscoveryError('');
    setPhoneDiscoveryNeedsNumber(false);
    try {
      const data = await setPhoneDiscovery(next);
      // The server's answer, not `next`: turning it on is refused outright when
      // there is no number to hash, and the switch must land where the row did.
      setPhoneDiscoverable(Boolean(data.phone_discoverable));
    } catch (err) {
      // The server writes that sentence and it is the one worth showing.
      setPhoneDiscoveryNeedsNumber(err?.status === 400);
      if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't change that. Try again."), 'error');
    } finally {
      phoneDiscoveryBusyRef.current = false;
      setPhoneDiscoveryTo(null);
    }
  }, [phoneDiscoverable, profilePhone, showToast]);

  // Edit profile, from outside the You tab: the one place a phone number is
  // added, for Add Friends' "Let friends find you" when there is none on the
  // account. The working idiom for reaching a You sub-screen (the SOS sheet's
  // "Add contacts" uses it too): the tab, the sub-screen, and the screen back
  // to 'main'.
  const openEditProfile = useCallback(() => {
    setProfileScreen('edit');
    setCurrentTab('profile');
    setCurrentScreen('main');
  }, []);
  // The app's page in Settings, in the iPhone app only: on the web there is no
  // such page, and the screen hides the button when this is undefined.
  const handleOpenAppSettings = isNativeShell() ? openAppSettings : undefined;

  // Where each server-backed switch on the settings screen is heading while its write is
  // out, keyed by the label the screen draws it with.
  const pendingSwitches = useMemo(() => ({
    ...(phoneDiscoveryTo !== null ? { [PHONE_DISCOVERY_SWITCH]: phoneDiscoveryTo } : {}),
    ...(birdieConsentTo !== null ? { [BIRDIE_CONSENT_SWITCH]: birdieConsentTo } : {}),
  }), [phoneDiscoveryTo, birdieConsentTo]);

  // --- Blocked accounts ---
  const loadBlockedUsers = useCallback(async () => {
    setBlockedLoading(true);
    setBlockedError('');
    try {
      const data = await (takeBootRead('blocks') || getBlockedUsers());
      const list = data.blocked || [];
      setBlockedUsers(list);
      // Re-seed rather than merge. This response is the server's whole answer,
      // so an id missing from it is an id that is no longer blocked.
      blockedIdsRef.current = new Set(list.map(b => String(b.user_id)));
    } catch (err) {
      // A failed load must never render as "you have not blocked anyone".
      // That is a claim about the user's data and it would be the wrong one.
      setBlockedError(userMessage(err, 'Could not load your blocked accounts.'));
    } finally {
      setBlockedLoading(false);
    }
  }, []);

  // Seed the block set once at start.
  useEffect(() => { loadBlockedUsers(); }, [loadBlockedUsers]);

  const handleUnblock = useCallback(async (user) => {
    const id = String(user.user_id);
    // Null, not a pronoun: "They was already unblocked" is what a fallback of
    // 'They' produces in the second branch.
    const who = user.name || null;
    setUnblockingId(id);
    try {
      await unblockUser(user.user_id);
      setBlockedUsers(prev => prev.filter(b => String(b.user_id) !== id));
      blockedIdsRef.current.delete(id);
      // And back within reach of a contacts check.
      contactsBlockedRef.current.delete(id);
      setUnblockTarget(null);
      showToast(who ? `${who} can contact you again` : 'Unblocked');
    } catch (err) {
      if (err?.status === 404) {
        // Already unblocked somewhere else. Leaving the row would be the one
        // wrong state here: it would claim a block that no longer exists.
        setBlockedUsers(prev => prev.filter(b => String(b.user_id) !== id));
        blockedIdsRef.current.delete(id);
        contactsBlockedRef.current.delete(id);
        setUnblockTarget(null);
        showToast(who ? `${who} was already unblocked` : 'Already unblocked');
      } else {
        // The block is still in force, so the row stays exactly as it was and
        // goes back to offering Unblock. Nothing is removed on a guess.
        showToast(userMessage(err, 'Could not unblock. Try again.'), 'error');
      }
    } finally {
      setUnblockingId(null);
    }
  }, [showToast]);

  // Everything the client has to forget the moment a block lands.
  const onUserUpdated = useCallback((patch) => { if (onUserPatch) onUserPatch(patch); }, [onUserPatch]);

  const handleUserBlocked = useCallback((blockedId, { keepDmOpen = false } = {}) => {
    const id = String(blockedId);
    blockedIdsRef.current.add(id);
    if (keepDmOpen && String(selectedDmId) === id) {
      // Empty the thread but leave the row.
      setDirectMessages(prev => prev.map(d => (String(d.userId) === id
        ? { ...d, messages: [], unread: 0 }
        : d)));
    } else {
      // Drop the blocked user's DM thread and leave their conversation.
      setDirectMessages(prev => prev.filter(d => String(d.userId) !== id));
      if (String(selectedDmId) === id) {
        setSelectedDmId(null);
        setCurrentScreen('main');
      }
    }
    // Logged, so a history read already in flight when the block landed
    // cannot bring their messages back (retractionsRef).
    noteRetraction(retractionsRef, { senderId: id });
    // The server hides their messages from the next fetch; this is the copy already
    // rendered, and their seat in the roster.
    setFlocks(prev => prev.map(f => {
      // Their words inside other people's rows go too: a reply that quotes one of their
      // messages, and a pin of one in the bar over the chat.
      const theirs = new Set((f.messages || []).filter(m => String(m.senderId) === id).map(m => String(m.id)));
      // And by the author ID a quote and a pin carry (mapFlockRow, the pin payload).
      const them = new Set([id]);
      // Their reactions on OTHER people's messages go too.
      const messages = Array.isArray(f.messages)
        ? f.messages
          .filter(m => String(m.senderId) !== id)
          .map(m => (m.reply_to && (theirs.has(String(m.reply_to.id)) || saidByAny(m.reply_to.senderId, them)) ? { ...m, reply_to: null } : m))
          .map(m => {
            if (!Array.isArray(m.reactions)) return m;
            const kept = m.reactions.filter(r => String(r && r.user_id) !== id);
            return kept.length === m.reactions.length ? m : { ...m, reactions: kept };
          })
        : null;
      const members = Array.isArray(f.members) ? f.members.filter(m => String(m.id) !== id) : null;
      // Off the asked count too, as the next roster read leaves them off it.
      const askedIds = Array.isArray(f.askedIds) ? f.askedIds.filter(a => a !== id) : null;
      const pins = Array.isArray(f.pins)
        ? f.pins.filter(p => !theirs.has(String(p.messageId != null ? p.messageId : p.id)) && !saidByAny(p.senderId, them))
        : null;
      const msgChanged = messages && (messages.length !== f.messages.length
        || messages.some((m, i) => m !== f.messages[i]));
      const memChanged = members && members.length !== f.members.length;
      const askedChanged = askedIds && askedIds.length !== f.askedIds.length;
      const pinChanged = pins && pins.length !== f.pins.length;
      if (!msgChanged && !memChanged && !askedChanged && !pinChanged) return f;
      return { ...f, ...(msgChanged ? { messages } : {}), ...(memChanged ? { members } : {}), ...(askedChanged ? { askedIds } : {}), ...(pinChanged ? { pins } : {}) };
    }));
    // The reply bar too, if it was quoting them.
    setFlockReplyingTo(cur => (cur && String(cur.senderId) === id ? null : cur));
    setFriendsPulses(prev => prev.filter(p => String(p.id) !== id));
    // Friend-finding lists hold a name and a face too, and a search result or a
    // pending request is one of the places you are most likely to block from.
    setPendingRequests(prev => prev.filter(r => String(r.id) !== id));
    setOutgoingRequests(prev => prev.filter(r => String(r.id) !== id));
    setAddFriendsResults(prev => prev.filter(u => String(u.id) !== id));
    setFriendSuggestions(prev => prev.filter(u => String(u.id) !== id));
    setConnectResults(prev => prev.filter(u => String(u.id) !== id));
    relationshipWrittenRef.current.now += 1;
    relationshipWrittenRef.current.at.set(id, relationshipWrittenRef.current.now);
    decliningRef.current.forEach((waiting, key) => {
      if (String(key) !== id) return;
      clearTimeout(waiting.timer);
      decliningRef.current.delete(key);
    });
    setDecliningRequests(prev => prev.filter(r => String(r.id) !== id));
    // The contacts and phone-lookup rows render the same avatar and Add button.
    setContactsUsers(prev => (Array.isArray(prev) ? prev.filter(u => String(u.id) !== id) : prev));
    forgetContactsMatch(authUser?.id, id);
    contactsBlockedRef.current.add(id);
    setPhoneLookupUsers(prev => (Array.isArray(prev) ? prev.filter(u => String(u.id) !== id) : prev));
    // And the status pill, so the id cannot reappear wearing "Friends".
    setFriendStatuses(prev => { if (!prev || !(id in prev)) return prev; const next = { ...prev }; delete next[id]; return next; });
    // The server stops sending either the moment the block lands, so the last one
    // received would otherwise stay on the map for the rest of the session.
    setFlockMemberLocations(prev => withoutPersonPin(prev, id));
    if (keepDmOpen && String(selectedDmId) === id) setDmMemberLocation(null);
    // Then ask the server, so the counts under the roster are its numbers rather than our
    // subtraction.
    if (selectedFlockId) {
      refreshFlockRoster(selectedFlockId);
      loadFlockMessages(selectedFlockId, { keepOlder: true });
    }
    // Refresh the blocked list from the server too.
    loadBlockedUsers();
  }, [selectedDmId, selectedFlockId, refreshFlockRoster, loadBlockedUsers, loadFlockMessages, authUser?.id]);

  // Open the person card. Callers hand over exactly what their own row already
  // renders; anything missing stays missing rather than being fetched.
  const openUserProfile = useCallback((person) => {
    if (!person || person.id == null) return;
    setProfileBlockStep(false);
    setProfileBlocking(false);
    setUserProfileTarget({
      id: person.id,
      name: person.name || 'This person',
      image: person.image || null,
    });
    // The bio arrives lazily; the sheet is complete without it.
    setUserProfileCard({ forId: person.id, status: 'loading', bio: null });
    getUserCard(person.id)
      .then((card) => {
        setUserProfileCard(prev => {
          if (String(prev.forId) !== String(person.id)) return prev;
          const bio = card && typeof card.bio === 'string' && card.bio.trim() ? card.bio.trim() : null;
          return { forId: person.id, status: 'done', bio };
        });
      })
      .catch(() => {
        setUserProfileCard(prev => (String(prev.forId) !== String(person.id) ? prev : { forId: person.id, status: 'done', bio: null }));
      });
  }, []);

  const closeUserProfile = useCallback(() => {
    if (profileBlocking) return;
    setUserProfileTarget(null);
    setProfileBlockStep(false);
  }, [profileBlocking]);
  // The grabber on the person card pulls it down to close it, with the same close and the
  // same refusal while a block is being sent (hooks/useSheetDrag.js).
  const personSheetDrag = useSheetDrag(closeUserProfile, { enabled: !profileBlocking });

  const confirmProfileBlock = useCallback(async () => {
    const person = userProfileTarget;
    if (!person || person.id == null) return;
    setProfileBlocking(true);
    try {
      await blockUser(person.id);
      handleUserBlocked(person.id);
      showToast(`${person.name} blocked`);
      setUserProfileTarget(null);
      setProfileBlockStep(false);
    } catch (err) {
      showToast(userMessage(err, 'Could not block. Try again.'), 'error');
    } finally {
      setProfileBlocking(false);
    }
  }, [userProfileTarget, handleUserBlocked, showToast]);

  // --- Safety handlers ---
  const loadTrustedContacts = useCallback(async () => {
    try {
      setSafetyLoading(true);
      setTrustedContactsError('');
      const data = await getTrustedContacts();
      setTrustedContacts(data.contacts || []);
      setTrustedContactsLoaded(true);
    } catch (err) {
      // A console warning is not a user interface. The screen now says the
      // read failed and offers the retry, and the list already on screen (if
      // any) is left alone rather than deleted by a failed refresh.
      console.warn('Failed to load trusted contacts:', err);
      setTrustedContactsError(userMessage(err, "Your trusted contacts couldn't be loaded."));
    } finally {
      setSafetyLoading(false);
    }
  }, []);

  // The sheet counts contacts to decide what it can offer, so the moment it is opened is
  // the moment that count has to be true.
  const sosContactRetryRef = useRef(0);
  useEffect(() => {
    if (!showSOS) { sosContactRetryRef.current = 0; return undefined; }
    if (trustedContactsLoaded || safetyLoading) return undefined;
    if (sosContactRetryRef.current >= 3) return undefined;
    const attempt = sosContactRetryRef.current;
    sosContactRetryRef.current += 1;
    const t = setTimeout(() => loadTrustedContacts(), attempt === 0 ? 0 : 2000 * attempt);
    return () => clearTimeout(t);
  }, [showSOS, trustedContactsLoaded, safetyLoading, loadTrustedContacts]);

  const handleEditContact = useCallback((contact) => {
    setEditingContact(contact);
    setNewContact({ name: contact.contact_name, phone: contact.contact_phone, email: contact.contact_email || '', relationship: contact.relationship || '' });
    setShowAddContact(true);
  }, []);

  const handleSaveContact = useCallback(async () => {
    if (!newContact.name.trim() || !newContact.phone.trim()) {
      showToast('Name and phone are required', 'error');
      return;
    }
    if (!newContact.email.trim()) {
      showToast('Email is required to send alerts', 'error');
      return;
    }
    try {
      setSafetyLoading(true);
      if (editingContact) {
        await updateTrustedContact(editingContact.id, newContact);
        showToast('Contact updated');
      } else {
        await addTrustedContact(newContact);
        showToast('Trusted contact added');
      }
      setNewContact({ name: '', phone: '', email: '', relationship: '' });
      setShowAddContact(false);
      setEditingContact(null);
      loadTrustedContacts();
    } catch (err) {
      showToast(userMessage(err, 'Failed to save contact'), 'error');
    } finally {
      setSafetyLoading(false);
    }
  }, [newContact, editingContact, showToast, loadTrustedContacts]);

  const handleDeleteContact = useCallback(async (contactId) => {
    // One mis-tap must not remove an emergency contact; Unblock has this
    // confirm and the stakes here are strictly higher.
    if (typeof window !== 'undefined' && !window.confirm('Remove this trusted contact? They will no longer get your emergency alerts.')) return;
    try {
      await deleteTrustedContact(contactId);
      setTrustedContacts(prev => prev.filter(c => c.id !== contactId));
      showToast('Contact removed');
    } catch (err) {
      // 404 "Contact not found" means it is already gone, most often removed
      // on another device while this list sat open. That is the outcome the
      // tap asked for, and every retry would 404 again, so the row leaves the
      // list the same way a withdrawn friend request does.
      if (err?.status === 404) {
        setTrustedContacts(prev => prev.filter(c => c.id !== contactId));
        showToast('Contact removed');
        return;
      }
      // Any other failure keeps the row and says why: the server's sentence
      // when it wrote one, or api.js's plain line for a dropped connection.
      showToast(userMessage(err, 'Could not remove that contact. Try again.'), 'error');
    }
  }, [showToast]);

  // The alert has already gone out with no location.
  const [sosFollowUp] = useState(() => createSosFollowUp(
    () => getSosPosition(SOS_FOLLOW_UP_FIX_MS, 0),
    sendEmergencyAlert,
  ));
  const cancelSosLocationFollowUp = useCallback(() => {
    sosFollowUp.cancel();
  }, [sosFollowUp]);
  useEffect(() => () => cancelSosLocationFollowUp(), [cancelSosLocationFollowUp]);

  // `alertId` is the alert the fix belongs to, as the server answered it.
  const startSosLocationFollowUp = useCallback((alertId) => {
    const sentAt = Date.now();
    // `sentAt` stays for the log line.
    sosFollowUp.start(alertId, {
      onSent: (data) => {
        // Still a live alert, and possibly the send that first reached a
        // contact, so the stand-down band is kept current with it.
        rememberSosAlert(Date.now(), Number(data?.contactsAlerted) > 0);
        showToast('Your location has been sent to your contacts');
      },
      // The person already said they are OK, here or on another phone, and the server
      // refused the location for that reason.
      onWithdrawn: () => {
        rememberSosAlert(0);
        showToast('You already said you are OK, so your location was not sent.');
      },
      // The alert itself was delivered, so this is a smaller failure than it
      // sounds and the copy has to say which half worked.
      onFailed: () => {
        showToast('Could not send your location. Your alert already went out.', 'error');
      },
    }).then(() => {
      if (Date.now() - sentAt > SOS_FOLLOW_UP_FIX_MS + 5000) console.warn('[SOS] the location follow-up took longer than its chase');
    });
  }, [sosFollowUp, showToast, rememberSosAlert]);

  const handleEmergencyAlert = useCallback(async () => {
    if (trustedContacts.length === 0 && trustedContactsLoaded) {
      showToast("Add a trusted contact first. It's under You, then SOS and safety.", 'error');
      return;
    }
    // A fresh press supersedes any location follow-up still chasing the last one.
    cancelSosLocationFollowUp();
    setSosAlertSending(true);
    try {
      // Nothing is worth that in an emergency.
      hapticAlarm();
      // Whose alert this is, taken before the wait for a fix: a sign-out and
      // another sign-in in those seconds must not send it from the next account.
      const account = currentAccount();
      const first = geolocationAvailable() ? await getSosPosition(SOS_FIRST_FIX_MS, 60000) : { coords: null, denied: false };
      const loc = first.coords;
      // `fresh` says this is somebody pressing SOS, not the location chase,
      // so after "I'm OK" the server holds it only for the one minute floor
      // and not the two minutes it keeps for an older build's untagged chase.
      const data = await sendEmergencyAlert({
        latitude: loc?.latitude,
        longitude: loc?.longitude,
        accuracy: loc?.accuracy,
        includeLocation: !!loc,
        fresh: true,
        account,
      });
      // There is now something to withdraw. Recorded before the toast so a
      // render triggered by the toast already knows. A 200 means at least one
      // contact's email was accepted; the server answers 502 otherwise.
      rememberSosAlert(Date.now(), true);
      const sent = data.message || 'Emergency alert sent';
      // No promise about the follow-up here: it may never arrive, and a safety screen is
      // the last place to write a cheque the next sixty seconds might not cash.
      showToast(loc ? sent : `${sent}. Your location was not available.`);
      setShowSOS(false);
      // Skip the chase when there is nothing to chase: no geolocation at all, or a
      // permission the user has already refused.
      if (!loc && !first.denied && geolocationAvailable()) startSosLocationFollowUp(data.alertId);
    } catch (err) {
      // The server sends that flag only for an alert that reached contacts.
      if (err?.status === 429 && err?.data?.alreadySent === true) rememberSosAlert(Date.now(), true);
      if (err?.status === 502) rememberSosAlert(Date.now(), false);
      const line = userMessage(err, 'Failed to send alert');
      // The most likely 1am failure gets the same guidance as the rest.
      showToast((err?.isNetworkError || err?.isTimeout)
        ? `${line} Nobody has been alerted. Call 911 if you need help now.`
        : line, 'error');
    } finally {
      setSosAlertSending(false);
    }
  }, [trustedContacts, trustedContactsLoaded, showToast, startSosLocationFollowUp, cancelSosLocationFollowUp, rememberSosAlert]);

  /*
     This handler's whole job is to be honest about which of those happened.

     The person has said they are OK, so nothing from that chase may go out,
     even if this request then fails. A follow-up already on the wire cannot
     be recalled, so the stand-down waits for it and goes second: the server
     then counts it among the alerts it withdraws, rather than the follow-up
     landing after the all-clear. */
  const handleStandDown = useCallback(async () => {
    setSosStandingDown(true);
    cancelSosLocationFollowUp();
    // Whose alert this stands down, taken before the wait for a follow-up on
    // the wire: after a sign-out and another sign-in it withdrew the next
    // account's live alert and sent its contacts an all-clear.
    const account = currentAccount();
    try {
      await sosFollowUp.settled();
      const data = await cancelEmergencyAlert({ account });
      rememberSosAlert(0);
      showToast(data.message || 'Your contacts have been told you are OK');
      setShowSOS(false);
    } catch (err) {
      if (err?.data?.nothingToCancel) {
        rememberSosAlert(0);
        showToast(userMessage(err, 'There is no recent alert to stand down.'));
        return;
      }
      // api.js replaces the message on 502/503/504 with "Flock's servers are
      // having a moment. Try again in a minute." That is the right generic copy
      // for a gateway, and it is the wrong sentence for this one endpoint: the
      // server's own 502 body says the contacts still have the alert and to
      // CALL them. Telling somebody to wait a minute instead, while people who
      // think they are in danger sit with an un-withdrawn alarm, is the one
      // substitution on this screen that could matter.
      const serverSaid = typeof err?.data?.error === 'string' ? err.data.error : null;
      if (!serverSaid && err?.isNetworkError) {
        showToast(SOS_STAND_DOWN_UNREACHED, 'error');
        return;
      }
      showToast(serverSaid || userMessage(err, "That didn't send. Your contacts still have your alert, so call them."), 'error');
    } finally {
      setSosStandingDown(false);
    }
  }, [rememberSosAlert, showToast, cancelSosLocationFollowUp, sosFollowUp]);

  const handleExportData = useCallback(async () => {
    const held = exportHeldRef.current;
    setExportingData(true);
    setExportError('');
    try {
      let payload;
      let deliverExport;
      if (held) {
        ({ payload, deliverExport } = held);
      } else {
        payload = await exportMyData(exportPassword || undefined);
        // Fetched here rather than imported at the top of the file.
        ({ deliverExport } = await import('./services/dataExport'));
      }
      const how = await deliverExport(payload);
      if (how === 'needs-tap') {
        exportHeldRef.current = { payload, deliverExport };
        setExportReady(true);
        return;
      }
      if (how === 'cancelled') {
        // They saw the share sheet and said no. The export slot is spent, so
        // say what happened rather than closing the sheet on a success toast.
        if (held) { setExportError('Nothing was saved. Tap Save my data to open the share sheet again.'); return; }
        setExportError('Nothing was saved. Tap Get my data to open the share sheet again.');
        return;
      }
      exportHeldRef.current = null;
      setExportReady(false);
      setShowExportData(false);
      setExportPassword('');
      // Say which of the three actually happened.
      showToast(
        how === 'shared' ? 'Your data is ready to save.'
          : how === 'downloaded' ? 'Your data has been downloaded.'
            : 'Your data was copied to your clipboard. Paste it somewhere safe.'
      );
    } catch (err) {
      const reauth = err?.data?.reauthRequired;
      if (err?.status === 429) {
        // A lockout or the export meter. The server's sentence names which;
        // this used to fall into the "password is not right" branch.
        setExportError(userMessage(err, 'Too many tries. Wait a few minutes and try again.'));
      } else if (reauth === 'reauth') {
        // The sheet says what to do and offers the account's own sign-in in place
        // (components/auth/OAuthReconfirm.js), so there is no second sentence to put
        // under it.
        setExportNeedsReauth(true);
        setExportError('');
      } else if (reauth === 'password') {
        setExportError(exportPassword
          ? 'That password is not right. Try again.'
          : 'Enter your password to confirm it is you.');
      } else if (err?.sessionExpired) {
        setShowExportData(false);
      } else {
        setExportError(userMessage(err, "That didn't work. Try again in a moment."));
      }
    } finally {
      setExportingData(false);
    }
  }, [exportPassword, showToast]);

  // A held export does not outlive the sheet: it is every message and every
  // contact in one object, and closing the sheet is the person saying no.
  useEffect(() => {
    if (showExportData) return;
    exportHeldRef.current = null;
    setExportReady(false);
  }, [showExportData]);

  const handleShareLocationWithContacts = useCallback(async () => {
    if (trustedContacts.length === 0) {
      if (!trustedContactsLoaded) {
        showToast("Your trusted contacts couldn't be loaded, so your location has not been shared.", 'error');
        loadTrustedContacts();
        return;
      }
      showToast("Add a trusted contact first. It's under You, then SOS and safety.", 'error');
      return;
    }
    if (!geolocationAvailable()) {
      showToast('Location not supported', 'error');
      return;
    }
    setSosAlertSending(true);
    try {
      // Taken before the wait for a fix, as the SOS alert does.
      const account = currentAccount();
      const pos = await new Promise((resolve, reject) => {
        getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
      });
      const data = await shareLocationWithContacts({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        account,
      });
      showToast(data.message || 'Location shared');
      setShowSOS(false);
    } catch (err) {
      // GeolocationPositionError codes are numbers (1 denied, 2 unavailable, 3 timeout).
      if (typeof err?.code === 'number') {
        showToast(err.code === 1
          ? 'Flock needs location permission to share where you are.'
          : "Couldn't get a location fix. Try again in a moment.", 'error');
      } else {
        showToast(userMessage(err, "That didn't send. Try again."), 'error');
      }
    } finally {
      setSosAlertSending(false);
    }
  }, [trustedContacts, trustedContactsLoaded, loadTrustedContacts, showToast]);

  // Closing Birdie brings it straight back.
  const SafetyButton = () => safetyOn && currentScreen === 'main' && currentTab !== 'profile' && !showSOS && (aiChatMode === 'bubble' || aiChatMode === 'inline') && (
    <div
      className="fab-corner"
      role="button"
      tabIndex={0}
      aria-label="Safety and emergency SOS"
      onPointerDown={(e) => handleFabPointerDown(e, 'sos')}
      onPointerMove={handleFabPointerMove}
      onPointerUp={(e) => { const wasDrag = handleFabPointerUp(e); if (!wasDrag) setShowSOS(true); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShowSOS(true); } }}
      style={{
        position: 'absolute',
        ...cornerStyle(sosCorner, FAB_EDGE),
        width: '52px',
        height: '52px',
        zIndex: 20,
        touchAction: 'none',
        cursor: 'grab',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="fab-press" style={{
        width: '52px',
        height: '52px',
        borderRadius: 'var(--r-pill)',
        border: 'none',
        background: colors.red,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxShadow: '0 1px 3px rgba(0,0,0,0.15)',
        pointerEvents: 'none',
      }}>
        {/* Cream rather than pure white: the mark is a Flock asset and this is the app's
            own off-white, which is what every other cream surface uses. */}
        {Icons.safetyBirds('#f1ede0', 30)}
      </div>
    </div>
  );

  // Confirm your email lives in ./components/VerifyEmailSheet.js now. It was
  // declared here and mounted as an element, which rebuilt its type on every
  // render and made DialogBehavior grab focus again each time. Its props are
  // built in the object below the render helpers.


  // Every prop below is the same state/handler the inline modal used; behavior is
  // unchanged.
  const SOSModal = () => showSOS && (
    <EmergencySheet
      contactCount={trustedContacts.length}
      contactsUnknown={!trustedContactsLoaded}
      armed={sosArmed}
      onArmedChange={setSosArmed}
      sending={sosAlertSending}
      onAlertContacts={handleEmergencyAlert}
      onShareLocation={handleShareLocationWithContacts}
      onAddContacts={() => {
        /* This is the one control offered when somebody has no trusted contacts at all,
           on the safety surface, so it is reachable by every new account. */
        setShowSOS(false);
        setProfileScreen('safety');
        setCurrentTab('profile');
        setCurrentScreen('main');
        loadTrustedContacts();
      }}
      alertLive={sosAlertLive}
      contactsAlerted={sosContactsReached}
      standingDown={sosStandingDown}
      onStandDown={handleStandDown}
      onClose={() => { setSosArmed(false); setShowSOS(false); }}
    />
  );

  // Profile Pic Modal
  const ProfilePicModal = () => showPicModal && (
    <div style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
            <DialogBehavior onClose={() => setShowPicModal(false)} label="Profile photo" />
      <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '20px', width: '100%', maxWidth: '280px' }}>
        <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: '0 0 16px', textAlign: 'center' }}>Profile Picture</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <label style={{ ...styles.gradientButton, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', cursor: 'pointer' }}>
            {Icons.camera('white', 16)} Upload Photo
            <input type="file" accept="image/*" onChange={handlePhotoUpload} style={{ display: 'none' }} />
          </label>
          <button className="hit44 glass-btn glass-secondary" onClick={generateAIAvatar} style={{ ...styles.gradientButton, background: 'var(--bg-card-solid)', color: colors.navy, border: `2px solid ${colors.navy}`, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>{Icons.robot(colors.navy, 16)} Generate AI Avatar</button>
          {profilePic && (
            <button className="hit44 glass-btn glass-secondary" onClick={removePhoto} style={{ ...styles.gradientButton, background: 'var(--bg-card-solid)', color: colors.redText, border: '2px solid var(--border-mid)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>Remove photo</button>
          )}
          <button className="hit44 glass-btn glass-secondary" onClick={() => setShowPicModal(false)} style={{ background: 'none', border: 'none', color: 'var(--text-tertiary)', padding: '8px', cursor: 'pointer' }}>Cancel</button>
        </div>
      </div>
    </div>
  );

  // Crop modal — shown after selecting a photo, before uploading
  const CropModal = () => cropImageSrc && (
    <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.9)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', zIndex: 60, padding: '16px' }}>
      {/* Called as CropModal(), not mounted as <CropModal />, so this marker sits at a
          stable position in the parent tree and does not re-grab focus on every render. */}
      <DialogBehavior onClose={() => setCropImageSrc(null)} label="Crop photo" />
      <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'white', margin: '0 0 16px', textAlign: 'center' }}>Crop Photo</h2>

      {/* Crop area — circular preview */}
      <div
        style={{ width: '280px', height: '280px', borderRadius: '50%', overflow: 'hidden', position: 'relative', cursor: 'grab', border: '3px solid rgba(255,255,255,0.3)', touchAction: 'none' }}
        onPointerDown={(e) => {
          cropDragRef.current = { startX: e.clientX - cropOffsetRef.current.x, startY: e.clientY - cropOffsetRef.current.y };
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) { /* synthetic/stale pointer ids */ }
          e.currentTarget.style.cursor = 'grabbing';
        }}
        onPointerMove={(e) => {
          if (!cropDragRef.current) return;
          // The move writes the ref and the element, and asks for no render.
          cropOffsetRef.current = { x: e.clientX - cropDragRef.current.startX, y: e.clientY - cropDragRef.current.startY };
          const img = cropImgRef.current;
          if (img) img.style.transform = `translate(calc(-50% + ${cropOffsetRef.current.x}px), calc(-50% + ${cropOffsetRef.current.y}px)) scale(${cropZoom})`;
        }}
        onPointerUp={(e) => { cropDragRef.current = null; e.currentTarget.style.cursor = 'grab'; }}
        onWheel={(e) => { e.preventDefault(); setCropZoom(z => Math.max(0.5, Math.min(4, z + (e.deltaY > 0 ? -0.1 : 0.1)))); }}
      >
        <img
          ref={cropImgRef}
          src={cropImageSrc}
          alt="Crop"
          draggable={false}
          onLoad={(e) => setCropWide(e.currentTarget.naturalWidth > e.currentTarget.naturalHeight)}
          style={{
            position: 'absolute',
            top: '50%', left: '50%',
            transform: `translate(calc(-50% + ${cropOffsetRef.current.x}px), calc(-50% + ${cropOffsetRef.current.y}px)) scale(${cropZoom})`,
            maxWidth: 'none', maxHeight: 'none',
            // The same fit confirmCrop draws: by height when wide, else by width.
            width: cropWide ? 'auto' : '100%', height: cropWide ? '100%' : 'auto',
            objectFit: 'contain',
            pointerEvents: 'none',
          }}
        />
      </div>

      {/* Zoom slider */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '16px', width: '280px' }}>
        <span style={{ fontSize: 'var(--t-body)', color: 'white' }}>-</span>
        <input aria-label="Zoom" type="range" min="0.5" max="4" step="0.05" value={cropZoom} onChange={(e) => setCropZoom(parseFloat(e.target.value))} style={{ flex: 1, accentColor: colors.steel }} />
        <span style={{ fontSize: 'var(--t-body)', color: 'white' }}>+</span>
      </div>

      {/* Action buttons */}
      <div style={{ display: 'flex', gap: '12px', marginTop: '20px', width: '280px' }}>
        <button className="hit44 glass-btn glass-secondary" onClick={() => setCropImageSrc(null)} style={{ flex: 1, padding: '14px', borderRadius: 'var(--r-md)', border: '1px solid rgba(255,255,255,0.2)', backgroundColor: 'transparent', color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Cancel</button>
        <button className="hit44 glass-btn glass-navy" onClick={confirmCrop} style={{ flex: 1, padding: '14px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Confirm</button>
      </div>
    </div>
  );

  // Handler for admin mode — verified via user role from backend
  const handleAdminModeSelect = () => {
    if (authUser?.role === 'admin') {
      // Same as openAdminDashboard: a venue read in flight no longer answers.
      venueRouteGenRef.current += 1;
      rememberMode('admin');
      setUserMode('admin');
      setShowModeSelection(false);
      setShowAdminPrompt(false);
      setCurrentScreen('adminRevenue');
    } else {
      showToast('Admin access denied', 'error');
      setShowAdminPrompt(false);
    }
  };

  // Admin Access Modal - role-based, no password needed
  const adminPromptModal = showAdminPrompt && (
    <div style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
            <DialogBehavior onClose={() => setShowAdminPrompt(false)} label="Admin access" />
      <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '20px', width: '100%', maxWidth: '280px' }}>
        <div style={{ textAlign: 'center', marginBottom: '16px' }}>
          <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 8px' }}>
            {Icons.shield(colors.navy, 24)}
          </div>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: 0 }}>Admin Access</h2>
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '4px 0 0' }}>{authUser?.role === 'admin' ? 'Switch to admin mode?' : 'Admin access is restricted'}</p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="hit44 glass-btn glass-secondary" onClick={() => setShowAdminPrompt(false)} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', fontWeight: '600', cursor: 'pointer' }}>Cancel</button>
          {authUser?.role === 'admin' && (
            <button className="hit44 glass-btn glass-navy" onClick={handleAdminModeSelect} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', cursor: 'pointer' }}>Access</button>
          )}
        </div>
      </div>
    </div>
  );

  // New DM Modal - Friend Selector (searches real users via API)
  const [dmModalResults, setDmModalResults] = useState([]);
  const [dmModalSearching, setDmModalSearching] = useState(false);
  const [dmSearchError, setDmSearchError] = useState('');
  const dmModalTimerRef = useRef(null);

  const dmModalSeqRef = useRef(0);
  const handleDmSearch = useCallback((val) => {
    setDmSearchText(val);
    if (dmModalTimerRef.current) clearTimeout(dmModalTimerRef.current);
    // See handleInviteSearch: only the latest query's answer counts.
    const mine = ++dmModalSeqRef.current;
    if (val.trim().length < 1) { setDmModalResults([]); setDmSearchError(''); setDmModalSearching(false); return; }
    setDmModalSearching(true);
    setDmSearchError('');
    dmModalTimerRef.current = setTimeout(async () => {
      try {
        const data = await searchUsers(val.trim());
        if (mine !== dmModalSeqRef.current) return;
        setDmModalResults(data.users || []);
        setDmSearchError('');
      } catch (err) {
        if (mine !== dmModalSeqRef.current) return;
        // See handleInviteSearch: a failed search is not an empty result.
        setDmModalResults([]);
        setDmSearchError(userMessage(err, 'Search is not responding. Try again in a moment.'));
      }
      finally { if (mine === dmModalSeqRef.current) setDmModalSearching(false); }
    }, 400);
  }, []);

  // The code the sheet's and the panel's invite sends (inviteFromSearch).
  useEffect(() => {
    if ((showNewDmModal || showConnectPanel) && !myFriendCodeRef.current) loadMyFriendCode();
  }, [showNewDmModal, showConnectPanel, loadMyFriendCode]);

  // Load suggested users when DM modal opens
  useEffect(() => {
    if (showNewDmModal && suggestedUsers.length === 0) loadSuggestedUsers();
  }, [showNewDmModal, suggestedUsers.length, loadSuggestedUsers]);

  const startNewDmWithUser = useCallback((user) => {
    // Find existing DM by user ID or create a new local entry
    const existingDm = directMessages.find(dm => dm.userId === user.id);
    if (existingDm) {
      setSelectedDmId(existingDm.userId);
    } else {
      // The request goes with the first message now (sendWithRequest), so what is read
      // here is only where the two of you stand, for the line the empty thread shows.
      if (friendStatusesRef.current[user.id] !== 'accepted') settleFromServer(user);
      // Un-delete if previously deleted
      if (deletedDmUserIds.includes(user.id)) {
        const updated = deletedDmUserIds.filter(id => id !== user.id);
        setDeletedDmUserIds(updated);
        try { localStorage.setItem('flock_deleted_dms', JSON.stringify(updated)); } catch {}
      }
      const newDm = {
        userId: user.id,
        name: user.name,
        image: user.profile_image_url || null,
        messages: [],
        lastMessage: null,
        unread: 0,
        // Only this device knows about the thread until something is stored in it: GET
        // /api/dm lists a pair once it has a message and not before.
        localOnly: true,
        startedAt: retractionsRef.current.seq,
      };
      setDirectMessages(prev => [newDm, ...prev]);
      setSelectedDmId(user.id);
      // A message of yours may be waiting with them already: the thread was
      // deleted here, or it was written on another device. The list names it.
      if (friendStatusesRef.current[user.id] !== 'accepted' && loadDmConversationsRef.current) loadDmConversationsRef.current();
    }
    setShowNewDmModal(false);
    setDmSearchText('');
    setDmModalResults([]);
    setCurrentScreen('dmDetail');
  }, [directMessages, deletedDmUserIds, settleFromServer]);

  // The chat is opened the way Message opens it everywhere else, so it has their name and
  // photo before anybody has written in it.
  const startNewDmWithUserRef = useRef(startNewDmWithUser);
  startNewDmWithUserRef.current = startNewDmWithUser;
  const onYouPage = currentTab === 'profile' && currentScreen === 'main';
  useEffect(() => {
    if (!pushNewFriendId || !authUser?.id) return undefined;
    if (!onYouPage) { setPushNewFriendId(null); return undefined; }
    let left = false;
    getFriends()
      .then((d) => {
        if (left) return;
        const friend = (Array.isArray(d.friends) ? d.friends : []).find((f) => String(f.id) === String(pushNewFriendId));
        setPushNewFriendId(null);
        if (!friend) return;
        setFriendStatuses((prev) => ({ ...prev, [friend.id]: 'accepted' }));
        setCurrentTab('chat');
        startNewDmWithUserRef.current(friend);
      })
      .catch(() => { if (!left) setPushNewFriendId(null); });
    return () => { left = true; };
  }, [pushNewFriendId, authUser?.id, onYouPage]);

  // The New Message sheet lives in ./components/NewDmModal.js now.

  // DM Detail Screen - Inline JSX to prevent focus loss on input
  const selectedDm = directMessages.find(d => d.userId === selectedDmId);
  // Known not to be friends, so the first message goes with a friend request
  // (sendWithRequest). Not known yet says nothing.
  const dmFirstMessageAsks = selectedDmId != null && (friendStatuses[selectedDmId] === 'none' || friendStatuses[selectedDmId] === 'pending');

  // The newest read of the conversation list, by number: historyReadSeqRef's rule, for
  // the list.
  const dmListReadSeqRef = useRef(0);


  // Through a ref for the reason the hidden list is.
  const selectedDmIdRef = useRef(selectedDmId);
  selectedDmIdRef.current = selectedDmId;

  // Load DM conversations from backend (filter out deleted ones).
  const dmOwnIdRef = useRef(authUser?.id);
  dmOwnIdRef.current = authUser?.id;
  const deletedDmUserIdsRef = useRef(deletedDmUserIds);
  deletedDmUserIdsRef.current = deletedDmUserIds;
  const loadDmConversations = useCallback(() => {
    // This read's place in line (dmListReadSeqRef, above).
    const turn = dmListReadSeqRef.current + 1;
    dmListReadSeqRef.current = turn;
    const overtaken = () => dmListReadSeqRef.current !== turn;
    // And the blocks it cannot know about (above).
    const since = retractionsRef.current.seq;
    const askedAt = Date.now();
    setDmsLoading(true);
    setDmsError('');
    return (takeBootRead('dms') || getDMConversations())
      .then(data => {
        if (overtaken()) return;
        const hidden = deletedDmUserIdsRef.current;
        const drop = retractedSince(retractionsRef.current.log, since, 'dm');
        const blockedSince = (c) => !!drop && drop.senders.has(String(c.userId));
        // Merge, not replace, exactly as loadFlocks does.
        const revivedIds = (data.conversations || [])
          .filter(c => hidden.includes(c.userId) && Number(c.unread) > 0)
          .filter(c => !blockedSince(c))
          .map(c => c.userId);
        if (revivedIds.length > 0) {
          setDeletedDmUserIds(prevDeleted => {
            const revived = prevDeleted.filter(id => !revivedIds.includes(id));
            try { localStorage.setItem('flock_deleted_dms', JSON.stringify(revived)); } catch {}
            return revived;
          });
        }
        const fresh = (data.conversations || []).filter(c => !hidden.includes(c.userId) || revivedIds.includes(c.userId));
        const listed = new Set(fresh.map(c => String(c.userId)));
        const blockedSinceStart = (p) => {
          const since = retractedSince(retractionsRef.current.log, p.startedAt || 0, 'dm');
          return !!since && since.senders.has(String(p.userId));
        };
        const startedHere = (prev) => (Array.isArray(prev) ? prev : []).filter(p => p && p.localOnly
          && !listed.has(String(p.userId))
          && !hidden.includes(p.userId)
          && ((Array.isArray(p.messages) && p.messages.length > 0)
            || (selectedDmIdRef.current != null && String(selectedDmIdRef.current) === String(p.userId)))
          && !blockedSinceStart(p));
        // The first messages still waiting on a friend request, which the list
        // does not hold (foldWaiting). An older server names none.
        const withWaiting = (rows) => (Array.isArray(data.waiting)
          ? foldWaiting(rows, data.waiting, {
              askedAt,
              openId: selectedDmIdRef.current,
              startedAt: retractionsRef.current.seq,
              partial: data.waitingMore === true,
              skip: (id) => hidden.includes(id) || blockedSince({ userId: id })
                || askedAt <= (firstMessageCancelledRef.current.get(String(id)) || 0),
              bubbleOf: (w) => waitingBubble(w, dmOwnIdRef.current),
            })
          : rows);
        setDirectMessages(prev => withWaiting(startedHere(prev).concat(fresh.map(c => {
          const old = Array.isArray(prev) ? prev.find(p => p.userId === c.userId) : null;
          if (blockedSince(c)) return old || null;
          return {
            userId: c.userId,
            name: c.name,
            image: c.image,
            messages: old && old.messages && old.messages.length ? old.messages : [],
            lastMessage: c.lastMessage,
            lastMessageTime: c.lastMessageTime,
            lastMessageIsYou: c.lastMessageIsYou,
            unread: c.unread,
          };
        }).filter(Boolean))));
      })
      // The empty state is what has to be suppressed, not the data.
      .catch((err) => { if (!overtaken()) setDmsError(userMessage(err, 'Your messages are not loading right now.')); })
      .finally(() => { if (!overtaken()) setDmsLoading(false); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  loadDmConversationsRef.current = loadDmConversations;

  // The reconnect edge now fires only for a tick it has not handled yet, and the other
  // signals keep their own pace.
  const recoveredTickRef = useRef(0);
  useEffect(() => {
    const recoverLists = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (flocksError) loadFlocks();
      if (dmsError) loadDmConversations();
    };
    if (reconnectTick && recoveredTickRef.current !== reconnectTick) {
      recoveredTickRef.current = reconnectTick;
      recoverLists();
    }
    const onOnline = () => recoverLists();
    const onVisible = () => { if (document.visibilityState === 'visible' && getSocket()?.connected) recoverLists(); };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    const tick = setInterval(recoverLists, 20000);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(tick);
    };
  }, [reconnectTick, flocksError, dmsError, loadFlocks, loadDmConversations]);

  // A reconnect is a GAP, not just a recovery.
  const listsGapPendingRef = useRef(false);
  const listsGapReadAtRef = useRef(0);
  const listsGapTimerRef = useRef(null);
  const readListsForGapRef = useRef(null);
  const readListsForGap = useCallback(({ force = false } = {}) => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      listsGapPendingRef.current = true;
      return;
    }
    listsGapPendingRef.current = false;
    const waitMs = force ? 0 : CATCHUP_MIN_GAP_MS - (Date.now() - listsGapReadAtRef.current);
    if (waitMs <= 0) {
      if (listsGapTimerRef.current) {
        clearTimeout(listsGapTimerRef.current);
        listsGapTimerRef.current = null;
      }
      listsGapReadAtRef.current = Date.now();
      loadFlocks();
      loadDmConversations();
      return;
    }
    if (listsGapTimerRef.current) return;
    listsGapTimerRef.current = setTimeout(() => {
      listsGapTimerRef.current = null;
      readListsForGapRef.current?.();
    }, waitMs);
  }, [loadFlocks, loadDmConversations]);
  readListsForGapRef.current = readListsForGap;
  useEffect(() => {
    if (reconnectTick) readListsForGap();
  }, [reconnectTick, readListsForGap]);
  // A reconnect while hidden is covered by the pulse effect's own read on the return.
  useEffect(() => {
    if (!reconnectTick) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    refreshMyPulse();
    refreshFriendsPulses();
  }, [reconnectTick, refreshMyPulse, refreshFriendsPulses]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!getSocket()?.connected) readListsForGap({ force: true });
      else if (listsGapPendingRef.current) readListsForGap();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (listsGapTimerRef.current) {
        clearTimeout(listsGapTimerRef.current);
        listsGapTimerRef.current = null;
      }
    };
  }, [readListsForGap]);

  useEffect(() => { loadDmConversations(); }, [loadDmConversations]);

  // Named so the vote panel's retry runs the same read the screen does.
  const dmVotesReadSeqRef = useRef(0);
  const loadDmVenueVotes = useCallback((dmId) => {
    if (!dmId) return;
    const turn = dmVotesReadSeqRef.current + 1;
    dmVotesReadSeqRef.current = turn;
    const overtaken = () => dmVotesReadSeqRef.current !== turn;
    setDmVenueVotesError('');
    getDmVenueVotes(dmId)
      .then(data => { if (!overtaken()) setDmVenueVotes(data.votes || []); })
      .catch((err) => {
        if (overtaken()) return;
        setDmVenueVotes([]);
        setDmVenueVotesError(userMessage(err, "The votes in this chat aren't loading right now."));
      });
  }, []);

  // The vote panel puts the pinned place at the top of its list, so one tap voted for
  // Alice's venue in the chat with Bob, and told him its name.
  const dmPinReadSeqRef = useRef(0);
  const readDmVenueSlots = useCallback((dmId) => {
    if (dmVenueSlotsForRef.current !== String(dmId)) {
      dmVenueSlotsForRef.current = String(dmId);
      setDmPinnedVenue(null);
      setDmVenueVotes([]);
    }
    loadDmVenueVotes(dmId);
    const turn = dmPinReadSeqRef.current + 1;
    dmPinReadSeqRef.current = turn;
    getDmPinnedVenue(dmId).then(data => {
      if (dmPinReadSeqRef.current !== turn) return;
      if (data.venue) setDmPinnedVenue({ name: data.venue.venue_name, addr: data.venue.venue_address, place_id: data.venue.venue_id, rating: data.venue.venue_rating, photo_url: resolveVenuePhoto(data.venue.venue_photo_url) });
      else setDmPinnedVenue(null);
    }).catch(() => {});
  }, [loadDmVenueVotes]);
  readDmVenueSlotsRef.current = readDmVenueSlots;

  // Load messages when opening a DM conversation
  useEffect(() => {
    if (currentScreen === 'dmDetail' && selectedDmId) {
      loadDmMessages(selectedDmId, { showSkeleton: true });
      // Its venue votes and its pinned venue, and nobody else's
      readDmVenueSlots(selectedDmId);
    }
  }, [currentScreen, selectedDmId, loadDmMessages, readDmVenueSlots]);

  // ── OPENED, the DM twin ─────────────────────────────────────────────────
  const dmOpenPutRef = useRef('');
  useEffect(() => {
    if (currentScreen !== 'dmDetail' || !selectedDmId || !docVisible) return;
    if (dmBlocked[String(selectedDmId)]) return;
    const newest = newestFromOthers(selectedDm?.messages);
    if (newest === null) return;
    const key = `${selectedDmId}:${newest}`;
    if (dmOpenPutRef.current === key) return;
    dmOpenPutRef.current = key;
    if (sendDmOpen(selectedDmId, newest)) return;
    markDmOpened(selectedDmId, newest).catch(() => {
      if (dmOpenPutRef.current === key) dmOpenPutRef.current = '';
    });
  }, [currentScreen, selectedDmId, selectedDm?.messages, dmBlocked, docVisible]);

  // Read on the return, the DM twin of the flock read cursor and badge zeroing.
  const dmHiddenOnRef = useRef(null);
  useEffect(() => {
    if (currentScreen !== 'dmDetail' || !selectedDmId) { dmHiddenOnRef.current = null; return; }
    if (!docVisible) { dmHiddenOnRef.current = selectedDmId; return; }
    if (dmHiddenOnRef.current !== selectedDmId) return;
    dmHiddenOnRef.current = null;
    if (!selectedDm?.unread || dmBlocked[String(selectedDmId)]) return;
    setDirectMessages(prev => prev.map(d => (d.userId === selectedDmId && d.unread ? { ...d, unread: 0 } : d)));
    const newest = newestFromOthers(selectedDm?.messages);
    if (newest !== null) markDmRead(newest).catch(() => {});
  }, [currentScreen, selectedDmId, selectedDm?.unread, selectedDm?.messages, dmBlocked, docVisible]);

  // The same late list read as the plan chat's: its count for the thread on
  // screen is from before the read mark, so it is put back to none here.
  useEffect(() => {
    if (currentScreen !== 'dmDetail' || !selectedDmId || !docVisible) return;
    if (dmHiddenOnRef.current === selectedDmId) return;
    if (!selectedDm?.unread || !selectedDm?.messages?.length || dmBlocked[String(selectedDmId)]) return;
    setDirectMessages(prev => prev.map(d => (d.userId === selectedDmId && d.unread ? { ...d, unread: 0 } : d)));
  }, [currentScreen, selectedDmId, selectedDm?.unread, selectedDm?.messages, dmBlocked, docVisible]);

  // Socket-sent DMs waiting for their own echo back from the server, keyed by
  // the optimistic bubble's temp id. Same job as pendingEchoRef in flock chat:
  // a connected socket is not proof of persistence, and a DM the server refused
  // (moderation, rate limit, a dropped connection mid-send) used to sit on
  // screen looking sent until the next reload quietly removed it.
  const dmEchoRef = useRef(new Map());

  // The server has just refused this send because the two are not connected, so the words
  // go again on a request and the bubble waits there for the answer.
  const transmitDmRef = useRef(null);
  const sendWithRequest = useCallback(async (userId, tempId, payload) => {
    const mark = (change) => setDirectMessages(prev => prev.map(d => (d.userId === userId
      ? { ...d, messages: d.messages.map(m => (m.id === tempId ? change(m) : m)) }
      : d)));
    const failed = (m) => ({ ...m, pending: false, failed: true });
    const standing = (on) => setDmNotConnected(prev => {
      if (!!prev[userId] === on) return prev;
      const next = { ...prev };
      if (on) next[userId] = true; else delete next[userId];
      return next;
    });
    // `afterAccept`: this is the send that followed an answer of "friends
    // now", refused all the same. Asked again it would go round for ever.
    if (!canGoWithRequest(payload) || payload.afterAccept) {
      standing(true);
      mark(failed);
      return;
    }
    const row = directMessagesRef.current.find(d => d.userId === userId);
    const person = { id: userId, name: row?.name, profile_image_url: row?.image || null };
    const askedAt = relationshipWrittenRef.current.now;
    const sentAt = Date.now();
    try {
      const answer = await sendFriendRequest(userId, { message: payload.text, client_id: payload.client_id });
      const outcome = firstMessageOutcome(answer);
      // News about them while the answer was out (their accept, on the socket)
      // is newer than it: handleSendFriendRequest's rule.
      const moved = (relationshipWrittenRef.current.at.get(String(userId)) || 0) > askedAt;
      if (answer?.status === 'accepted') applyRelationship(person, 'accepted');
      else if (moved) settleFromServer(person);
      else if (answer?.status === 'pending') applyRelationship(person, 'pending');
      if (outcome === 'waiting' && (firstMessageCancelledRef.current.get(String(userId)) || 0) >= sentAt) {
        // Cancelled from Sent while this answer was out, so the message went
        // with the request. The list says if the server saw it the other way.
        setDirectMessages(prev => prev.map(d => (d.userId === userId ? { ...d, messages: d.messages.filter(m => m.id !== tempId) } : d)));
        if (loadDmConversationsRef.current) loadDmConversationsRef.current();
      } else if (outcome === 'waiting') {
        standing(false);
        mark(m => asWaiting(m, Date.now()));
      } else if (outcome === 'send') {
        standing(false);
        // Unless it is here already: they accepted the request in the instant
        // it was made, and the live copy got here before this answer.
        const landed = (directMessagesRef.current.find(d => d.userId === userId)?.messages || [])
          .some(m => typeof m.id === 'number' && payload.client_id && m.clientId === payload.client_id);
        setDirectMessages(prev => prev.map(d => (d.userId === userId ? { ...d, messages: d.messages.filter(m => m.id !== tempId) } : d)));
        if (!landed) transmitDmRef.current(userId, { ...payload, afterAccept: true });
      } else {
        mark(failed);
        if (outcome === 'already') {
          showToast(`${row?.name || 'They'} already ${row?.name ? 'has' : 'have'} a message from you with your friend request. You can write more once they accept.`);
          // It was written on another device, so it is not in this thread yet.
          if (loadDmConversationsRef.current) loadDmConversationsRef.current();
        } else {
          standing(true);
        }
      }
    } catch (err) {
      mark(failed);
      if (err?.sessionExpired) return;
      // An unconfirmed address gets the sheet that fixes it, as every other
      // friend door does, rather than a toast with no button.
      if (needsEmailVerification(err, 'message new people')) return;
      showToast(userMessage(err, "That message didn't send. Tap it to retry."), 'error');
    }
  }, [applyRelationship, settleFromServer, needsEmailVerification, showToast]);

  // One DM transmission: optimistic bubble, then socket when connected (echo reconciled)
  // or REST when not.
  const transmitDm = useCallback(async (userId, payload) => {
    // Same rule as the flock transmit above: one thumb, both transports, and a retry
    // (which re-calls this with the stored payload) regenerates it.
    const sentBy = currentAccount();
    const dmThumb = payload.image_url ? await makeChatThumb(payload.image_url) : null;
    if (payload.image_url && currentAccount() !== sentBy) return;
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    // A retry keeps the id of the bubble it retries, as the flock twin does.
    const clientId = payload.client_id || newClientId();
    const optimistic = {
      id: tempId,
      sender: 'You',
      senderId: authUser?.id,
      text: payload.text,
      time: localeTime(new Date(), [], { hour: 'numeric', minute: '2-digit' }),
      sentAt: new Date().toISOString(),
      message_type: payload.message_type,
      venue_data: payload.venue_data || null,
      image_url: payload.image_url || null,
      reactions: [],
      reply_to: payload.reply_to || null,
      clientId,
      pending: true,
    };
    setDirectMessages(prev => prev.map(d => d.userId === userId
      ? { ...d, messages: [...d.messages, { ...optimistic, afterId: newestServerId(d.messages) }], lastMessage: messagePreview(optimistic), lastMessageIsYou: true }
      : d));

    // In id order once the bubble has one: see orderByServerId.
    const settle = (patch) => setDirectMessages(prev => prev.map(d => {
      if (d.userId !== userId) return d;
      if (isServerId(patch.id) && d.messages.some(m => m.id === patch.id)) {
        return { ...d, messages: d.messages.filter(m => m.id !== tempId) };
      }
      return { ...d, messages: orderByServerId(d.messages.map(m => (m.id === tempId ? { ...m, ...patch } : m))) };
    }));

    // The emit's own return value decides, not just the connected check before it.
    const dmSock = getSocket();
    const dmSentOverSocket = !!dmSock?.connected && socketSendDm(userId, payload.text, {
      message_type: payload.message_type,
      venue_data: payload.venue_data,
      image_url: payload.image_url,
      thumb_url: dmThumb,
      reply_to_id: payload.reply_to_id || null,
      client_id: clientId,
    });
    if (dmSentOverSocket) {
      // Same reason as the flock branch: the socket is the transport a working
      // network uses, so counting only the REST fallback counted outages.
      trackDmSent({ message_type: payload.message_type, image_url: payload.image_url, venue_data: payload.venue_data });
      const timer = setTimeout(() => {
        if (!dmEchoRef.current.has(tempId)) return;
        dmEchoRef.current.delete(tempId);
        settle({ pending: false, failed: true });
        // Same image leash as the flock timer above, same reason.
      }, payload.image_url ? 30000 : 8000);
      // The client id rides inside the stored payload, so echoMatches can read
      // it off the same object the content fallback reads.
      dmEchoRef.current.set(tempId, { userId, payload: { ...payload, clientId }, timer });
    } else {
      apiSendDM(userId, payload.text, {
        message_type: payload.message_type,
        venue_data: payload.venue_data,
        image_url: payload.image_url,
        thumb_url: dmThumb,
        reply_to_id: payload.reply_to_id || null,
        client_id: clientId,
      }).then((data) => {
        // The REST route returns the stored row, so this is the reconciliation the bubble
        // gets.
        const saved = data?.message;
        settle({
          ...(saved?.id ? { id: saved.id } : {}),
          // The separator helper dates rows by sentAt; without this a REST-confirmed send
          // stayed undated all session and a day boundary at it silently disappeared.
          ...(saved?.created_at ? { sentAt: saved.created_at } : {}),
          // The first rung, off the body rather than assumed.
          status: saved?.status || null,
          pending: false,
        });
        setDmNotConnected(prev => {
          if (!prev[userId]) return prev;
          const next = { ...prev };
          delete next[userId];
          return next;
        });
      }).catch((err) => {
        // api.js words the offline, unreachable and timeout cases; the server words a
        // moderation refusal.
        if (NOT_CONNECTED_HINT.test(err?.message || '')) {
          sendWithRequest(userId, tempId, { ...payload, client_id: clientId });
          return;
        }
        showToast(userMessage(err, "That message didn't send. Tap it to retry."), 'error');
        settle({ pending: false, failed: true });
      });
    }
  }, [authUser, showToast, sendWithRequest]);
  transmitDmRef.current = transmitDm;

  const sendDmMessage = useCallback((opts = {}) => {
    // An explicit opts.text of '' means "this send carries no text" (a photo).
    const fromComposer = typeof opts.text !== 'string';
    const text = (fromComposer ? chatInputRef.current : opts.text).trim();
    const msgType = opts.message_type || 'text';
    // Must carry something — the same rule the server enforces. A bare
    // message_type of 'image' with no image stores a blank bubble.
    if (!text && !opts.image_url && !opts.venue_data) return;
    if (!selectedDm) return;
    if (fromComposer) {
      chatInputRef.current = '';
      setChatInputHasText(false);
      // Same as the flock twin: `[data-dm-input]` went with the rebuild and
      // DmDetail's own `dmDraft` is what clears the field.
    }
    if (dmTypingTimeoutRef.current) {
      clearTimeout(dmTypingTimeoutRef.current);
      dmStopTyping(selectedDmId);
    }
    dmTypingActiveRef.current = false;
    // Clear reply
    const replyTo = dmReplyingTo;
    if (!opts.noReply) setDmReplyingTo(null);
    transmitDm(selectedDmId, {
      text,
      message_type: msgType,
      venue_data: opts.venue_data || null,
      image_url: opts.image_url || null,
      reply_to_id: replyTo && !opts.noReply ? replyTo.id : null,
      reply_to: replyTo && !opts.noReply ? { id: replyTo.id, text: replyTo.text, sender: replyTo.sender, message_type: replyTo.message_type, image_url: replyTo.image_url } : null,
    });
  }, [selectedDm, selectedDmId, dmReplyingTo, transmitDm]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tap-to-retry: drop the failed bubble, send the same payload fresh.
  const discardFailedDm = useCallback((userId, failedMsg) => {
    if (!userId || !failedMsg) return;
    setDirectMessages(prev => prev.map(d => (d.userId === userId
      ? { ...d, messages: (d.messages || []).filter(m => m.id !== failedMsg.id) }
      : d)));
  }, []);

  const retryFailedDm = useCallback((userId, failedMsg) => {
    setDirectMessages(prev => prev.map(d => d.userId === userId
      ? { ...d, messages: d.messages.filter(m => m.id !== failedMsg.id) }
      : d));
    transmitDm(userId, {
      text: failedMsg.text || '',
      message_type: failedMsg.message_type || 'text',
      venue_data: failedMsg.venue_data || null,
      image_url: failedMsg.image_url || null,
      reply_to_id: failedMsg.reply_to?.id || null,
      reply_to: failedMsg.reply_to || null,
      client_id: failedMsg.clientId || null,
    });
  }, [transmitDm]);

  // lib/planAsDm.js decides what is said and keeps the rules below; this is the wiring.
  const planHandOffsRef = useRef([]);
  // Written every render, like catchUpTargetRef, so neither reader below closes over an
  // old form.
  const planFormRef = useRef(null);
  planFormRef.current = { flockName, flockFriends, flockDate, flockTime, selectedVenueForCreate, inviteSearch, flockCashPool, flockBudgetContext, flockGhostMode };
  const clearPlanForm = useCallback(() => {
    setFlockName('');
    setFlockFriends([]);
    setInviteSearch('');
    setInviteResults([]);
    setFlockCashPool(false);
    setFlockBudgetContext('dinner');
    setFlockGhostMode(true);
    setSelectedVenueForCreate(null);
    setFlockDate('Tonight');
    setFlockTime('9 PM');
  }, []);
  const sendPlanToDm = useCallback((userId, plan) => {
    // The thread startNewDmWithUser has just made is not in the mirror yet,
    // which reads as an empty thread: what a new thread is.
    const thread = directMessagesRef.current.find(d => d.userId === userId);
    const next = tapPlanHandOff(planHandOffsRef.current, {
      userId,
      sends: planDmSends(plan),
      form: planFormRef.current,
      messages: thread ? thread.messages : [],
      now: Date.now(),
      newId: newClientId,
      // A plan whose message was unsent since is not in the thread any more.
      retractions: retractionsRef.current.log,
    });
    if (next.send) transmitDm(userId, next.send);
    if (next.retry) retryFailedDm(userId, next.retry);
    if (next.clearForm) clearPlanForm();
  }, [transmitDm, retryFailedDm, clearPlanForm]);

  // Back on the create form, it is the person's: a plan stored from here on does not
  // clear it from under them.
  useEffect(() => {
    if (currentScreen === 'create') planFormReopened(planHandOffsRef.current);
  }, [currentScreen]);

  // The rest of the hand-off, run each time the threads change.
  useEffect(() => {
    const next = advancePlanHandOffs(planHandOffsRef.current, directMessages, planFormRef.current, retractionsRef.current.log);
    next.sends.forEach(({ userId, payload }) => { transmitDm(userId, payload); });
    if (next.clearForm) clearPlanForm();
  }, [directMessages, transmitDm, clearPlanForm]);

  // Through onSocketError (the subscription registry), not sock.on(): bound to
  // a raw getSocket() instance this listener was lost on every socket rebuild —
  // account switch, fatal-auth teardown, session expiry — and never attached at
  // all if this effect happened to run before connectSocket() had made one.
  useEffect(() => {
    return onSocketError((data) => {
      const message = typeof data?.message === 'string' ? data.message.trim() : '';
      if (!message) return;
      /* A toast with no correlation id is imprecise, but an imprecise explanation beats
         none. */
      // The socket twin of the REST branch in transmitDm.
      if (NOT_CONNECTED_HINT.test(message) && data.client_id) {
        const refused = [...dmEchoRef.current.entries()].find(([, p]) => p.payload.clientId === data.client_id);
        if (!refused) return;
        const [tempId, { userId, payload, timer }] = refused;
        clearTimeout(timer);
        dmEchoRef.current.delete(tempId);
        sendWithRequest(userId, tempId, { ...payload, client_id: payload.clientId });
        return;
      }
      /* Only a sentence written for people is shown (lib/socketRefusals.js). */
      const shown = socketRefusalToShow(message);
      if (!shown) {
        console.warn('[flock] socket refusal kept off the screen:', message);
        return;
      }
      showToast(shown, 'error');
    });
  }, [authUser?.id, showToast, sendWithRequest]);

  // Listen for real-time DMs
  useEffect(() => {
    const unsub = onNewDm((msg) => {
      const otherUserId = msg.sender_id === authUser?.id ? msg.receiver_id : msg.sender_id;
      const isYou = msg.sender_id === authUser?.id;
      // A DM from somebody just blocked would otherwise bring back the thread
      // the block emptied, or make a new one with their message in it.
      if (!isYou && blockedIdsRef.current.has(String(msg.sender_id))) return;
      if (retractionsRef.current.log.some(e => e.kind === 'dm' && String(e.messageId) === String(msg.id))) return;
      // Is this thread the screen the user is actually looking at?
      const target = catchUpTargetRef.current || {};
      const threadOpen = !isYou
        && target.screen === 'dmDetail'
        && String(target.dmId) === String(otherUserId)
        && (typeof document === 'undefined' || document.visibilityState === 'visible');
      setDmNotConnected(prev => {
        if (!prev[otherUserId]) return prev;
        const next = { ...prev };
        delete next[otherUserId];
        return next;
      });
      if (threadOpen && isServerId(msg.id)) {
        // Best effort. A failed mark is a stale badge on the next load, not a
        // lost message, and the next open of the thread fixes it anyway.
        const timers = dmReadTimersRef.current;
        if (timers[otherUserId]) clearTimeout(timers[otherUserId]);
        timers[otherUserId] = setTimeout(() => {
          delete timers[otherUserId];
          markDmRead(msg.id).catch(() => {});
        }, 1500);
      }
      // Minus a quote of somebody blocked since the server built this row
      // (withoutBlockedQuote).
      const mapped = withoutBlockedQuote({
        id: msg.id,
        sender: isYou ? 'You' : (msg.sender_name || 'Unknown'),
        senderId: msg.sender_id,
        text: msg.message_text,
        time: localeTime(new Date(msg.created_at), [], { hour: 'numeric', minute: '2-digit' }),
        sentAt: msg.created_at || null,
        message_type: msg.message_type || 'text',
        venue_data: msg.venue_data,
        image_url: msg.image_url,
        thumb_url: msg.thumb_url || null,
        reactions: msg.reactions || [],
        // The server's reply row is { id, message_text, sender_id, sender_name }; the
        // bubble reads .text and .sender.
        reply_to: msg.reply_to
          ? {
              id: msg.reply_to.id,
              text: msg.reply_to.text || msg.reply_to.message_text || '',
              sender: msg.reply_to.sender || msg.reply_to.sender_name || '',
              senderId: msg.reply_to.sender_id != null ? msg.reply_to.sender_id : null,
            }
          : null,
        // The receipt, on the sender's own echo only.
        status: msg.status || null,
        // This send's own name, which the server puts on the sender's copy and no other.
        ...(msg.client_id ? { clientId: msg.client_id } : {}),
      }, blockedIdsRef.current);
      const previewText = messagePreview(mapped);
      // Cancel its failure timer here, outside the state updater, so a re-run of the
      // updater can never double-clear it.
      let matchedTempId = null;
      if (isYou) {
        // By the send's own client id when the echo carries it (echoMatches),
        // so two DMs that look alike cannot settle each other's bubbles.
        const entry = [...dmEchoRef.current.entries()].find(([, p]) => p.userId === otherUserId && echoMatches(p.payload, msg));
        if (entry) {
          clearTimeout(entry[1].timer);
          dmEchoRef.current.delete(entry[0]);
          matchedTempId = entry[0];
        }
      }
      // A thread you deleted comes back the moment THEY write again, and STAYS back.
      if (!isYou) {
        setDeletedDmUserIds(prevDeleted => {
          if (!prevDeleted.includes(otherUserId)) return prevDeleted;
          const revived = prevDeleted.filter(id => id !== otherUserId);
          try { localStorage.setItem('flock_deleted_dms', JSON.stringify(revived)); } catch {}
          return revived;
        });
      }
      setDirectMessages(prev => {
        const existing = prev.find(d => d.userId === otherUserId);
        if (existing) {
          const next = prev.map(d => {
            if (d.userId !== otherUserId) return d;
            // If own message, the optimistic temp message it answers.
            let tempIdx = -1;
            if (isYou) {
              tempIdx = matchedTempId !== null
                ? d.messages.findIndex(m => m.id === matchedTempId)
                : d.messages.findIndex(m => typeof m.id === 'string' && m.id.startsWith('temp-') && echoMatches(m, msg));
            }
            if (d.messages.some(m => m.id === msg.id)) {
              return tempIdx === -1 ? d : { ...d, messages: d.messages.filter((_, i) => i !== tempIdx) };
            }
            if (tempIdx !== -1) {
              const updated = [...d.messages];
              // The server sends a photo live as its thumbnail only (toLiveImageShape in
              // backend/sockets/handlers.js), so the row swapped in here has no
              // image_url.
              updated[tempIdx] = mapped.image_url || !updated[tempIdx].image_url
                ? mapped
                : { ...mapped, image_url: updated[tempIdx].image_url };
              return { ...d, messages: orderByServerId(updated), lastMessage: previewText, lastMessageIsYou: true, lastMessageTime: msg.created_at };
            }
            // In id order, not arrival order: see orderByServerId.
            return { ...d, messages: orderByServerId([...d.messages, mapped]), lastMessage: previewText, lastMessageIsYou: isYou, lastMessageTime: msg.created_at, unread: (isYou || threadOpen) ? d.unread : d.unread + 1 };
          });
          // The conversation that just spoke belongs at the top.
          const at = next.findIndex(d => d.userId === otherUserId);
          if (at > 0) {
            const [row] = next.splice(at, 1);
            next.unshift(row);
          }
          return next;
        }
        // A thread this device does not hold yet, named after whoever sent the message.
        if (isYou) return prev;
        return [{
          userId: otherUserId,
          name: msg.sender_name || 'Unknown',
          image: null,
          messages: [mapped],
          lastMessage: previewText,
          lastMessageTime: msg.created_at,
          lastMessageIsYou: isYou,
          unread: isYou ? 0 : 1,
        }, ...prev];
      });
      // A bubble this device sent (matchedTempId) is proof the thread is already here.
      if (isYou && matchedTempId === null && !directMessagesRef.current.some(d => d.userId === otherUserId)) {
        loadDmConversations();
      }
    });
    return unsub;
  }, [authUser, loadDmConversations]);

  useEffect(() => {
    const sameReaction = (r, data) => r.emoji === data.emoji && String(r.user_id) === String(data.userId);
    const unsubAdd = onDmReactionAdded((data) => {
      setDirectMessages(prev => prev.map(d => ({
        ...d,
        messages: d.messages.map(m => {
          if (m.id !== data.dmId) return m;
          const exists = (m.reactions || []).some(r => sameReaction(r, data));
          if (exists) return m;
          return { ...m, reactions: [...(m.reactions || []), { emoji: data.emoji, user_id: data.userId, user_name: data.userName }] };
        }),
      })));
    });
    const unsubRemove = onDmReactionRemoved((data) => {
      setDirectMessages(prev => prev.map(d => ({
        ...d,
        messages: d.messages.map(m => {
          if (m.id !== data.dmId) return m;
          return { ...m, reactions: (m.reactions || []).filter(r => !sameReaction(r, data)) };
        }),
      })));
    });
    return () => { unsubAdd(); unsubRemove(); };
  }, []);

  // Three DM events, one rule: apply it only if it belongs to the thread that is open.
  const isOpenDm = useCallback(
    (id) => id !== undefined && id !== null && String(id) === String(selectedDmId),
    [selectedDmId]
  );

  // Listen for DM venue votes in real-time
  useEffect(() => {
    const unsub = onDmNewVote((data) => {
      if (!isOpenDm(data.withUserId)) return;
      // A live tally is the server's own full list, so it also answers the
      // question a failed read left open.
      setDmVenueVotes(data.votes || []);
      setDmVenueVotesError('');
    });
    return unsub;
  }, [isOpenDm]);

  // DM location sharing
  useEffect(() => {
    setDmMemberLocation(null);
    const unsubLoc = onDmLocationUpdate((data) => {
      if (!isOpenDm(data.userId)) return;
      // This pin has no staleness sweep, so the one that slipped through stayed on the
      // thread's map for the session.
      if (blockedIdsRef.current.has(String(data.userId))) return;
      setDmMemberLocation({ lat: data.lat, lng: data.lng, name: data.name, timestamp: data.timestamp });
    });
    const unsubStop = onDmMemberStoppedSharing((data) => {
      if (!isOpenDm(data?.userId)) return;
      setDmMemberLocation(null);
    });
    return () => { unsubLoc(); unsubStop(); };
  }, [isOpenDm]);

  // DM pinned venue real-time sync
  useEffect(() => {
    const unsub = onDmVenuePinned((data) => {
      if (!isOpenDm(data.withUserId)) return;
      if (!data.venue_name) {
        setDmPinnedVenue(null);
        return;
      }
      setDmPinnedVenue({ name: data.venue_name, addr: data.venue_address, place_id: data.venue_id, rating: data.venue_rating, photo_url: resolveVenuePhoto(data.venue_photo_url) });
    });
    return unsub;
  }, [isOpenDm]);

  // Registry subscription for the same reason as the others: bound to a raw
  // getSocket() this was lost on any socket rebuild, and skipped entirely when
  // the effect beat connectSocket() — leaving the emit loop running against
  // someone who had blocked us.
  useEffect(() => {
    return onBlockedBy(({ userId }) => {
      setDmSharingLocation(prev => (String(prev) === String(userId) ? null : prev));
      // The other half of the same event.
      setDmBlocked(prev => (prev[String(userId)] ? prev : { ...prev, [String(userId)]: true }));
      handleUserBlocked(userId, { keepDmOpen: true });
    });
  }, [dmSharingLocation, handleUserBlocked]);

  // The reverse. An unblock told nobody, so the other person's open thread
  // kept its "closed on both sides" panel and no composer until they left it
  // and came back (UGC-loop audit, 2026-09-05). The block flag clears, and an
  // open thread with that person re-reads itself, which is the read that
  // clears dmBlocked on the server's word rather than on the event alone.
  useEffect(() => {
    return onUnblockedBy(({ userId }) => {
      if (userId == null) return;
      // Within reach of a contacts check again (contactsBlockedRef).
      contactsBlockedRef.current.delete(String(userId));
      setDmBlocked(prev => {
        if (!prev[String(userId)]) return prev;
        const next = { ...prev };
        delete next[String(userId)];
        return next;
      });
      if (String(selectedDmId) === String(userId)) loadDmMessages(userId);
    });
  }, [selectedDmId, loadDmMessages]);

  // Arming a DM share asks for a fix on the tap, the way startSharingLocation does for a
  // flock.
  const startDmLocationSharing = useCallback((dmId) => {
    if (!dmId) return;
    // No early return on an existing position.
    if (!geolocationAvailable()) {
      showToast("This device can't share a location", 'error');
      return;
    }
    // Stamped like the flock share above: a fix that lands after a sign-out,
    // or after Location was switched off, arms nothing.
    const ask = locationAskRef.current;
    getCurrentPosition(
      (pos) => {
        if (ask !== locationAskRef.current) return;
        deviceFixRef.current = stampFix(pos.coords.latitude, pos.coords.longitude);
        setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setDmSharingLocation(dmId);
      },
      (err) => {
        if (ask !== locationAskRef.current) return;
        trackLocationError(err, 'dm_share');
        showToast(err?.code === 1
          ? 'Flock needs location access to share where you are. Turn it on in Settings.'
          : "Couldn't get your location. Try again in a second.", 'error');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  }, [showToast]);

  const hasUserLocation = !!userLocation;
  useEffect(() => {
    const fix = deviceFixRef.current;
    if (!dmSharingLocation || !userLocation || !fix) return;
    dmShareLocation(dmSharingLocation, fix.lat, fix.lng);
    const interval = setInterval(() => {
      const loc = deviceFixRef.current;
      if (loc) dmShareLocation(dmSharingLocation, loc.lat, loc.lng);
    }, 10000);
    return () => clearInterval(interval);
  }, [dmSharingLocation, hasUserLocation]); // eslint-disable-line react-hooks/exhaustive-deps

  // A notification tap, or a Birdie card, moves the app from an open chat straight to
  // another conversation or another tab and runs neither.
  const leaveOpenThread = useCallback(() => {
    threadEpochRef.current += 1;
    closeCameraViewfinder();
    setChatInput('');
    setPendingImage(null);
    setShowImagePreview(false);
    setFlockReplyingTo(null);
    setShowReactionPicker(null);
    setShowFlockMenu(false);
    setShowLeaveConfirm(false);
    setShowChatSearch(false);
    setChatSearch('');
    setShowVotePanel(false);
    setChatNavOpen(false);
    setShowFlockInviteModal(false);
    setFlockInviteSelected([]);
    setFlockInviteSearch('');
    setShowVenueShareModal(false);
    setShowCreateBill(false);
    setBillTotal('');
    setBillPaidBy(null);
    setBillTip(18);
    // The budget picked or typed in one plan was preselected in the next,
    // and sent there even when that plan's amounts did not include it.
    setBudgetAmount(null);
    setBudgetCustom('');
    setDmPendingImage(null);
    setShowDmImagePreview(false);
    setDmReplyingTo(null);
    setShowDmReactionPicker(null);
    setShowDmMenu(false);
    setShowDeleteDmConfirm(false);
    setShowDmChatSearch(false);
    setDmChatSearch('');
    setShowDmVotePanel(false);
    setShowDmVenueSearch(false);
    setDmNavOpen(false);
    if (dmSharingLocation) {
      dmStopSharingLocation(dmSharingLocation);
      setDmSharingLocation(null);
    }
  }, [setChatInput, dmSharingLocation, closeCameraViewfinder]);
  // Which conversation is open, or null when no chat screen is up.
  const openThread = currentScreen === 'chatDetail' && selectedFlockId != null
    ? `flock:${selectedFlockId}`
    : (currentScreen === 'dmDetail' && selectedDmId != null ? `dm:${selectedDmId}` : null);
  const openThreadRef = useRef(openThread);
  React.useLayoutEffect(() => {
    const was = openThreadRef.current;
    openThreadRef.current = openThread;
    if (was && was !== openThread) leaveOpenThread();
  }, [openThread, leaveOpenThread]);
  // A "Votes are in" tap (or ?view=votes) that moves the app here from another
  // conversation opens the vote panel in the same commit that the clear above closes it
  // in.
  React.useLayoutEffect(() => {
    const votesFor = pushVotesForRef.current;
    if (votesFor == null) return;
    pushVotesForRef.current = null;
    if (openThread === `flock:${votesFor}`) setShowVotePanel(true);
  }, [openThread]);

  // The DM name lives in a ref and is drawn from it, like the flock twin's: a
  // change asks for a draw only while the thread is the screen on show.
  const dmTypingRef = useRef({ on: false, name: '' });
  const dmTypingDrawnRef = useRef('false|');
  // DM typing indicators
  useEffect(() => {
    const setDmTyping = (on, name) => {
      dmTypingRef.current = { on, name };
      if (catchUpTargetRef.current?.screen === 'dmDetail' && `${on}|${name}` !== dmTypingDrawnRef.current) repaintTyping((n) => n + 1);
    };
    // Reset on every thread change.
    setDmTyping(false, '');
    // The OUTGOING latch resets here too. It is per-conversation state living
    // in a ref that is not, so leaving a thread mid-burst carried a true flag
    // into the next one and the first thing typed there told nobody.
    dmTypingActiveRef.current = false;
    // Expires unless refreshed, like the flock twin: a stop that never
    // arrives no longer leaves "Alex is typing" up for the whole visit.
    let expiry = null;
    const clear = () => {
      clearTimeout(expiry);
      expiry = null;
      setDmTyping(false, '');
    };
    const unsubTyping = onDmUserTyping((data) => {
      if (data.userId === selectedDmId) {
        setDmTyping(true, data.name);
        clearTimeout(expiry);
        expiry = setTimeout(clear, TYPING_EXPIRE_MS);
      }
    });
    const unsubStop = onDmUserStoppedTyping((data) => {
      if (data.userId === selectedDmId) clear();
    });
    return () => { unsubTyping(); unsubStop(); clearTimeout(expiry); };
  }, [selectedDmId]);
  const dmIsTyping = dmTypingRef.current.on;
  const dmTypingUser = dmTypingRef.current.name;
  dmTypingDrawnRef.current = `${dmIsTyping}|${dmTypingUser}`;

  useEffect(() => {
    if (!selectedDmId) return undefined;
    const t = setInterval(() => {
      if (dmTypingActiveRef.current) dmStartTyping(selectedDmId);
    }, TYPING_REFRESH_MS);
    return () => clearInterval(t);
  }, [selectedDmId]);

  // DM input change with typing indicator
  const handleDmInputChange = useCallback((e) => {
    chatInputRef.current = e.target.value;
    // Same rule as handleChatInputChange above, and this is the handler the DM composer
    // actually calls.
    const hasText = !!e.target.value.trim();
    setChatInputHasText(prev => prev !== hasText ? hasText : prev);
    if (selectedDmId) {
      // One frame per burst, not one per character.
      if (!dmTypingActiveRef.current) {
        dmTypingActiveRef.current = true;
        dmStartTyping(selectedDmId);
      }
      clearTimeout(dmTypingTimeoutRef.current);
      dmTypingTimeoutRef.current = setTimeout(() => {
        dmTypingActiveRef.current = false;
        dmStopTyping(selectedDmId);
      }, 2000);
    }
  }, [selectedDmId]);

  // The DM tail-follow effect stood here.

  // Keep DM chat search focused
  useEffect(() => {
    if (showDmChatSearch && dmChatSearchRef.current) dmChatSearchRef.current.focus();
  }, [showDmChatSearch, dmChatSearch]);

  // DM venue search with debounce

  // DM image handler
  const handleDmImageSelect = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > PICKED_PHOTO_MAX_BYTES) { e.target.value = ''; showToast(PICKED_PHOTO_TOO_BIG, 'error'); return; }
    const epoch = threadEpochRef.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (threadEpochRef.current !== epoch) return;
      prepareChatImage(reader.result).then(({ dataUrl, error }) => {
        if (threadEpochRef.current !== epoch) return;
        if (error) { showToast(error, 'error'); return; }
        setDmPendingImage(dataUrl);
        setShowDmImagePreview(true);
      });
    };
    reader.onerror = () => showToast("That photo couldn't be read. Try another one.", 'error');
    reader.readAsDataURL(file);
    e.target.value = '';
  }, [showToast]); // eslint-disable-line react-hooks/exhaustive-deps

  const dmReactions = ['❤️', '👍', '😂', '🔥'];

  // dmReactions above is one of the values it reads; everything the screen reads is
  // handed to it as a prop, and the dmDetailProps object in renderScreen below is where.

  // AI Assistant Modal - Data.
  const aiSuggestedQuestions = fullChatChips(new Date()).map((text) => ({ text, icon: FULL_CHAT_CHIP_ICON[text] || Icons.search }));


  // AI Assistant — Expandable Chat (panel / fullscreen)
  const isAiPanel = aiChatMode === 'panel';
  const isAiFullscreen = aiChatMode === 'fullscreen';
  const presentation = aiChatMode === 'inline' ? 'inline' : (isAiFullscreen ? 'fullscreen' : 'panel');
  // The Nest's own scroll box, which an inline thread lands its question in.
  const getPageScroller = () => scrollEls.current.home || null;
  // Where Birdie's memory starts in the transcript on screen, and whether the send button
  // can actually do anything.
  const aiMemoryCut = aiMemoryCutIndex(aiMessages.length);
  // At zero the input stayed live: every send hit the 429 again and re-opened the paywall
  // sheet.
  const outOfChirps = !!entitlements?.paywallEnabled && !isPro && aiRemaining === 0
    && (!aiResetsAt || Date.now() < Date.parse(aiResetsAt));
  outOfChirpsRef.current = outOfChirps;
  // The unlock timer (aiResetWaitMs says how long it waits).
  const [aiResetChecks, setAiResetChecks] = useState(0);
  useEffect(() => {
    if (!aiResetsAt) return undefined;
    const t = setTimeout(() => { refreshEntitlements(); setAiResetChecks((n) => n + 1); }, aiResetWaitMs(aiResetsAt, Date.now()));
    return () => clearTimeout(t);
  }, [aiResetsAt, aiResetChecks, refreshEntitlements]);
  const canSendAi = aiInputHasText && !aiTyping && !outOfChirps;
  const closeAiChat = () => setAiChatMode('bubble');
  // The door from You to the venue dashboard.
  const openVenueDashboard = useCallback(() => {
    setUserMode('venue');
    launchChoseScreenRef.current = false;
    venueBootRoutedRef.current = true;
    const gen = ++venueRouteGenRef.current;
    getVenueProfile().then((p) => {
      if (gen !== venueRouteGenRef.current) return;
      setShowVenueOnboarding(!(p && p.business_name));
    }).catch((err) => { if (gen === venueRouteGenRef.current) setShowVenueOnboarding(err?.status === 404); });
    rememberMode('venue');
    setShowModeSelection(false);
    setCurrentScreen('venueDashboard');
  }, []);
  // The same door for the admin console.
  const openAdminDashboard = useCallback(() => {
    if (authUser?.role !== 'admin') return;
    // A venue profile read still in flight from a saved Venue mode must not
    // take the console away when it lands (venueRouteGenRef).
    venueRouteGenRef.current += 1;
    setUserMode('admin');
    rememberMode('admin');
    setShowModeSelection(false);
    setCurrentScreen('adminRevenue');
  }, [authUser]);
  // Birdie in the flock chat.
  const openBirdie = useCallback(() => setAiChatMode('panel'), []);
  const toggleAiFullscreen = () => setAiChatMode(prev => prev === 'fullscreen' ? 'panel' : 'fullscreen');

  /* The gate stays here because the gate is what makes it lazy: a component mounted
     unconditionally is a chunk fetched on first paint, which is the whole saving. */
  const birdiePanelProps = {
    AI_CHAT_MAX_MESSAGES,
    AI_CHAT_MAX_MESSAGE_CHARS,
    DialogBehavior,
    aiChatEndRef,
    aiInputHasText,
    aiInputHasTextRef,
    aiInputRef,
    aiInputValueRef,
    aiMemoryCut,
    aiMessages,
    aiMsgCountRef,
    aiRemaining,
    aiResetsAt,
    aiShareVenue,
    aiSuggestedQuestions,
    aiTyping,
    answerBirdieConsent,
    birdieActionBusy,
    birdieConsentBusy,
    birdieConsentError,
    birdieConsented,
    birdieCorner,
    canSendAi,
    closeAiChat,
    colors,
    confirmBirdieDraft,
    confirmBirdieVoteStage,
    directMessages,
    dmBlocked,
    dmNotConnected,
    entitlements,
    fabDockBottom,
    fillAiInput,
    flocks,
    formatEventTime,
    getPageScroller,
    isAiFullscreen,
    isAiPanel,
    isDark,
    isPro,
    loadTrustedContacts,
    memberCountLabel,
    openExternal,
    openVenueDetail,
    outOfChirps,
    presentation,
    sendAiMessage,
    setAiInputHasText,
    setAiShareVenue,
    setCurrentScreen,
    setCurrentTab,
    setPaywallTrigger,
    setProfileScreen,
    setSelectedDmId,
    setSelectedFlockId,
    setSelectedVenueForCreate,
    startNewAiChat,
    toggleAiFullscreen,
    transmitDm,
    transmitFlockMessage,
  };
  /* fallback null rather than a skeleton, the same call every other overlay in this file
     makes. */
  // Ask birdie on the nest (components/nest/NestBirdieSection.js).
  const nestBirdieFocus = () => {
    loadBirdiePanel().catch(() => {});
  };
  const nestBirdieAskConsent = () => {
    loadBirdiePanel().catch(() => {});
    setAiChatMode('inline');
  };
  const nestBirdieSend = () => {
    if (!aiInputValueRef.current.trim()) return;
    // Spent for the day: the field is off and says so (NestBirdieSection),
    // and a send from it would open an empty thread and return in silence.
    if (outOfChirps) return;
    loadBirdiePanel().catch(() => {});
    setAiChatMode('inline');
    if (!birdieConsented) return;
    if (aiInputRef.current) aiInputRef.current.blur();
    sendAiMessage();
  };
  const nestBirdieChip = (text) => {
    loadBirdiePanel().catch(() => {});
    setAiChatMode('inline');
    if (!birdieConsented) {
      // Kept in the box for after Allow, without raising the keyboard over
      // the question.
      aiInputValueRef.current = text;
      aiInputHasTextRef.current = true;
      setAiInputHasText(true);
      return;
    }
    fillAiInput(text, { send: true });
  };
  const nestBirdieNewChat = () => {
    startNewAiChat();
    // startNewAiChat hands the box focus for the panel; on the Nest the field
    // is part of the page and waits for a tap.
    if (typeof document !== 'undefined' && document.activeElement && document.activeElement.blur) document.activeElement.blur();
  };
  const nestBirdieInline = aiChatMode === 'inline' && (!birdieConsented || aiMessages.length > 0) && (
    <React.Suspense fallback={<div style={{ minHeight: '52px' }} />}>
      <BirdiePanel {...birdiePanelProps} />
    </React.Suspense>
  );

  const aiAssistantModal = (isAiPanel || isAiFullscreen) && (
    <React.Suspense fallback={null}>
      <BirdiePanel {...birdiePanelProps} />
    </React.Suspense>
  );

  // Mode Selection Handler
  const selectMode = (mode) => {
    if (mode === 'admin') {
      setShowAdminPrompt(true);
    } else {
      rememberMode(mode);
      setUserMode(mode);
      setShowModeSelection(false);
      if (mode === 'venue') {
        setCurrentScreen('venueDashboard');
      }
    }
  };

  const switchMode = () => {
    launchChoseScreenRef.current = false;
    venueBootRoutedRef.current = false;
    venueRouteGenRef.current += 1;
    rememberMode(null);
    setUserMode(null);
    setShowModeSelection(true);
    setCurrentScreen('main');
    setCurrentTab('home');
  };

  // WELCOME SCREEN - Mode Selection
  const WelcomeScreen = () => {
    const modeBtn = {
      width: '100%', padding: '16px 20px', borderRadius: 'var(--r-lg)',
      border: '1px solid rgba(255,255,255,0.18)',
      background: 'rgba(255,255,255,0.08)', backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)',
      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.15), 0 4px 12px rgba(0,0,0,0.2)',
      marginBottom: '10px', cursor: 'pointer', textAlign: 'left',
      display: 'flex', alignItems: 'center', gap: '14px',
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative', overflow: 'hidden' }}>
        {/* The white type over it needs a dark ground in either theme. */}
        <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', background: '#0b1a2e' }} />

        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', position: 'relative', zIndex: 1, padding: '20px' }}>
          {/* Logo */}
          <img src="/flock-logo.png" alt="Flock" style={{ width: '120px', height: '120px', borderRadius: '50%', objectFit: 'cover', marginBottom: '12px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)' }} />
          <h1 style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: 'white', margin: '0 0 2px', letterSpacing: '-0.5px', textShadow: '0 2px 8px rgba(0,0,0,0.5)' }}>Welcome, {authUser?.name?.split(' ')[0] || 'back'}</h1>
          <p style={{ fontSize: 'var(--t-body)', color: 'rgba(255,255,255,0.7)', fontWeight: '400', margin: '0 0 24px', textShadow: '0 1px 4px rgba(0,0,0,0.4)' }}>Choose how you want to use Flock</p>

          {/* Mode options */}
          <div style={{ width: '100%', maxWidth: '340px' }}>
            {/* User Mode */}
            <button className="hit44 glass-btn glass-secondary" onClick={() => selectMode('user')} style={modeBtn}>
              <div style={{ width: '44px', height: '44px', borderRadius: 'var(--r-md)', overflow: 'hidden', flexShrink: 0 }}>
                <img src="/flock-logo.png" alt="Flock" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              </div>
              <h3 style={{ flex: 1, fontSize: 'var(--t-title)', fontWeight: '700', color: 'white', margin: 0, textShadow: '0 1px 3px rgba(0,0,0,0.4)' }}>I'm Going Out</h3>
              <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('rgba(255,255,255,0.6)', 18)}</span>
            </button>

            {/* Venue Owner Mode */}
            {(authUser?.role === 'venue_owner' || authUser?.role === 'admin') && (
              <button className="hit44 glass-btn glass-secondary" onClick={() => selectMode('venue')} style={modeBtn}>
                <h3 style={{ flex: 1, fontSize: 'var(--t-title)', fontWeight: '700', color: 'white', margin: 0, textShadow: '0 1px 3px rgba(0,0,0,0.4)' }}>Venue Dashboard</h3>
                <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('rgba(255,255,255,0.6)', 18)}</span>
              </button>
            )}

            {/* Admin Mode */}
            {authUser?.role === 'admin' && (
              <button className="hit44 glass-btn glass-secondary" onClick={() => selectMode('admin')} style={modeBtn}>
                <h3 style={{ flex: 1, fontSize: 'var(--t-title)', fontWeight: '700', color: 'white', margin: 0, textShadow: '0 1px 3px rgba(0,0,0,0.4)' }}>Admin Dashboard</h3>
                <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('rgba(255,255,255,0.6)', 18)}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  // HOME SCREEN
  const HomeScreen = () => {
    // askHowItWas: a locked-in plan whose night was last night and that the
    // reader has not rated (lib/planNight.js nestAsksHowItWas). Its chip read
    // "Locked in" until the sweep completed it the next day; then, from an
    // hour in, the hero asked "How was {venue}?" of a night the reader was
    // most likely still at. Now the Nest asks the morning after, from the
    // 4 AM roll until the answer stops counting (noon for an evening plan),
    // and the tap opens the plan screen, where the "How was {venue}?" card
    // is. No venue, nothing to rate, so no ask.
    const liveFlocks = flocks
      .filter(f => f.status !== 'completed' && f.status !== 'cancelled')
      .map(f => ({
        ...f,
        timePassed: f.status === 'voting' && !!f.eventTime && (Date.now() - new Date(f.eventTime).getTime()) > 12 * 3600 * 1000,
        askHowItWas: nestAsksHowItWas(f) && !submittedFeedback.has(f.id),
      }))
      .sort((a, b) => {
        if (a.timePassed !== b.timePassed) return a.timePassed ? 1 : -1;
        const at = a.eventTime ? new Date(a.eventTime).getTime() : Infinity;
        const bt = b.eventTime ? new Date(b.eventTime).getTime() : Infinity;
        return at - bt;
      });
    // A flock still voting AND still waiting on this reader. The second
    // half was missing, so the first thing on the home screen told
    // somebody who had just voted that their vote was still needed, and
    // kept telling them for as long as the flock stayed open. The ask is
    // addressed to YOU, it names one flock and it opens it, so being
    // wrong about the one fact the app certainly knows is the whole of
    // its content being wrong.
    const needsMyVote = (f) => (votesLoadedRef.current.has(f.id)
      ? !hasCastMyVote(f)
      : f.iVoted === false);
    const needsAction = liveFlocks.filter(f => f.status === 'voting' && !f.timePassed && needsMyVote(f));
    // Its mirror for the chip: "Voted" only when the tally or the list read
    // says so, never because nothing said otherwise.
    const iHaveVoted = (f) => (votesLoadedRef.current.has(f.id) ? hasCastMyVote(f) : f.iVoted === true);
    // And the money: a share still owed on a bill somebody else paid, or a budget still
    // missing this reader's answer (lib/nestAsks.js has the order and why).
    const nestAskList = nestAsks(flocks, needsAction);
    const openNestAsk = (flockId, kind) => {
      setSelectedFlockId(flockId);
      if (kind === 'vote' || kind === 'how') { setCurrentScreen('detail'); return; }
      setCurrentScreen('chatDetail');
      setShowChatPool(true);
    };
    const openPlan = (flockId) => { setSelectedFlockId(flockId); setCurrentScreen('detail'); };
    const nestNow = new Date();
    const { hero: heroFlock, sameNight: heroNight } = pickHero(liveFlocks, nestNow, { hasAsk: (f) => !!heroAction(f, nestAskList) });
    const heroIds = new Set([heroFlock, ...heroNight].filter(Boolean).map((f) => f.id));
    const restFlocks = liveFlocks.filter((f) => !heroIds.has(f.id));
    const heroAsk = heroFlock ? heroAction(heroFlock, nestAskList) : null;
    // Asked from the 4 AM roll until the answer stops counting, noon for an evening plan
    // (lib/planNight.js).
    const nestRateList = flocks.filter((f) => nestAsksHowItWas(f, nestNow) && !submittedFeedback.has(f.id)).map((f) => ({ ...f, askHowItWas: true }));
    const nestOpenRows = nestRows({ asks: nestAskList, invites: pendingFlockInvites, howWasIt: nestRateList, excludeKeys: heroAsk ? [`${heroAsk.kind}:${heroFlock.id}`] : [] })
      .map((r) => ({
        ...r,
        when: shortWhen(r.eventTime, nestNow),
        onClick: r.kind === 'invite' ? () => { setHighlightedInviteId(r.flockId); setCurrentTab('chat'); } : () => openNestAsk(r.flockId, r.kind),
      }));
    // The row carries its time and place, and once the loop closes the plan is a card
    // again.
    const rowPlanIds = new Set(nestOpenRows.filter((r) => r.kind !== 'invite').map((r) => r.flockId));
    const cardFlocks = restFlocks.filter((f) => !rowPlanIds.has(f.id));
    const nestFriendsOut = friendsDownLine(friendsPulses, nestNow);
    // Birdie's thread is open in the page (NestBirdieSection).
    const nestThreadOpen = aiChatMode === 'inline' && aiMessages.length > 0;
    // The plans after the hero's night, by when.
    const planCard = (f, time) => ({
      id: f.id,
      name: f.name,
      time,
      place: placeLine(f.venue),
      faces: heroFaces(Array.isArray(f.memberPreviews) && f.memberPreviews.length ? f.memberPreviews : (f.members || []), authUser?.id),
      total: f.memberCount || 1,
      chip: planChip(f, { needsVote: f.status === 'voting' && !f.timePassed && needsMyVote(f), voted: iHaveVoted(f) }),
      onClick: () => openPlan(f.id),
    });
    const comingList = comingGroups(cardFlocks, nestNow);
    // Labels over the bands only when a band holds two or more plans or
    // there are four or more in all; otherwise each card says its whole day.
    const nestComingLabelled = showComingLabels(comingList);
    const nestComing = comingList.map((g) => ({
      label: g.label,
      cards: g.flocks.map((f) => planCard(f, cardTime(f.eventTime, g.label, nestNow, { labelled: nestComingLabelled }))),
    }));
    // STILL OPEN: plans whose night has gone by and that are not finished,
    // their own band after Coming up, where they were "Earlier" under it.
    const nestStillOpen = stillOpen(cardFlocks, nestNow).map((f) => planCard(f, shortWhen(f.eventTime, nestNow)));
    // Birdie's place in the page.
    const nestBirdieFirst = !flocksLoading && !flocksError && liveFlocks.length === 0;
    // No friends yet, but plans: the band's place holds a row that leads to
    // them, and the footer's own Add friends gives way to it.
    const nestNoFriendsRow = friendCount === 0 && !myPulse && liveFlocks.length > 0;
    // ASK BIRDIE. A section of the page, never a panel over it: the
    // consent question, the latest question and its answer, and the venue
    // cards all render here, so Start a flock and Add friends stay where they
    // are and the answer gets the page's height. Placed by nestBirdieFirst.
    const nestBirdieSection = (
      <NestBirdieSection
        sectionRef={setNestBirdieBand}
        consented={birdieConsented}
        onAskConsent={nestBirdieAskConsent}
        outOfChirps={outOfChirps}
        dailyLimit={Number.isFinite(entitlements?.birdie?.limit) ? entitlements.birdie.limit : null}
        resetsAt={aiResetsAt}
        onGetPro={process.env.REACT_APP_PURCHASES !== 'off' ? () => setPaywallTrigger('birdie') : null}
        isDark={isDark}
        inline={nestBirdieInline}
        hasThread={aiMessages.length > 0}
        showLastAnswer={aiChatMode !== 'inline' && aiMessages.length > 0}
        onShowLastAnswer={() => setAiChatMode('inline')}
        onNewChat={nestBirdieNewChat}
        newChatDisabled={aiTyping}
        chips={birdieChips({ liveFlocks, now: nestNow, outOfChirps })}
        onChip={nestBirdieChip}
        inputRef={aiInputRef}
        inputValueRef={aiInputValueRef}
        inputHasText={aiInputHasText}
        inputHasTextRef={aiInputHasTextRef}
        setInputHasText={setAiInputHasText}
        maxChars={AI_CHAT_MAX_MESSAGE_CHARS}
        onFocusField={nestBirdieFocus}
        onSend={nestBirdieSend}
        canSend={canSendAi}
      />
    );
    return (
    <div key="home-screen-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
      {/* The edge the page scrolls under. */}
      <div ref={headerRef} aria-hidden="true" style={{ height: '1px', marginBottom: '-1px', flexShrink: 0, position: 'relative', zIndex: 1, backgroundColor: 'var(--nest-edge)', opacity: (TAB_SCROLL.get('home') || 0) > 0 ? 1 : 0, transition: 'opacity 120ms ease' }} />

      {/* Scrollable Content */}
      <div ref={feedScroll.home.ref} data-nest-scroll="" onScroll={handleScroll} style={{ flex: 1, padding: '0 var(--nest-gutter) 16px', overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>

        {/* The name is a title, not the page's biggest words: those belong to the plan
            the person is about to go to. */}
        <header data-nest-band="header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', padding: '14px 0 18px' }}>
          <div style={{ minWidth: 0 }}>
            <NestDayLine />
            <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', margin: '2px 0 0', color: 'var(--text-primary)', letterSpacing: '-0.01em', lineHeight: 1.2, overflowWrap: 'anywhere' }}>Hey, {profileName.split(' ')[0]}</h1>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexShrink: 0 }}>
            {/* Where people look for "make a new one", and labelled, because a bare + is
                a guess on a first read. */}
            {(flocksLoading || Boolean(flocksError) || liveFlocks.length > 0) && (
              <button type="button" className="hit44" onClick={() => setCurrentScreen('create')} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '0 2px', minHeight: '36px', border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                {Icons.startFlock('var(--accent-purple-text)', 18)} Start a flock
              </button>
            )}
            <button className="hit44" aria-label="Your profile" onClick={() => setCurrentTab('profile')} style={{ position: 'relative', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
              <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--face-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                {profilePic ? <img src={profilePic} alt="" style={{ width: '36px', height: '36px', objectFit: 'cover', display: 'block' }} /> : Icons.user('var(--text-secondary)', 18)}
              </div>
            </button>
          </div>
        </header>



        {/* An unconfirmed address, said before either button below is tapped. */}
        {emailConfirmLine && <div style={{ marginBottom: '8px' }}>{emailConfirmLine}</div>}

        {/* A read that failed says so here, once: the title is the read's own sentence
            (why, when it is known), and the body is the one fact a person fears, said as
            a fact. */}
        {flocksLoading && flocks.length === 0 && <NestHeroSkeleton label="Loading your flocks" />}
        {!flocksLoading && flocksError && (
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '16px 18px', marginBottom: BAND_GAP }}>
            <BirdNote
              layout="row"
              size={48}
              bird={WARM_BIRD}
              role="alert"
              title={flocksError}
              body="Your plans are still there."
              action={<button className="hit44" onClick={loadFlocks} style={{ padding: '0 16px', minHeight: '40px', borderRadius: 'var(--r-md)', border: 'none', background: 'var(--btn-primary-bg)', color: 'var(--btn-primary-fg)', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>Try again</button>}
            />
          </div>
        )}

        {/* NOTHING ON YET. "No flocks yet" is a statement about the account,
            so it waits until the read has answered, and answered without a
            failure. It starts right under the header with both of its
            actions in the top half of the screen, where it used to sit in
            the middle of a box the height of the screen, with a band of
            empty cream above it. The guest-link sentence answers the worry
            a first plan has: nobody else needs the app. */}
        {!flocksLoading && !flocksError && liveFlocks.length === 0 && (
          <div data-nest-band="empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '4px 0 0', marginBottom: BAND_GAP }}>
            {/* The painted crowd, its cut edges faded into the ground. */}
            <div data-nest-art="" style={{ display: 'grid', width: '100%', gridTemplateRows: nestThreadOpen ? '0fr' : '1fr', opacity: nestThreadOpen ? 0 : 1, transition: 'grid-template-rows 200ms var(--ease-out), opacity 200ms var(--ease-out)' }}>
              <div style={{ overflow: 'hidden', minHeight: 0, display: 'flex', justifyContent: 'center' }}>
            <EmptyMark name="crowd" height={100} style={{ maskImage: 'linear-gradient(90deg, transparent 0, #000 9%, #000 91%, transparent)', WebkitMaskImage: 'linear-gradient(90deg, transparent 0, #000 9%, #000 91%, transparent)' }} />
              </div>
            </div>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-display)', fontWeight: '600', color: 'var(--text-primary)', margin: '14px 0 0', letterSpacing: '-0.01em', lineHeight: 1.15 }}>{flocks.length > 0 ? 'Nothing coming up' : 'No flocks yet'}</h2>
            {/* Balanced, so the centred lines end evenly instead of on an
                orphan ("and vote." alone at 390). */}
            <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: '6px 0 20px', maxWidth: '310px', lineHeight: 1.45, textWrap: 'balance' }}>{flocks.length > 0 ? 'Finished flocks are under Past flocks. Start the next one and drop the invite link in the group chat.' : 'A flock is a plan with your friends. Start one and drop the invite link in the group chat. Nobody needs the app to see the plan and vote.'}</p>
            {/* With the address still unconfirmed, the line above says to
                confirm it first, and this button no longer outranks it: it
                is drawn like Add friends, quiet, so nothing filled promises
                what the confirm line says is gated. It still opens the
                create screen, where a plan can be drawn up and the gate is
                met at Create, with the sheet that fixes it. */}
            <button data-nest-keep="" className="hit44" onClick={() => setCurrentScreen('create')} style={{ width: '100%', height: '48px', borderRadius: 'var(--r-md)', border: 'none', background: emailUnconfirmed ? 'var(--bg-card-solid)' : 'var(--btn-primary-bg)', color: emailUnconfirmed ? 'var(--text-primary)' : 'var(--btn-primary-fg)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              {Icons.startFlock(emailUnconfirmed ? 'var(--text-primary)' : 'var(--btn-primary-fg)', 20)} Start a flock
            </button>
            <button className="hit44" onClick={openAddFriendsFromNest} style={{ width: '100%', height: '48px', marginTop: '8px', borderRadius: 'var(--r-md)', border: 'none', background: 'var(--bg-card-solid)', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              {Icons.userPlus('var(--text-primary)', 16)} Add friends
            </button>
            {/* Only when there is something past to see: on a brand-new account it opened
                an empty list. */}
            {flocks.length > 0 && (
              <button className="hit44" onClick={() => setCurrentScreen('pastFlocks')} style={{ marginTop: '14px', padding: '0 12px', minHeight: '44px', border: 'none', background: 'transparent', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px' }}>
                {Icons.clock('var(--accent-purple-text)', 14)} Past flocks
              </button>
            )}
          </div>
        )}

        {heroFlock && (
          <NestHero
            flock={heroFlock}
            when={whenLine(heroFlock.eventTime, nestNow)}
            status={heroStatus(heroFlock)}
            place={placeLine(heroFlock.venue)}
            faces={heroFaces(Array.isArray(heroFlock.memberPreviews) && heroFlock.memberPreviews.length ? heroFlock.memberPreviews : (heroFlock.members || []), authUser?.id)}
            total={heroFlock.memberCount || 1}
            names={heroNames(heroFlock.memberPreviews, heroFlock.memberCount, authUser?.id)}
            action={heroAsk}
            onOpen={() => openPlan(heroFlock.id)}
            onAction={() => heroAsk && openNestAsk(heroFlock.id, heroAsk.kind)}
            onLockMoment={hapticLocked}
            /* The other plans that night: each chip says the reader's state, as a Coming
               up card's does, and the row opens the plan. */
            sameNight={heroNight.filter((f) => !rowPlanIds.has(f.id)).map((f) => ({
              id: f.id,
              name: f.name,
              line: alsoLine(f.eventTime, nestNow),
              chip: planChip(f, { needsVote: f.status === 'voting' && !f.timePassed && needsMyVote(f), voted: iHaveVoted(f) }),
              onClick: () => openPlan(f.id),
            }))}
          />
        )}

        {/* The money opens the money sheet, a vote and a rating open the plan, an invite
            opens Messages, where the invite cards are. */}
        <NestRows rows={nestOpenRows} />

        {/* Null is not zero: while friendCount is still being read the control stays. */}
        {(friendCount !== 0 || myPulse) && (
          <NestPulse
            active={livePulse(myPulse)?.status || null}
            saving={pulseSaving}
            onSet={handleSetPulse}
            friends={nestFriendsOut}
            /* Only for a person known to have friends: the band is drawn
               while the count is still being read, and an empty Nest has its
               own Add friends button. */
            onAddFriends={friendCount > 0 ? openAddFriendsFromNest : undefined}
            onPlanWith={() => {
              setFlockFriends((prev) => mergePlanFriends(prev, nestFriendsOut ? nestFriendsOut.people : []));
              setCurrentScreen('create');
            }}
          />
        )}
        {/* No friends yet, but plans: the way to the people who would answer.
            The Nest's other Add friends doors all go through the same opener. */}
        {nestNoFriendsRow && (
          <button type="button" onClick={openAddFriendsFromNest} style={{ width: '100%', minHeight: '60px', marginBottom: BAND_GAP, padding: '11px 14px 11px 16px', border: 'none', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-card-solid)', display: 'flex', alignItems: 'center', gap: '12px', textAlign: 'left', cursor: 'pointer' }}>
            <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.userPlus('var(--text-secondary)', 18)}</span>
            <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>Add friends</span>
            <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('var(--text-tertiary)', 14)}</span>
          </button>
        )}

        {nestBirdieFirst && nestBirdieSection}

        <div>
          {/* COMING UP. Completed and cancelled plans leave Home: they are
              served by Past and stay reachable from Messages, and without that
              filter the morning after put yesterday's night next to tonight's
              until Home was an archive of every night ever. Filtered at the
              render, not at the load, because Messages and the completed
              detail screen read the same array. What is left after the hero
              and its night is grouped by when (lib/nestTime.js comingGroups),
              a partition of the one sorted list. */}
          <NestComingUp groups={nestComing} labelled={nestComingLabelled} />
        </div>

        {/* STILL OPEN, after the plans to come, only while there are any. */}
        <NestStillOpen cards={nestStillOpen} />

        {!nestBirdieFirst && nestBirdieSection}

        {/* Past flocks only when there is history to see. */}
        {liveFlocks.length > 0 && (
          <footer data-nest-band="footer" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: '20px', marginTop: '-12px' }}>
            {flocks.length > liveFlocks.length && (
              <button type="button" onClick={() => setCurrentScreen('pastFlocks')} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: 0, border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>
                {Icons.clock('var(--accent-purple-text)', 14)} Past flocks
              </button>
            )}
            {/* One Add friends on the page: Out tonight?'s heading carries it
                for a person known to have friends, so the footer draws it
                only when that link is not there. */}
            {!nestNoFriendsRow && !(friendCount > 0) && (
              <button type="button" onClick={openAddFriendsFromNest} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: 0, border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>
                {Icons.userPlus('var(--accent-purple-text)', 14)} Add friends
              </button>
            )}
          </footer>
        )}
        {/* The plans name their venues, which is Google Maps data off a
            Google map, so the page ends on Google's attribution
            (components/ui/GoogleCredit.js), as the Explore list does. */}
        {liveFlocks.some((f) => f.venueId && f.venue && f.venue !== 'TBD') && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '8px 0 0' }}>
            <GoogleMapsMark />
          </div>
        )}

      </div>

      <NestDock
        height={nestDockHeight}
        sosSide={safetyOn && sosCorner.includes('left') ? 'left' : 'right'}
        getScroller={getPageScroller}
        inputRef={aiInputRef}
        isDark={isDark}
        band={nestBirdieBand}
        consented={birdieConsented}
        onAskConsent={nestBirdieAskConsent}
        watchKey={`${aiChatMode}:${aiMessages.length > 0}:${birdieConsented}:${liveFlocks.length}:${flocksLoading}`}
        lineRef={nestDockLineRef}
      />
      {/* BottomNav beside it is called for the same reason. */}
      {SafetyButton()}
      {BottomNav()}
    </div>
  );
  };

  // The past flocks screen was declared here, as an arrow function inside
  // this component, and it was CALLED rather than mounted. It lives in
  // ./screens/PastFlocksScreen.js now, and unlike the create screen it is
  // fetched on demand: currentScreen never starts at 'pastFlocks' and nothing
  // routes here from a URL, so the block was boot-chunk weight for everyone
  // who never taps Past flocks. The state and the loader behind it did not
  // move, because FlockAppInner does not unmount when the user leaves the
  // screen, so a loaded history and a rerun already in flight survive the
  // trip. Everything the screen reads is handed to it as a prop; see the
  // pastFlocksProps object in renderScreen below.

  // Everything the screen reads is handed to it as a prop; see the createScreenProps
  // object in renderScreen below.

  // Joining is real elsewhere (invite links, invite cards); restore this screen only WITH
  // a real join route.

  // EXPLORE SCREEN
  // THE VENUE CARD A MAP PIN OPENS lives in
  // components/venue/ConsumerVenueCard.js as of 2026-09-13, and AnimatedDial,
  // CrowdRealityCheck and getGroupAdmission went with it, because this card was
  // the only reader of all three. Same move and the same reason as the form
  // primitives in components/ui/FormBits.js, with more weight behind it: about
  // 1,300 lines and 57 KB of comment-free source that no first paint can reach,
  // because activeVenue is null at boot and nothing mounts this card until a pin
  // tap, an openVenueDetail call or the window.__flockPanToVenue bridge. It is a
  // fetched chunk now, warmed on idle in warmScreenChunks so the first tap does
  // not pay for the round trip, and rebuilt in rearmLazyScreens because
  // React.lazy remembers a rejected fetch for the life of the page. Everything
  // the body read arrives as a prop under the name it already had, which is what
  // keeps the moved code a verbatim copy of the lines that were here.
  const renderConsumerVenueCard = ({ venueOwnerView = false } = {}) => {
    // The NULL guard stays here, not only inside the module.
    if (!activeVenue) return null;
    const consumerVenueCardProps = {
      HOUR_ORDERING_MIN_GAP, crowdColorFor, crowdInkFor, resolveVenuePhoto,
      activeVenue, allVenues, checkinJustSaved, checkinSaving, colors, confirmClick,
      crowdAlternatives, crowdData, crowdFetchFailed, crowdLoading, handleCheckIn, lastCheckinAt,
      openVenueDetail, partySize, pickingVenueForCreate, pickingVenueForDm, pickingVenueForFlockId,
      pinDmVenueNow, selectedDmId, sensorData, sensorHistory, setActiveVenue, setCrowdAlternatives,
      setCrowdData, setCurrentScreen, setCurrentTab, setPartySize, setPaywallTrigger: openPaywall,
      setPickingVenueForCreate, setPickingVenueForDm, setPickingVenueForFlockId, setSelectedDmId,
      setSelectedFlockId, setSelectedVenueForCreate, setVenueDetailHistory, setVenueDetailReturnTo,
      skipCrowdFetchRef, tableParty, updateFlockVenue, venueDetailHistory, venueDetailReturnTo,
    };
    // Shorthand on purpose, so the name at this call site and the parameter in the module
    // cannot drift apart.
    return (
      <React.Suspense key={activeVenue.id || activeVenue.place_id} fallback={null}>
        <ConsumerVenueCard venueOwnerView={venueOwnerView} {...consumerVenueCardProps} />
      </React.Suspense>
    );
  };

  /* The Discover tab lives in screens/ExploreScreen.js as of 2026-09-13, and
     it is fetched on demand rather than bundled. It was 588 lines declared
     here, the largest screen left in the file and the last one to move: the
     venue search box and its dropdown, the Features rail, the location and
     empty-map banners, the map layer, the live-location strip, the Find Your
     People panel, the Live Events drawer and the category filter bar all rode
     the boot chunk for every account, including the ones that never leave the
     Nest. Everything it reads stays declared here and arrives as props from
     exploreScreenProps below, so the search text, the open rail, the category
     filter, the people results and the events drawer still survive leaving
     the tab.
  */

  /* The full reasoning is at the top of the file it moved to. */

  /* The full reasoning is at the top of the file it moved to. */


  // It also has to tell two different stories.
  const MissingDmPanel = () => (dmsLoading ? (
    <OpeningScreenSkeleton
      kind="dm"
      label="Opening your messages"
      colors={colors}
      onBack={() => { setCurrentScreen('main'); setSelectedDmId(null); }}
    />
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', alignItems: 'center', justifyContent: 'center', gap: '14px', padding: '32px 24px', backgroundColor: 'var(--bg-primary)', textAlign: 'center' }}>
      <BirdieStill size={104} />
      <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: 0, letterSpacing: '-0.005em' }}>This conversation is not here</h2>
      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: 0, maxWidth: '26em', lineHeight: 1.5 }}>
        They may have deleted their account, or you removed this chat. Your other conversations are all still here.
      </p>
      <button
        className="hit44"
        onClick={() => { setCurrentScreen('main'); setSelectedDmId(null); }}
        style={{ marginTop: '4px', padding: '12px 24px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: colors.navy, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}
      >
        Back to Messages
      </button>
    </div>
  ));

  // The chat screen and the plan screen both draw this one, as <MissingFlockPanel />, so
  // it opens as whichever of the two the tap routed to.
  const MissingFlockPanel = useCallback(() => (flocksLoading ? (
    <OpeningScreenSkeleton
      kind={currentScreen === 'detail' ? 'plan' : 'chat'}
      label="Opening your plan"
      colors={colors}
      onBack={() => { setCurrentScreen('main'); setSelectedFlockId(null); }}
    />
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', alignItems: 'center', justifyContent: 'center', gap: '14px', padding: '32px 24px', backgroundColor: 'var(--bg-primary)', textAlign: 'center' }}>
      <BirdieStill size={104} />
      <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: 0, letterSpacing: '-0.005em' }}>This flock isn't open anymore</h2>
      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: 0, maxWidth: '26em', lineHeight: 1.5 }}>
        It was either deleted or you are no longer in it. Your other flocks are all still here.
      </p>
      <button
        className="hit44"
        onClick={() => { setCurrentScreen('main'); setSelectedFlockId(null); }}
        style={{ marginTop: '4px', padding: '12px 24px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: colors.navy, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}
      >
        Back to your plans
      </button>
    </div>
  )), [flocksLoading, currentScreen, colors]);

  // VENUE DASHBOARD SCREEN (For Venue Owners)
  // Parse Google weekdayDescriptions into grouped operating hours
  const parseGoogleHours = (descriptions) => {
    if (!descriptions || !Array.isArray(descriptions)) return [];
    // descriptions = ["Monday: 11:00 AM – 10:00 PM", ...]
    // Google sometimes returns garbled UTF-8 for dashes/spaces — normalize them
    const clean = (s) => s
      .replace(/\u202f|\u00a0|\u2009|\u2008/g, ' ')  // narrow/non-breaking spaces
      .replace(/\u2013|\u2014|\u00e2\u20ac\u201c/g, '–')  // en-dash variants
      .replace(/[^\x20-\x7E–]/g, '')  // strip remaining non-ASCII except en-dash
      .replace(/\s+/g, ' ').trim();
    const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const dayAbbr = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri', Saturday: 'Sat', Sunday: 'Sun' };
    const parsed = descriptions.map(d => {
      const c = clean(d);
      const [dayPart, ...timeParts] = c.split(': ');
      const time = timeParts.join(': ').trim();
      return { day: dayPart.trim(), time };
    }).filter(d => dayOrder.includes(d.day));

    // Group consecutive days with the same hours
    const groups = [];
    for (const entry of parsed) {
      const last = groups[groups.length - 1];
      if (last && last.time === entry.time) {
        last.days.push(entry.day);
      } else {
        groups.push({ days: [entry.day], time: entry.time });
      }
    }

    return groups.map(g => {
      const daysLabel = g.days.length === 1
        ? dayAbbr[g.days[0]]
        : `${dayAbbr[g.days[0]]}-${dayAbbr[g.days[g.days.length - 1]]}`;
      if (g.time === 'Closed' || g.time === 'Open 24 hours') {
        return { days: daysLabel, open: g.time, close: '' };
      }
      const match = g.time.match(/^(.+?)\s*[–-]\s*(.+)$/);
      if (match) {
        return { days: daysLabel, open: match[1].trim(), close: match[2].trim() };
      }
      return { days: daysLabel, open: g.time, close: '' };
    });
  };

  // Venue Dashboard state — hoisted to FlockAppInner so VenueDashboard can be a plain function
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [venueProfile, setVenueProfile] = useState(null);
  // The verification request the owner can now actually make.
  const [verificationRequestBusy, setVerificationRequestBusy] = useState(false);
  const [verificationRequestNote, setVerificationRequestNote] = useState(null);
  const [verificationRequestError, setVerificationRequestError] = useState(null);
  const [promotions, setPromotions] = useState([]);
  const [showPromoModal, setShowPromoModal] = useState(false);
  const [editingPromo, setEditingPromo] = useState(null);
  const [venueEventsList, setVenueEventsList] = useState([]);
  const [showEventModal, setShowEventModal] = useState(false);
  const [editingEvent, setEditingEvent] = useState(null);
  const [venueDashProfileLoaded, setVenueDashProfileLoaded] = useState(false);
  // A reload ASKED FOR, as a count. A checkout that confirmed while the first
  // profile read was still out set the loaded flag to false when it already
  // was false, so nothing re-read the profile and a venue that had just paid
  // stayed on Free under a "Roost is on." toast (venue audit 2026-10-03). The
  // count always moves, and the read it starts is the one whose answer counts.
  const [venueProfileAsk, setVenueProfileAsk] = useState(0);
  const venueProfileReadRef = useRef(0);
  const [venueInfo, setVenueInfo] = useState({ name: '', address: '', phone: '' });
  // Hardware sensor data for the venue owner dashboard's analytics tab
  const [ownerSensorData, setOwnerSensorData] = useState(null);
  const [ownerSensorHistory, setOwnerSensorHistory] = useState([]);
  const [ownerSensorStatus, setOwnerSensorStatus] = useState(null);
  // The same sensor's table zones (GET /api/sensors/:placeId/tables), and its tables in
  // use by hour over the last 7 days.
  const [ownerTables, setOwnerTables] = useState(undefined);
  const [ownerTableHours, setOwnerTableHours] = useState(undefined);
  const [ownerTablesSeen, setOwnerTablesSeen] = useState(false);
  const [ownerTablesLocked, setOwnerTablesLocked] = useState(false);
  const [ownerTableWaits, setOwnerTableWaits] = useState(undefined);
  const [ownerTableIncoming, setOwnerTableIncoming] = useState(undefined);
  const [ownerTableStats, setOwnerTableStats] = useState(undefined);
  const [ownerTableCameraLooks, setOwnerTableCameraLooks] = useState(undefined);
  const [ownerTableSettings, setOwnerTableSettings] = useState(undefined);
  const ownerTablesLive = !!(ownerTables && Array.isArray(ownerTables.tables) && ownerTables.tables.length > 0);
  // The place whose stats this visit has read, so a return to the tab does
  // not read them again; cleared with the stats.
  const ownerTableStatsReadFor = useRef(null);
  const [ownerVenuePlaceId, setOwnerVenuePlaceId] = useState(null);
  const [ownerVenueZone, setOwnerVenueZone] = useState(null);
  const ownerVenueTimeZone = ownerVenueZone && ownerVenuePlaceId && ownerVenueZone.placeId === ownerVenuePlaceId
    ? ownerVenueZone.timeZone
    : null;
  const [editingVenueInfo, setEditingVenueInfo] = useState(false);
  // The fuller intake, editable AFTER onboarding.
  const [venueIntakeDraft, setVenueIntakeDraft] = useState(null);
  const [savingVenueIntake, setSavingVenueIntake] = useState(false);
  const [operatingHours, setOperatingHours] = useState([]);
  const [showHoursModal, setShowHoursModal] = useState(false);
  /* A ref rather than another piece of state: nothing renders the snapshot, it only has
     to survive between the tap that opens the editor and the tap that abandons it. */
  const hoursBeforeEditRef = useRef([]);
  const openHoursEditor = useCallback(() => {
    hoursBeforeEditRef.current = operatingHours;
    setShowHoursModal(true);
  }, [operatingHours]);
  const cancelHoursEditor = useCallback(() => {
    setOperatingHours(hoursBeforeEditRef.current);
    setShowHoursModal(false);
  }, []);
  const [dealDescription, setDealDescription] = useState('');
  // All Day, not Happy Hour: a deal in the Happy Hour slot reaches only people
  // the server knows are 21 (lib/drinkDeals.js).
  const [dealTimeSlot, setDealTimeSlot] = useState('All Day');
  // The quick deal's own words for when it runs, used while its Custom chip is picked
  // (dealTimeSlot === PROMO_CUSTOM).
  const [dealCustomTime, setDealCustomTime] = useState('');
  const [realIncomingFlocks, setRealIncomingFlocks] = useState([]);
  // A failed list read is NOT an empty list. Every one of these lists renders a
  // confident empty state from an empty array — "No promotions yet. Create your
  // first one!", "No flock has you in its vote yet", "No reviews yet" — so a network blip
  // on the dashboard load told a venue owner their content was gone and, on the
  // promotions tab, invited them to type it in again. `.catch(() => ({ … }))`
  // is what made that indistinguishable from the truth.
  //
  // `incomingFlocksLocked` is a SEPARATE flag from `incomingFlocks`, not a
  // fancier spelling of it. GET /incoming-flocks carries no plan gate: the
  // feed is free on every plan (VENUE-PRICING.md section 4). A 403
  // UPGRADE_REQUIRED from it would be a plan refusal, not a failed read, and
  // "Try again" on one is a button that can only ever refuse again, which is
  // the control-that-cannot-succeed this dashboard has already removed twice.
  const [venueListErrors, setVenueListErrors] = useState({
    promotions: false, events: false, reviews: false, incomingFlocks: false, incomingFlocksLocked: false,
  });
  /* And whether each read has landed at all, which is a different question from whether
     it failed. */
  const [venueListLoaded, setVenueListLoaded] = useState({ promotions: false, events: false, incomingFlocks: false });
  /* `loaded` IS SEPARATE FROM `stats`, and it has to be. The empty state under
     this list says "No reviews yet. Reviews from Flock users will appear here",
     which a venue owner reads as "nobody has reviewed us" -- a claim about
     their own standing, made before the read has landed. The failed read
     already suppresses it (venueListErrors.reviews); the SECONDS BEFORE the
     read lands did not, so the sentence was shown on the way in every time the
     tab was opened. `stats` cannot stand in for this: the server may answer a
     venue with no reviews without one, so null means both "nothing yet" and
     "nothing back yet". */
  const [venueReviewsData, setVenueReviewsData] = useState({ reviews: [], stats: null, loaded: false, hasMore: false, nextBefore: null, loadingOlder: false });
  const [replyingToReview, setReplyingToReview] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [venueLogoUrl, setVenueLogoUrl] = useState(null);
  const [venueLogoUploading, setVenueLogoUploading] = useState(false);
  // The logo picker sheet. null = closed, 'loading' = fetching the listing's
  // photos, 'error' = that fetch failed, { photos: [...] } = open.
  const [venueLogoPicker, setVenueLogoPicker] = useState(null);
  // Real model-powered intelligence (replaces the old hardcoded demo numbers).
  // null = loading, {available:false} = no linked Google listing yet.
  const [venueIntel, setVenueIntel] = useState(null);
  const [venueStrip, setVenueStrip] = useState(null);
  // The owner's live 0-100 number.
  const [venueBusyNow, setVenueBusyNow] = useState(null);
  // WHICH busy-now answer is newest.
  const busyNowSeqRef = useRef(0);
  // Slider position while the owner is choosing; null = untouched, so the Set
  // button stays disabled until they actually move it.
  const [venueBusyDraft, setVenueBusyDraft] = useState(null);
  const [venueBusySaving, setVenueBusySaving] = useState(false);
  // Deterministic weekly summary. Same three states as venueIntel.
  const [venueThisWeek, setVenueThisWeek] = useState(null);
  // Map tab data. null = loading, { available: false, reason } = an honest
  // empty state, { available: true, center } = pins are in allVenues and
  // the map can mount centered on the venue.
  const [venueMapState, setVenueMapState] = useState(null);
  // Loads the owner's venue + surroundings THROUGH THE CONSUMER PIPELINE: the same
  // /api/venues lookups and the same /api/crowd/batch scoring that users get.
  const loadVenueMap = React.useCallback(async () => {
    const placeId = venueProfile?.google_place_id;
    if (!placeId) { setVenueMapState({ available: false, reason: 'no_listing' }); return; }
    setVenueMapState(null);
    try {
      const detail = await getVenueDetails(placeId);
      const v = detail?.venue;
      const loc = v?.location;
      if (!loc?.latitude || !loc?.longitude) {
        setVenueMapState({ available: false, reason: 'no_coords' });
        return;
      }
      const ownerVenue = {
        place_id: v.place_id || placeId,
        name: v.name,
        formatted_address: v.formatted_address,
        rating: v.rating,
        user_ratings_total: v.user_ratings_total,
        price_level: v.price_level,
        types: v.types || [],
        location: loc,
        photo_url: (v.photos && v.photos[0]) || null,
        // The credit for that same photo, so the sheet the owner's pin opens
        // can draw the photo before its own details read answers.
        photo_attribution: (v.photo_attributions && v.photo_attributions[0]) || null,
        opening_hours: v.opening_hours || null,
        utcOffsetMinutes: v.utcOffsetMinutes != null ? v.utcOffsetMinutes : null,
        timeZone: v.timeZone || null,
      };
      // The same zone keeps the Tables tab's hours chart on the venue's clock.
      if (typeof v.timeZone === 'string' && v.timeZone) setOwnerVenueZone({ placeId, timeZone: v.timeZone });
      let nearby = [];
      try {
        const res = await searchVenues('popular restaurants cafes bars fast food', `${loc.latitude},${loc.longitude}`);
        nearby = res?.venues || [];
      } catch { /* the owner's own pin still renders; nearby stays empty */ }
      const raw = [ownerVenue, ...nearby];
      setAllVenues(venuesToMapPins(raw));
      setPinsFor('');
      requestCrowdScores(raw);
      setVenueMapState({ available: true, center: { lat: loc.latitude, lng: loc.longitude } });
    } catch (e) {
      setVenueMapState({ available: false, reason: 'load_failed', detail: servedReason(e) });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueProfile?.google_place_id, venuesToMapPins, requestCrowdScores]);
  useEffect(() => {
    if (venueTab !== 'map' || !venueProfile) return;
    loadVenueMap();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueTab, venueProfile?.google_place_id]);
  useEffect(() => {
    if ((venueTab !== 'analytics' && venueTab !== 'map') || !venueProfile) return;
    let cancelled = false;
    // The live number is free at every tier and the Map tab's slider needs
    // it too; forecasts, the strip and this-week stay Analytics-only reads.
    const seq = ++busyNowSeqRef.current;
    const current = () => !cancelled && busyNowSeqRef.current === seq;
    getVenueBusyNow().then((d) => { if (current()) setVenueBusyNow(d); }).catch(() => { if (current()) setVenueBusyNow({ available: false }); });
    // Only for a plan the server has named as Roost (VenueDashboard.js onRoost, the same
    // two stored words).
    if (venueTab === 'analytics' && venueTierKnown && (venueTier === 'pro' || venueTier === 'premium')) {
    getVenueIntelligence().then((d) => { if (!cancelled) setVenueIntel(d); }).catch((e) => { if (!cancelled) setVenueIntel(intelFailure(e)); });
    getVenueStrip().then((d) => { if (!cancelled) setVenueStrip(d); }).catch(() => { if (!cancelled) setVenueStrip({ available: false }); });
    // A refusal is not a failed read: this-week sits behind the Pro gate, so a
    // 403 renders as locked, not as "try again".
    getVenueThisWeek().then((d) => { if (!cancelled) setVenueThisWeek(d); }).catch((e) => { if (!cancelled) setVenueThisWeek({ available: false, locked: e?.status === 403 }); });
    }
    return () => { cancelled = true; };
    // venueTier too: the three Roost reads answer 403 to a free venue, and
    // after a purchase the tier changes while the tab and the place do not,
    // so the refusals stayed on screen for a venue that had just paid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueTab, venueProfile?.google_place_id, venueTier, venueTierKnown]);

  // At expiresAt the reading is dropped and busy-now read again, which also brings in a
  // number set since from another device.
  const busyNowExpiresAt = venueBusyNow?.live?.expiresAt;
  useEffect(() => {
    const at = Date.parse(busyNowExpiresAt);
    if (!Number.isFinite(at)) return undefined;
    const drop = () => setVenueBusyNow((prev) => (prev?.live?.expiresAt === busyNowExpiresAt ? { ...prev, live: null } : prev));
    if (at <= Date.now()) { drop(); return undefined; }
    const t = setTimeout(() => {
      drop();
      const seq = ++busyNowSeqRef.current;
      getVenueBusyNow().then((d) => { if (busyNowSeqRef.current === seq) setVenueBusyNow(d); }).catch(() => {});
    }, at - Date.now());
    return () => clearTimeout(t);
  }, [busyNowExpiresAt]);
  // And on a return to the app with the card on screen: a dashboard left in
  // a pocket comes back to what the server holds now. Same newest-only rule.
  const busyNowSeenVisibleRef = useRef(docVisible);
  useEffect(() => {
    const back = docVisible && !busyNowSeenVisibleRef.current;
    busyNowSeenVisibleRef.current = docVisible;
    if (!back || currentScreen !== 'venueDashboard' || (venueTab !== 'analytics' && venueTab !== 'map') || !venueProfile) return;
    const seq = ++busyNowSeqRef.current;
    getVenueBusyNow().then((d) => { if (busyNowSeqRef.current === seq) setVenueBusyNow(d); }).catch(() => {});
  }, [docVisible, currentScreen, venueTab, venueProfile]);

  // The Try again behind the forecast failure card. Clearing the state first
  // puts the loading line back, so a tap that is doing something looks like it
  // (house rule 10: a button that appears to do nothing is the failure).
  const retryVenueIntel = () => {
    setVenueIntel(null);
    getVenueIntelligence()
      .then((d) => setVenueIntel(d))
      .catch((e) => setVenueIntel(intelFailure(e)));
  };

  // The one place a verification request is made, shared by both surfaces that offer the
  // button (the analytics top card and the Roost card under it).
  const requestVerificationNow = async () => {
    const res = await requestVenueVerification();
    setVerificationRequestNote(res?.message || null);
    setVenueProfile((prev) => (prev ? {
      ...prev,
      verification_status: res?.verification_status || 'pending',
      verification_requested_at: res?.verification_requested_at ?? prev.verification_requested_at,
    } : prev));
    return res?.message || null;
  };

  const handleRequestVerification = async () => {
    if (verificationRequestBusy) return;
    setVerificationRequestBusy(true);
    setVerificationRequestError(null);
    try {
      await requestVerificationNow();
    } catch (err) {
      if (needsEmailVerification(err, 'request verification')) return;
      setVerificationRequestError(userMessage(err, 'The request did not go through. Try again.'));
    } finally {
      setVerificationRequestBusy(false);
    }
  };

  // After the owner's number lands or clears, refetch the venue's PUBLISHED consumer
  // score through the same endpoint users hit.
  const refreshOwnerPublishedScore = async () => {
    const pid = venueProfile?.google_place_id;
    if (!pid) return;
    try {
      const data = await getCrowdPrediction(pid);
      if (data && typeof data.score === 'number') {
        setCrowdPredictions(prev => ({ ...prev, [pid]: { ...(prev[pid] || {}), placeId: pid, score: data.score, label: data.label, confidenceBasis: data.confidenceBasis || null, ownerReport: data.ownerReport || null, fetchedAt: Date.now() } }));
        setAllVenues(prev => withVenueCrowd(prev, pid, data.score, data.label));
      }
      if (activeVenue?.place_id === pid) setCrowdData(data ? { ...data, forPlaceId: pid } : null);
    } catch { /* the next card open refetches anyway */ }
  };

  const handleSetBusyNow = async () => {
    // This mirrors `sliderValue` in renderBusyNowCard, so the button always posts the
    // figure under the owner's finger rather than refusing because no drag happened.
    const shown = venueBusyDraft != null ? venueBusyDraft : (venueBusyNow?.live ? venueBusyNow.live.percent : 50);
    if (shown == null) return;
    setVenueBusySaving(true);
    try {
      const d = await updateVenueBusyNow(Math.round(shown));
      // Newer than any read still out (busyNowSeqRef).
      busyNowSeqRef.current += 1;
      setVenueBusyNow(d);
      setVenueBusyDraft(null);
      refreshOwnerPublishedScore();
      // A strike-suppressed venue's number is recorded but not served, and
      // the answer says so. The card's own suppressed wording, cut short.
      showToast(d?.suppressed
        ? 'Your live numbers are paused, so users see the forecast for now.'
        : 'Users see your number now.');
    } catch (e) {
      showToast(userMessage(e, "That didn't save. Try again."), 'error');
    } finally {
      setVenueBusySaving(false);
    }
  };

  const handleClearBusyNow = async () => {
    setVenueBusySaving(true);
    try {
      await clearVenueBusyNow();
      // A read started now is newer than any still out from before the clear.
      const seq = ++busyNowSeqRef.current;
      const d = await getVenueBusyNow().catch(() => ({ ...venueBusyNow, live: null }));
      if (busyNowSeqRef.current === seq) setVenueBusyNow(d);
      setVenueBusyDraft(null);
      refreshOwnerPublishedScore();
      showToast('Cleared. Users see the forecast again.');
    } catch (e) {
      showToast(userMessage(e, "Couldn't clear it. It expires on its own."), 'error');
    } finally {
      setVenueBusySaving(false);
    }
  };

  // The venue logo is one of the listing's own Google photos, picked from the
  // set our photo proxy already serves for the venue's place id.
  //
  // It used to be a file upload through uploadProfileImage, and that was broken
  // twice over. First, the handler destructured { url } from a call that
  // returns { profile_image_url }, so the photoUrl it sent the server had been
  // undefined since the day it was written. Second, even fixed, it could never
  // work again: the avatar store returns a moderated data: URL, and
  // PUT /api/venue-profile deliberately refuses the data: shape because it
  // cannot tell our moderated data URL from a raw unscreened one. The server
  // stores exactly one kind of photo_url, the /api/venues/photo?... proxy path
  // this app mints, so the honest control is a picker over those photos, not
  // an upload button that can only ever 400.
  const venueLogoPlaceId = venueProfile?.google_place_id || ownerVenuePlaceId || null;

  // The dashboard header's backdrop: one of the linked listing's own photos,
  // the one that is not already the logo when there is a choice. Details is a
  // paid Places call, so it is read only once the dashboard is open and once
  // per place id after that. With no listing, or a read that fails, the
  // header uses a generated interior for the venue's kind (lib/venueCover.js).
  // The listing photo keeps Google's credit for it (photo_attributions is
  // index-aligned with photos), which the header draws in its corner: a
  // Places photo is drawn with its photographer's name.
  const [venueCover, setVenueCover] = useState({ placeId: null, url: null, credit: null });
  const venueCoverUrl = venueCover.placeId === venueLogoPlaceId ? venueCover.url : null;
  const venueCoverCredit = venueCover.placeId === venueLogoPlaceId ? venueCover.credit : null;
  const onVenueDashboard = currentScreen === 'venueDashboard';
  useEffect(() => {
    if (!onVenueDashboard || !venueLogoPlaceId || venueCover.placeId === venueLogoPlaceId) return undefined;
    let live = true;
    getVenueDetails(venueLogoPlaceId)
      .then((data) => {
        const photos = data?.venue?.photos || [];
        const notTheLogo = photos.findIndex((u) => u !== venueLogoUrl);
        const i = notTheLogo >= 0 ? notTheLogo : 0;
        if (live) setVenueCover({ placeId: venueLogoPlaceId, url: photos[i] || null, credit: (data?.venue?.photo_attributions || [])[i] || null });
      })
      .catch(() => { if (live) setVenueCover({ placeId: venueLogoPlaceId, url: null, credit: null }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onVenueDashboard, venueLogoPlaceId]);

  const openVenueLogoPicker = async () => {
    if (!venueLogoPlaceId) return;
    setVenueLogoPicker('loading');
    try {
      const data = await getVenueDetails(venueLogoPlaceId);
      // Each tile is drawn with Google's credit for its photo.
      setVenueLogoPicker({ photos: data?.venue?.photos || [], credits: data?.venue?.photo_attributions || [] });
    } catch (err) {
      setVenueLogoPicker('error');
    }
  };

  const handleVenueLogoPick = async (url) => {
    // What to fall back to if this does not land.
    const previousLogo = venueLogoUrl;
    setVenueLogoPicker(null);
    setVenueLogoUrl(url);
    try {
      setVenueLogoUploading(true);
      const saved = await updateVenueProfile({ photoUrl: url });
      // The server stores the proxy path normalized to its relative form, so
      // re-read it through the same resolver the profile load uses.
      if (saved?.photo_url) setVenueLogoUrl(resolveVenuePhoto(saved.photo_url));
    } catch (err) {
      console.error('Logo save failed:', err);
      setVenueLogoUrl(previousLogo);
      showToast(userMessage(err, "That logo didn't save. Try again."), 'error');
    } finally {
      setVenueLogoUploading(false);
    }
  };

  // ONE definition of "read the promotions list" and "read the events list",
  // shared by the dashboard load and by the Try again button the error state
  // renders. Two rules both of them keep:
  const loadVenuePromotions = React.useCallback(async () => {
    try {
      const d = await getVenuePromotions();
      setPromotions(d?.promotions || []);
      setVenueListLoaded(prev => (prev.promotions ? prev : { ...prev, promotions: true }));
      setVenueListErrors(prev => (prev.promotions ? { ...prev, promotions: false } : prev));
      return true;
    } catch (err) {
      setVenueListErrors(prev => (prev.promotions ? prev : { ...prev, promotions: true }));
      return false;
    }
  }, []);

  const loadVenueEvents = React.useCallback(async () => {
    try {
      const d = await getVenueEvents();
      // Capacity is real (the owner types it).
      setVenueEventsList((d?.events || []).map(e => ({
        id: e.id, title: e.title, date: e.event_date, time: e.event_time,
        capacity: e.capacity, hidden_by_moderation: isModerationHidden(e),
        public_status: e.public_status || null,
      })));
      setVenueListLoaded(prev => (prev.events ? prev : { ...prev, events: true }));
      setVenueListErrors(prev => (prev.events ? { ...prev, events: false } : prev));
      return true;
    } catch (err) {
      setVenueListErrors(prev => (prev.events ? prev : { ...prev, events: true }));
      return false;
    }
  }, []);

  // Reviews are other people's words about this venue, so there is no "create
  // your first one" to suppress — but "No reviews yet. Reviews from Flock users
  // will appear here." is the same lie in a quieter voice, and it is the line a
  // venue owner would read as "nobody has reviewed us". The rating overview is
  // worse: a swallowed read left `stats` null, which renders that copy under a
  // card that has a real average sitting on the server.
  const loadVenueReviews = React.useCallback(async () => {
    try {
      const d = await getVenueReviews();
      setVenueReviewsData({
        reviews: d?.reviews || [],
        stats: d?.stats || null,
        loaded: true,
        hasMore: !!d?.hasMore,
        nextBefore: d?.nextBefore || null,
        loadingOlder: false,
      });
      setVenueListErrors(prev => (prev.reviews ? { ...prev, reviews: false } : prev));
      return true;
    } catch (err) {
      setVenueListErrors(prev => (prev.reviews ? prev : { ...prev, reviews: true }));
      return false;
    }
  }, []);

  // The page below the one on screen.
  const loadOlderVenueReviews = React.useCallback(async (before) => {
    if (!before) return false;
    setVenueReviewsData(prev => ({ ...prev, loadingOlder: true }));
    try {
      const d = await getVenueReviews(before);
      setVenueReviewsData(prev => {
        const known = new Set((prev.reviews || []).map(r => r.id));
        const older = (d?.reviews || []).filter(r => !known.has(r.id));
        return {
          ...prev,
          reviews: [...(prev.reviews || []), ...older],
          hasMore: !!d?.hasMore,
          nextBefore: d?.nextBefore || null,
          loadingOlder: false,
        };
      });
      return true;
    } catch (err) {
      setVenueReviewsData(prev => ({ ...prev, loadingOlder: false }));
      return false;
    }
  }, []);

  // The feed is free on every plan now and its route has no gate, but the two
  // failures stay apart here: a 403 UPGRADE_REQUIRED would be the server
  // saying "your plan does not include this", which is permanent until the
  // plan changes, and anything else is a read that might work on the next
  // tap. Both are cleared on a successful read.
  const loadIncomingFlocks = React.useCallback(async () => {
    try {
      const d = await getIncomingFlocks();
      setRealIncomingFlocks(d?.flocks || []);
      setVenueListLoaded(prev => (prev.incomingFlocks ? prev : { ...prev, incomingFlocks: true }));
      // The route answers 200 { flocks: [], unverified: true } for a venue it
      // will not serve yet; that used to render as a confident 0 and "No
      // flock has you in its vote yet".
      const unverified = !!d?.unverified;
      setVenueListErrors(prev => (
        (prev.incomingFlocks || prev.incomingFlocksLocked || prev.incomingFlocksUnverified !== unverified)
          ? { ...prev, incomingFlocks: false, incomingFlocksLocked: false, incomingFlocksUnverified: unverified }
          : prev
      ));
      return true;
    } catch (err) {
      const locked = err?.code === 'UPGRADE_REQUIRED' && err?.data?.reason !== 'ENTITLEMENT_UNAVAILABLE';
      setVenueListErrors(prev => (
        (prev.incomingFlocks === !locked && prev.incomingFlocksLocked === locked)
          ? prev
          : { ...prev, incomingFlocks: !locked, incomingFlocksLocked: locked }
      ));
      return false;
    }
  }, []);

  /*
     Live moderation takedowns The client half of backend/routes/admin.js's
     'content_removed'.

     Both subscriptions go through services/socket.js's registry, so they
     survive the socket being rebuilt on a token swap or a session expiry.
  */
  React.useEffect(() => {
    const applyRemoval = (data, hidden) => {
      const ev = {
        contentType: data?.contentType,
        contentId: data?.contentId,
        flockId: data?.flockId ?? null,
      };
      if (!ev.contentType || ev.contentId == null) return;
      // The map is the gate, not a comment.
      const target = Object.prototype.hasOwnProperty.call(TAKEDOWN_HANDLED, ev.contentType)
        ? TAKEDOWN_HANDLED[ev.contentType]
        : null;
      if (!target || target === 'none') return;
      switch (ev.contentType) {
        case 'flock_message':
        case 'guest_rsvp':
          // Every read path filters is_hidden, so re-opening the thread or the roster
          // brings it back on its own.
          if (!hidden) break;
          // Logged, so a history read already in flight cannot put it back.
          if (ev.contentType === 'flock_message') noteRetraction(retractionsRef, { kind: 'flock', messageId: ev.contentId });
          setFlocks(prev => applyTakedownToFlocks(prev, ev));
          // Scoped to the matching type because messages.id and direct_messages.id are
          // separate sequences that collide constantly.
          if (ev.contentType === 'flock_message') {
            setFlockReplyingTo((cur) => (cur && sameContentId(cur.id, ev.contentId) ? null : cur));
          }
          break;
        case 'dm':
          if (!hidden) break;
          noteRetraction(retractionsRef, { kind: 'dm', messageId: ev.contentId });
          setDirectMessages(prev => applyTakedownToDms(prev, ev));
          setDmReplyingTo(prev => (prev && sameContentId(prev.id, ev.contentId) ? null : prev));
          break;
        case 'venue_promotion':
          // TWO lists, and they hold different rows, so both calls are unconditional
          // rather than a branch on who this client is.
          setPromotions(prev => setModerationHidden(prev, ev.contentId, hidden));
          // A VIEWER's open card is a public read that filters is_hidden, so there is
          // nothing to mark there and the row simply has to go.
          if (hidden) setVenueDetailPromos(prev => dropContentById(prev, ev.contentId));
          if (hidden && editingPromo && sameContentId(editingPromo.id, ev.contentId)) {
            setShowPromoModal(false);
            setEditingPromo(null);
          }
          break;
        case 'venue_event':
          // The promotion's two lists, for events: the owner's own is marked,
          // and a viewer's open card, filled by GET /public-events, drops it.
          setVenueEventsList(prev => setModerationHidden(prev, ev.contentId, hidden));
          if (hidden) setVenueDetailEvents(prev => dropContentById(prev, ev.contentId));
          if (hidden && editingEvent && sameContentId(editingEvent.id, ev.contentId)) {
            setShowEventModal(false);
            setEditingEvent(null);
          }
          break;
        case 'venue_review':
          if (hidden) setVenueDetailReviews(prev => dropContentById(prev, ev.contentId));
          break;
        case 'venue_reply':
          if (hidden) setVenueDetailReviews(prev => dropReplyById(prev, ev.contentId));
          setVenueReviewsData(prev => markReplyModeration(prev, ev.contentId, hidden));
          break;
        default:
          // 'story' lands here, and so does any type added to admin.js later.
          break;
      }
    };
    const offRemoved = onContentRemoved((data) => applyRemoval(data, true));
    const offRestored = onContentRestored((data) => applyRemoval(data, false));
    return () => { offRemoved(); offRestored(); };
    // Re-subscribing when a composer opens or closes is what lets the two
    // branches above read it directly instead of through a mirror ref. The
    // registry makes that free: an unsubscribe and a subscribe are a Set delete
    // and a Set add, and no event can slip through the gap because cleanup and
    // setup run in the same commit.
  }, [editingPromo, editingEvent]);

  // Back from Stripe after buying Roost, or from its billing portal
  // (VENUE_BILLING_RETURN, read at the bottom of this file).
  useEffect(() => {
    if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return;
    const ret = VENUE_BILLING_RETURN;
    if (!ret) return;
    VENUE_BILLING_RETURN = null;
    if (ret.kind === 'cancelled') {
      showToast('Checkout cancelled. Nothing was charged.', 'info');
      return;
    }
    if (ret.kind === 'manage') {
      setVenueDashProfileLoaded(false);
      setVenueProfileAsk((n) => n + 1);
      return;
    }
    settleVenueCheckout({ sessionId: ret.sessionId, confirm: confirmVenueCheckout }).then((outcome) => {
      setVenueDashProfileLoaded(false);
      setVenueProfileAsk((n) => n + 1);
      if (outcome === 'roost') showToast('Roost is on.');
      else if (outcome === 'refused') showToast('Your venue is not verified for that listing, so we cancelled this purchase and refunded anything it charged.', 'info');
      else if (outcome === 'pending') showToast('Your payment went through. Roost can take a minute to switch on.', 'info');
      else if (outcome === 'incomplete') showToast('That checkout has not finished. If you paid, Roost will switch on shortly.', 'info');
      else showToast('We could not confirm your purchase yet. If you paid, Roost will switch on shortly.', 'info');
    });
  }, [showToast]);

  // Load venue profile + all dashboard data when entering
  React.useEffect(() => {
    if (currentScreen === 'venueDashboard' && !venueDashProfileLoaded) {
      const read = ++venueProfileReadRef.current;
      getVenueProfile().then(async (p) => {
        // A later read (a reload asked for while this one was out) owns the
        // answer: this one may describe the plan from before the purchase.
        if (read !== venueProfileReadRef.current) return;
        setVenueProfile(p);
        setVenueDashProfileLoaded(true);
        if (p) {
          setVenueInfo(prev => ({
            name: p.business_name || prev.name,
            address: p.location || prev.address,
            phone: p.phone || prev.phone,
          }));
          if (p.tier && ['free', 'premium', 'pro'].includes(p.tier)) {
            setVenueTier(p.tier);
            setVenueTierKnown(true);
          }
          setVenueTierEndsAt(p.tier_expires_at || null);
          setVenueTierSource(p.tier_source || null);
          setVenueTierReason(p.tier_reason || null);
          setVenueBillingOn(p.billing_enabled !== false);
          // Load saved logo. photo_url is stored as the RELATIVE proxy path
          // (/api/venues/photo?...), which is not an origin this SPA serves —
          // rendered raw it 404s against Vercel. resolveVenuePhoto prefixes
          // BASE_URL, exactly as every other photo_url read in this file does,
          // and passes grandfathered absolute values through untouched.
          if (p.photo_url) setVenueLogoUrl(resolveVenuePhoto(p.photo_url));
          // Validate hours have real open/close times (not just "Open 24 hours" from bad
          // parse)
          const savedHours = p.operating_hours && Array.isArray(p.operating_hours) ? p.operating_hours : [];
          // 'Open 24 hours' is a valid answer for a venue that is: treating it as
          // invalid re-fetched Google on every load for those venues.
          const hoursValid = savedHours.length > 0 && savedHours.some(h => h.open && (h.open === 'Open 24 hours' || (h.close && h.open !== 'Closed')));
          if (hoursValid) {
            setOperatingHours(savedHours);
          }

          // The venue's own Google place id, which is what the Live Sensor panel is keyed
          // on.
          const savedPlaceId = p.google_place_id || venueOnboardingData.googlePlaceId;
          if (savedPlaceId) setOwnerVenuePlaceId(savedPlaceId);

          // Fetch phone + hours from Google if missing or invalid
          const needsGoogleData = !p.phone || !hoursValid;
          if (needsGoogleData && p.business_name) {
            const expectedName = p.business_name.toLowerCase();
            // Returns venue object if place_id resolves to correct venue, else null
            const fetchAndVerify = async (placeId) => {
              if (!placeId) return null;
              try {
                const data = await getVenueDetails(placeId);
                const venue = data.venue || data;
                if (!venue?.name) return null;
                // Verify the fetched venue name matches our business name (fuzzy: one contains the other)
                const fetchedName = venue.name.toLowerCase();
                const matches = fetchedName.includes(expectedName) || expectedName.includes(fetchedName);
                return matches ? venue : null;
              } catch (e) { return null; }
            };

            const applyVenue = (venue, placeId, savePlaceId) => {
              let got = false;
              if (venue.formatted_phone_number) {
                const phone = venue.formatted_phone_number;
                setVenueInfo(prev => ({ ...prev, phone }));
                updateVenueProfile({ phone, ...(savePlaceId ? { googlePlaceId: placeId } : {}) }).catch(() => {});
                got = true;
              }
              if (venue.opening_hours?.weekdayDescriptions) {
                const parsed = parseGoogleHours(venue.opening_hours.weekdayDescriptions);
                if (parsed.length > 0) {
                  setOperatingHours(parsed);
                  updateVenueProfile({ operatingHours: parsed, ...(savePlaceId ? { googlePlaceId: placeId } : {}) }).catch(() => {});
                  got = true;
                }
              }
              return got;
            };

            // 1) Try saved place ID — only trust result if venue name matches
            // (savedPlaceId is resolved and published above, unconditionally.)
            const verifiedVenue = await fetchAndVerify(savedPlaceId);
            // Its zone keeps the Tables tab's hours chart on the venue's clock.
            if (verifiedVenue && typeof verifiedVenue.timeZone === 'string' && verifiedVenue.timeZone) {
              setOwnerVenueZone({ placeId: savedPlaceId, timeZone: verifiedVenue.timeZone });
            }

            // No search fallback, and no re-pointing of the claim.
            if (verifiedVenue) {
              applyVenue(verifiedVenue, savedPlaceId, false);
            }
          }
        }
        // Load all dashboard data in parallel.
        Promise.all([
          loadVenuePromotions(),
          loadVenueEvents(),
          loadIncomingFlocks(),
          loadVenueReviews(),
        ]);
      }).catch(() => {
        if (read !== venueProfileReadRef.current) return;
        setVenueDashProfileLoaded(true);
        // The profile read failing means NONE of the four list reads below it ran.
        setVenueListErrors({
          promotions: true, events: true, reviews: true, incomingFlocks: true, incomingFlocksLocked: false,
        });
      });
    }
  }, [currentScreen, venueDashProfileLoaded, venueProfileAsk]); // eslint-disable-line react-hooks/exhaustive-deps

  // Onboarding closing lets the dashboard load afresh.
  const venueOnboardingWasOpenRef = useRef(false);
  useEffect(() => {
    if (venueOnboardingWasOpenRef.current && !showVenueOnboarding) {
      venueProfileReadRef.current += 1;
      setVenueDashProfileLoaded(false);
      setVenueProfileAsk((n) => n + 1);
    }
    venueOnboardingWasOpenRef.current = showVenueOnboarding;
  }, [showVenueOnboarding]);

  // Pull live sensor data + history for the dashboard analytics tab.
  const ownerSensorRereadRef = useRef(null);
  React.useEffect(() => {
    const pid = ownerVenuePlaceId;
    if (!pid || currentScreen !== 'venueDashboard') return;
    let cancelled = false;
    let turn = 0;
    const read = (again) => {
      const mine = ++turn;
      Promise.all([
        getSensorCurrent(pid).catch(() => null),
        getSensorHistory(pid, 24).catch(() => null),
        // Refused for a claim that is not verified, which reads as no unit.
        getSensorStatus(pid).catch(() => null),
      ]).then(([current, history, status]) => {
        if (cancelled || mine !== turn) return;
        if (current || !again) setOwnerSensorData(current || null);
        if (history || !again) setOwnerSensorHistory(history?.readings || []);
        if (status || !again) setOwnerSensorStatus(status || null);
      });
    };
    read(false);
    ownerSensorRereadRef.current = read;
    joinVenueRoom(pid);
    // Each live push is folded into the hour's bucket the way the server
    // builds it (lib/sensorHistory.js).
    const offUpdate = onVenueSensorUpdate((payload) => {
      if (!payload || payload.venue_place_id !== pid) return;
      setOwnerSensorData(prev => ({
        sensor_data: {
          venue_place_id: pid,
          ir_beam_count: payload.ir_beam_count,
          thermal_headcount: payload.thermal_headcount,
          occupancy: payload.occupancy ?? null,
          occupancy_low: payload.occupancy_low ?? null,
          occupancy_high: payload.occupancy_high ?? null,
          dwell_minutes: payload.dwell_minutes ?? null,
          noise_db: payload.noise_db,
          recorded_at: payload.recorded_at,
        },
        recent_checkins: prev?.recent_checkins || 0,
      }));
      // Folded into the hour's bucket, or a new bucket on the hour; 72 hours kept.
      setOwnerSensorHistory(prev => foldSensorReading(prev, payload, 72));
    });
    // "Last hour check-ins" is the server's count of people over the last hour, each once
    // (routes/sensors.js).
    let countTimer = null;
    const offCheckin = onVenueCheckin((payload) => {
      if (!payload || payload.venue_place_id !== pid) return;
      setOwnerSensorData(prev => prev ? { ...prev, recent_checkins: (prev.recent_checkins || 0) + 1 } : prev);
      clearTimeout(countTimer);
      countTimer = setTimeout(() => {
        getSensorCurrent(pid).then((current) => {
          if (cancelled || !current) return;
          setOwnerSensorData(prev => (prev ? { ...prev, recent_checkins: current.recent_checkins || 0 } : current));
        }).catch(() => {});
      }, 2000);
    });
    return () => {
      cancelled = true;
      clearTimeout(countTimer);
      if (ownerSensorRereadRef.current === read) ownerSensorRereadRef.current = null;
      leaveVenueRoom(pid);
      offUpdate && offUpdate();
      offCheckin && offCheckin();
    };
  }, [ownerVenuePlaceId, currentScreen]);

  // Both sensor cards, the venue sheet's and the dashboard's, read again when the socket
  // comes back and when the app is looked at again.
  const sensorRereadSeenRef = useRef({ tick: reconnectTick, visible: docVisible });
  useEffect(() => {
    const seen = sensorRereadSeenRef.current;
    sensorRereadSeenRef.current = { tick: reconnectTick, visible: docVisible };
    if (!docVisible || (reconnectTick === seen.tick && seen.visible)) return;
    sensorRereadRef.current?.(true);
    ownerSensorRereadRef.current?.(true);
  }, [reconnectTick, docVisible]);

  // The same sensor's tables, for the same place: read when the dashboard
  // opens and again 15 seconds after each answer while it stays open, never
  // two at once (startTablesReading, lib/venueTablesReading.js). The hours
  // are read once per open and, while that read has failed, again after every
  // 20th good tables answer, about five minutes, until one succeeds
  // (startTableHoursReading). Any failure arrives as null; a refusal (403 for
  // anyone but the verified owner or for a plan below Roost, 401 signed out)
  // ends the reading for this open, since asking again cannot change it. The
  // 403 for a plan check the server could not run is not a refusal: it is
  // asked again on the next turn, like a 500 (planCheckFailed).
  React.useLayoutEffect(() => {
    setOwnerTables(undefined);
    setOwnerTableHours(undefined);
    setOwnerTableWaits(undefined);
    setOwnerTableIncoming(undefined);
    setOwnerTableStats(undefined);
    setOwnerTableCameraLooks(undefined);
    setOwnerTableSettings(undefined);
    ownerTableStatsReadFor.current = null;
    setOwnerTablesLocked(false);
    setOwnerTablesSeen(currentScreen === 'venueDashboard' && tablesRemembered(ownerVenuePlaceId));
  }, [ownerVenuePlaceId, currentScreen, venueTier]);
  React.useEffect(() => {
    const pid = ownerVenuePlaceId;
    if (!pid || currentScreen !== 'venueDashboard') return undefined;
    let seenThisVisit = false;
    const hoursReading = startTableHoursReading(() => getSensorTableHours(pid), (hours, zone) => {
      setOwnerTableHours(hours);
      if (zone) setOwnerVenueZone({ placeId: pid, timeZone: zone });
    });
    const stopReading = startTablesReading(() => getSensorTables(pid), (data, { planLocked, refused }) => {
      setOwnerTables((prev) => nextTablesState(prev, data, refused));
      if (planLocked) setOwnerTablesLocked(true);
      if (planLocked || (data && data.tables.length > 0)) {
        seenThisVisit = true;
        setOwnerTablesSeen(true);
        rememberTables(pid);
      } else if (data || refused) {
        forgetTables(pid);
        if (!seenThisVisit) setOwnerTablesSeen(false);
      }
      // A good tables answer is a turn the hours read may be asked again on.
      if (data) hoursReading.turn();
    });
    return () => {
      hoursReading.stop();
      stopReading();
    };
  }, [ownerVenuePlaceId, currentScreen, venueTier]);

  // THE TABLES TAB'S OWN READS, while that tab is on screen with tables on
  // the board (ownerTablesLive): none of the three says anything without
  // them, and the tab is the only reader. The walk-in waits go on the
  // tables' own cadence (startTableWaitsReading), never two out at once,
  // ended by the same refusals; the incoming flocks once a minute; the
  // turn-time stats once per visit, the first time the tab opens live, and
  // again after every 20th good waits answer while that read has failed,
  // the hours' own retry. Every route is under the same plan gate as the
  // tables, so the plan is in the deps for the same reason it is above.
  React.useEffect(() => {
    const pid = ownerVenuePlaceId;
    if (!pid || currentScreen !== 'venueDashboard' || venueTab !== 'tables' || !ownerTablesLive) return undefined;
    const statsReading = ownerTableStatsReadFor.current === pid ? null : startTableStatsReading(() => getSensorTableStats(pid), (stats) => {
      setOwnerTableStats(stats);
      if (stats) ownerTableStatsReadFor.current = pid;
    });
    // The camera's looks today, read each time the tab opens (a day's list moves, unlike
    // the month's stats), retried on the waits' turns while it has failed.
    const looksReading = startTableCameraLooksReading(() => getSensorTableCameraLooks(pid), setOwnerTableCameraLooks);
    const stopWaits = startTableWaitsReading(() => getSensorTableWaits(pid), (data, { refused }) => {
      setOwnerTableWaits((prev) => nextWaitsState(prev, data, refused));
      if (data && statsReading) statsReading.turn();
      if (data) looksReading.turn();
    });
    const stopIncoming = startTableIncomingReading(() => getSensorTableIncoming(pid), (data, { refused }) => {
      setOwnerTableIncoming((prev) => nextIncomingState(prev, data, refused));
    });
    return () => {
      if (statsReading) statsReading.stop();
      looksReading.stop();
      stopWaits();
      stopIncoming();
      setOwnerTableWaits(undefined);
      setOwnerTableIncoming(undefined);
      setOwnerTableCameraLooks(undefined);
    };
  }, [ownerVenuePlaceId, currentScreen, venueTab, ownerTablesLive, venueTier]);

  // THE TABLES SETTINGS, read once each time the Settings tab opens for a
  // venue with tables (ownerTablesSeen: the same flag that puts the Tables
  // card on Settings, the server's lock included, since the settings route
  // has no plan gate and a venue below Roost can still turn its tables off
  // in the app). A failure keeps the answer before it when there is one, so
  // a switch does not vanish on a blip, and is null otherwise, which the
  // card says; the next open of the tab is the retry. Leaving the tab drops
  // a late answer.
  React.useEffect(() => {
    const pid = ownerVenuePlaceId;
    if (!pid || currentScreen !== 'venueDashboard' || venueTab !== 'settings' || !ownerTablesSeen) return undefined;
    const reading = startTableSettingsReading(() => getSensorTableSettings(pid), (settings) => {
      setOwnerTableSettings((prev) => (settings || !prev ? settings : prev));
    });
    return () => reading.stop();
  }, [ownerVenuePlaceId, currentScreen, venueTab, ownerTablesSeen, venueTier]);

  // The tab a dashboard opens on is the one it was left on. A dashboard
  // reopened on Tables stays on it when the tab is in the bar from the first
  // paint (the memory above) or has been earned this visit; otherwise it would
  // open on a blank page under a bar with no Tables in it, so it opens on
  // Analytics instead, and so does one whose first read has just said the
  // venue has no tables. The memory is read here as well as in the reset
  // above because both are layout effects of the same commit, and this one
  // would otherwise judge the reopen by the flag as it was before the reset
  // ran. A layout effect, so the blank page is never painted; on the
  // dashboard only, so leaving it does not start the Analytics reads for a
  // screen nobody is looking at.
  React.useLayoutEffect(() => {
    if (currentScreen === 'venueDashboard' && venueTab === 'tables' && !ownerTablesSeen && !tablesRemembered(ownerVenuePlaceId)) setVenueTab('analytics');
  }, [currentScreen, venueTab, ownerTablesSeen, ownerVenuePlaceId]);

  // A tapped table alert lands on the Tables tab (pushTablesIntent, set by the push
  // handler).
  React.useEffect(() => {
    if (!pushTablesIntent || !authUser) return;
    if (authUser.role !== 'venue_owner' && authUser.role !== 'admin') {
      setPushTablesIntent(false);
      return;
    }
    if (currentScreen !== 'venueDashboard') {
      if (pushTablesReachedRef.current) {
        pushTablesReachedRef.current = false;
        setPushTablesIntent(false);
        return;
      }
      openVenueDashboard();
      return;
    }
    pushTablesReachedRef.current = true;
    if (ownerTablesSeen) {
      setVenueTab('tables');
    } else if (ownerTables === undefined) {
      // The visit's first read is still out.
      return;
    }
    pushTablesReachedRef.current = false;
    setPushTablesIntent(false);
  }, [pushTablesIntent, authUser, currentScreen, ownerTablesSeen, ownerTables, openVenueDashboard]);

  // Seed venueInfo from onboarding data if backend profile hasn't loaded yet
  React.useEffect(() => {
    if (venueOnboardingData.businessName && !venueInfo.name) {
      setVenueInfo(prev => ({
        name: venueOnboardingData.businessName || prev.name,
        address: venueOnboardingData.location || prev.address,
        phone: prev.phone,
      }));
    }
  }, [venueOnboardingData.businessName]); // eslint-disable-line react-hooks/exhaustive-deps

  // The venue owner dashboard was declared here, as an arrow function inside
  // this component, and it was CALLED rather than mounted. It lives in
  // ./screens/VenueDashboard.js now and arrives in its own chunk. The state
  // and the effects above did not move with it: FlockAppInner does not
  // unmount when the owner leaves the dashboard, so the profile, the
  // promotions and the intelligence fetch survive a trip to another screen
  // exactly as they did before, and moving them down would have reset all of
  // it on every exit. Everything the screen reads is handed to it as a prop;
  // see the props object in renderScreen below.

  // Everything the screen reads is handed to it as a prop; see the revenueScreenProps
  // object in renderScreen below.

  // VENUE ONBOARDING SCREEN
  const venueCategories = ['Bar / Nightclub', 'Restaurant', 'Cafe / Coffee', 'Lounge', 'Rooftop', 'Brewery / Winery', 'Event Space', 'Other'];
  const venueGoals = ['Increase foot traffic', 'Fill slow nights', 'Reach Gen Z audience', 'Promote events', 'Track crowd analytics', 'Offer deals & promos'];

  const venueServiceStyles = [
    { value: 'seated_table', label: 'We seat people at tables' },
    { value: 'counter_order', label: 'Order at the counter, sit anywhere' },
    { value: 'bar_standing', label: 'Mostly standing, order at the bar' },
    { value: 'mixed', label: 'A bit of both' },
  ];
  const venueReservationPolicies = [
    { value: 'walk_in_only', label: 'Walk-ins only' },
    { value: 'reservations_accepted', label: 'We take bookings, walk-ins fine' },
    { value: 'reservations_required', label: 'Booking required' },
  ];
  const venueAgePolicies = [
    { value: 'all_ages', label: 'All ages' },
    { value: 'eighteen_plus', label: '18 and over' },
    { value: 'twenty_one_plus', label: '21 and over' },
  ];
  const venueWeekdays = [
    { value: 'monday', label: 'Mon' },
    { value: 'tuesday', label: 'Tue' },
    { value: 'wednesday', label: 'Wed' },
    { value: 'thursday', label: 'Thu' },
    { value: 'friday', label: 'Fri' },
    { value: 'saturday', label: 'Sat' },
    { value: 'sunday', label: 'Sun' },
  ];
  const venueAnchorTypes = [
    { value: 'stadium_arena', label: 'Stadium or arena' },
    { value: 'college_campus', label: 'College campus' },
    { value: 'transit_hub', label: 'Train or bus station' },
    { value: 'office_district', label: 'Offices' },
    { value: 'theater_music_hall', label: 'Theater or music hall' },
    { value: 'hotel_cluster', label: 'Hotels' },
    { value: 'beach_boardwalk', label: 'Beach or boardwalk' },
    { value: 'nightlife_strip', label: 'A nightlife strip' },
    { value: 'highway_stop', label: 'A highway exit' },
    { value: 'hospital', label: 'A hospital' },
    { value: 'shopping_center', label: 'A shopping center' },
  ];
  const VENUE_MAX_ANCHORS = 6;

  const venueProfileToIntake = (p) => ({
    category: p?.category || '',
    description: p?.description || '',
    goals: Array.isArray(p?.goals) ? p.goals : [],
    capacity: p?.capacity == null ? '' : String(p.capacity),
    serviceStyle: p?.service_style || '',
    hasOutdoorSeating: typeof p?.has_outdoor_seating === 'boolean' ? p.has_outdoor_seating : null,
    reservationPolicy: p?.reservation_policy || '',
    largestWalkinGroup: p?.largest_walkin_group == null ? '' : String(p.largest_walkin_group),
    typicalDwellMinutes: p?.typical_dwell_minutes == null ? '' : String(p.typical_dwell_minutes),
    typicalSpendPerPerson: p?.typical_spend_per_person == null ? '' : String(p.typical_spend_per_person),
    kitchenLastOrder: p?.kitchen_last_order || '',
    lastCall: p?.last_call || '',
    agePolicy: p?.age_policy || '',
    ageRestrictedAfter: p?.age_restricted_after || '',
    eventNights: Array.isArray(p?.event_nights) ? p.event_nights : [],
    eventNote: p?.event_note || '',
    ownerBusyNights: Array.isArray(p?.owner_busy_nights) ? p.owner_busy_nights : [],
    targetNight: p?.target_night || '',
    anchorTypes: Array.isArray(p?.anchor_types) ? p.anchor_types : [],
    anchorNote: p?.anchor_note || '',
    quirks: p?.quirks || '',
  });

  // Plain functions that return jsx, called directly, exactly like the `steps` array
  // below.
  const venueIntakeTone = (dark) => (dark ? {
    label: '#f0ead8', hint: 'rgba(148,163,184,0.6)',
    field: { backgroundColor: 'rgba(255,255,255,0.06)', border: '1.5px solid rgba(148,163,184,0.15)', color: 'white' },
    chipOn: { border: '2px solid #f0ead8', backgroundColor: 'rgba(240,234,216,0.12)', color: '#f0ead8' },
    chipOff: { border: '1.5px solid rgba(148,163,184,0.15)', backgroundColor: 'rgba(255,255,255,0.04)', color: 'rgba(148,163,184,0.7)' },
  } : {
    label: 'var(--text)', hint: 'var(--text-muted)',
    field: { backgroundColor: 'var(--surface)', border: '1.5px solid var(--border)', color: 'var(--text)' },
    chipOn: { border: '2px solid var(--navy)', backgroundColor: 'var(--navy-soft, rgba(26,39,68,0.08))', color: 'var(--navy)' },
    chipOff: { border: '1.5px solid var(--border)', backgroundColor: 'transparent', color: 'var(--text-muted)' },
  });

  const renderVenueChips = ({ options, value, onChange, multi = false, max = null, dark = true, label }) => {
    const t = venueIntakeTone(dark);
    const selected = multi ? (value || []) : value;
    const isOn = (v) => (multi ? selected.includes(v) : selected === v);
    return (
      <div role="group" aria-label={label} style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        {options.map((opt) => {
          const on = isOn(opt.value);
          // A cap that silently ignores the click is a dead button.
          const capped = multi && max != null && !on && selected.length >= max;
          return (
            <button
              className="hit44" key={opt.value} type="button" aria-pressed={on} disabled={capped}
              onClick={() => {
                if (multi) onChange(on ? selected.filter((s) => s !== opt.value) : [...selected, opt.value]);
                else onChange(on ? '' : opt.value);
              }}
              style={{
                padding: '10px 14px', borderRadius: 'var(--r-xl)', fontSize: 'var(--t-label)', fontWeight: '600',
                cursor: capped ? 'not-allowed' : 'pointer', opacity: capped ? 0.4 : 1, transition: 'all 0.15s',
                ...(on ? t.chipOn : t.chipOff),
              }}
            >{opt.label}</button>
          );
        })}
      </div>
    );
  };

  const renderVenueField = ({ label, dark = true, children }) => {
    const t = venueIntakeTone(dark);
    return (
      <div style={{ marginBottom: '18px' }}>
        <div style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: t.label, marginBottom: '8px' }}>{label}</div>
        {children}
      </div>
    );
  };

  // type="number" with inputMode so phones show a keypad, and min/max mirroring
  // backend/validators/venueIntake.js BOUNDS.
  const renderVenueNumber = ({ value, onChange, min, max, placeholder, ariaLabel, suffix, dark = true }) => {
    const t = venueIntakeTone(dark);
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        <input
          type="number" inputMode="numeric" aria-label={ariaLabel} min={min} max={max}
          value={value} placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off" data-lpignore="true" data-form-type="other"
          style={{ width: suffix ? '140px' : '100%', padding: '12px 14px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', ...t.field }}
        />
        {suffix && <span style={{ fontSize: 'var(--t-label)', color: t.hint }}>{suffix}</span>}
      </div>
    );
  };

  const renderVenueTime = ({ value, onChange, ariaLabel, dark = true }) => {
    const t = venueIntakeTone(dark);
    return (
      <input
        type="time" aria-label={ariaLabel} value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        style={{ padding: '12px 14px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', ...t.field }}
      />
    );
  };


  const NfcCheckinScreen = () => (
    <NfcCheckinView
      placeId={nfcPlaceId}
      sig={nfcSig}
      onViewVenue={(pid) => {
        // Reset the URL so a refresh does not re-trigger the tap. On the web
        // '/' is the marketing site, so the app path is what a refresh needs.
        if (typeof window !== 'undefined' && window.history?.replaceState) {
          window.history.replaceState({}, '', window.Capacitor?.isNativePlatform?.() ? '/' : '/app');
        }
        setNfcPlaceId(null);
        setCurrentScreen('main');
        setCurrentTab('explore');
        // The venue sheet, with real coordinates, rather than a pan to a
        // marker that is not loaded yet on a map that is not mounted yet.
        if (pid) openVenueDetail(pid, null, { panMap: true });
      }}
      onOpenApp={() => {
        if (typeof window !== 'undefined' && window.history?.replaceState) {
          window.history.replaceState({}, '', window.Capacitor?.isNativePlatform?.() ? '/' : '/app');
        }
        setNfcPlaceId(null);
        setCurrentScreen('main');
        setCurrentTab('home');
      }}
    />
  );

  // it is one of the two calls to action on the empty home screen, a new
  // account opens it within seconds, and splitting it would save 4.33 kB
  // gzipped, which does not pay for a chunk fetch at that moment. The state
  // and the effects behind it did not move, because FlockAppInner does not
  // unmount when the user leaves the screen. Everything the screen reads is
  // handed to it as a prop; see the props object in renderScreen below.

  // Redirect unauthorized users away from protected screens (in useEffect, not render)
  React.useEffect(() => {
    if (currentScreen === 'venueDashboard' && authUser?.role !== 'venue_owner' && authUser?.role !== 'admin') {
      setCurrentScreen('main');
    }
    if (currentScreen === 'adminRevenue' && authUser?.role !== 'admin') {
      setCurrentScreen('main');
    }
  }, [currentScreen, authUser]);

  // RENDER - Call functions directly instead of JSX to prevent component recreation
  const isExploreVisible = currentTab === 'explore' && currentScreen === 'main' && !showModeSelection;

  // The map layer below is deliberately never unmounted, so a tab switch is instant.
  const exploreEverVisibleRef = useRef(false);
  if (isExploreVisible) exploreEverVisibleRef.current = true;
  const exploreMounted = exploreEverVisibleRef.current;

  const renderScreen = () => {
    // Show welcome screen for mode selection — only for privileged users
    if (showModeSelection) {
      return WelcomeScreen();
    }
    // Show venue onboarding for venue logins
    if (showVenueOnboarding) {
      // Every value the screen reads, named once and in one place.
      const venueOnboardingProps = {
        onUserPatch,
        setShowModeSelection,
        SearchInputLocal,
        VENUE_MAX_ANCHORS,
        parseGoogleHours,
        renderVenueChips,
        renderVenueField,
        renderVenueNumber,
        renderVenueTime,
        setCurrentScreen,
        setCurrentTab,
        setOperatingHours,
        setShowVenueOnboarding,
        setUserMode,
        setVenueInfo,
        setVenueOnboardingData,
        setVenueOnboardingError,
        setVenueOnboardingStep,
        setVenueSearchError,
        setVenueSearchQuery,
        setVenueSearchResults,
        setVenueSearchState,
        needsEmailVerification,
        userLocation,
        venueAgePolicies,
        venueAnchorTypes,
        venueCategories,
        venueGoals,
        venueOnboardingData,
        venueOnboardingError,
        venueOnboardingStep,
        venueReservationPolicies,
        venueSearchError,
        venueSearchQuery,
        venueSearchResults,
        venueSearchState,
        venueSearchTimer,
        venueServiceStyles,
        venueWeekdays,
      };
      return (
        <React.Suspense fallback={<ScreenChunkFallback />}>
          <VenueOnboarding {...venueOnboardingProps} />
        </React.Suspense>
      );
    }
    // There is no consumer onboarding screen.
    if (currentScreen === 'nfcCheckin') return NfcCheckinScreen();
    if (currentScreen === 'addFriends') {
      // Every value the screen reads, named once and in one place.
      const addFriendsProps = {
        DialogBehavior,
        EmailConfirmLine,
        ListSkeleton,
        SearchInputLocal,
        addFriendsError,
        addFriendsResults,
        addFriendsSearch,
        addFriendsSearching,
        addFriendsTab,
        colors,
        confirmClick,
        contactsDenied,
        contactsLoading,
        contactsPermission,
        contactsResult,
        contactsRetryAt,
        contactsSupported,
        contactsUnavailable,
        contactsUsers,
        decliningRequests,
        dismissNotifAsk,
        emailUnconfirmed,
        focusCodeFieldRequest,
        friendCodeInput,
        friendCodeLoading,
        friendStatuses,
        friendSuggestions,
        friendSuggestionsError,
        handleAcceptFriendRequest,
        handleAddByCode,
        handleAddFriendsSearch,
        handleCancelOutgoingRequest,
        handleDeclineFriendRequest,
        handleInviteFriend,
        handleLookupByNumber,
        handleOpenAppSettings,
        handleSendFriendRequest,
        handleShareMyCode,
        handleSyncContacts,
        handleTogglePhoneDiscovery,
        handleUndoDecline,
        loadAddFriendsData,
        myFriendCode,
        myFriendCodeFailed,
        myFriendCodeQr,
        myName,
        myPhotoUrl,
        notifAskDismissed,
        notifStatus,
        openEditProfile,
        openQrScanner,
        openUserProfile,
        outgoingRequests,
        outgoingRequestsError,
        outgoingRequestsLoaded,
        pendingRequests,
        pendingRequestsError,
        phoneDiscoverable,
        phoneDiscoveryNeedsNumber,
        phoneLookupError,
        phoneLookupInput,
        phoneLookupLoading,
        phoneLookupUsers,
        phoneOnFile,
        requestsTabBadge,
        setAddFriendsResults,
        setAddFriendsSearch,
        setAddFriendsTab,
        setCurrentScreen,
        setFriendCodeInput,
        setNotifStatus,
        setPhoneLookupError,
        setPhoneLookupInput,
        setPhoneLookupUsers,
        showToast,
        startNewDmWithUser,
        styles,
      };
      return (
        <React.Suspense fallback={<ScreenChunkFallback />}>
          {/* The confirm line's resend and re-check, for the component the
              screen is handed (EmailConfirmLine at module scope). */}
          <EmailConfirmContext.Provider value={emailConfirmBound}>
            <AddFriends {...addFriendsProps} />
          </EmailConfirmContext.Provider>
        </React.Suspense>
      );
    }
    if (currentScreen === 'create') {
      // Every value the screen reads, named once and in one place.
      const createScreenProps = {
        DialogBehavior,
        ListSkeleton,
        SearchInputLocal,
        formatEventTime,
        isServerId,
        onVenuePhotoError,
        persistFailedFlockMessage,
        resolveEventTime,
        Toggle,
        authUser,
        colors,
        emailConfirmLine,
        flockBudgetContext,
        flockCashPool,
        flockDate,
        flockFriends,
        flockGhostMode,
        flockName,
        flockNameError,
        flockTime,
        handleInviteSearch,
        inviteResults,
        inviteSearch,
        inviteSearchError,
        inviteSearching,
        isLoading,
        needsEmailVerification,
        newlyCreatedFlockRef,
        openVenueDetail,
        selectedVenueForCreate,
        sendPlanToDm,
        setCurrentScreen,
        setCurrentTab,
        setFlockBudgetContext,
        setFlockCashPool,
        setFlockDate,
        setFlockFriends,
        setFlockGhostMode,
        setFlockName,
        setFlockNameError,
        setFlockTime,
        setFlocks,
        setInviteResults,
        setInviteSearch,
        setIsLoading,
        setPickingVenueForCreate,
        setSelectedFlockId,
        setSelectedVenueForCreate,
        showToast,
        startNewDmWithUser,
        styles,
        suggestedUsers,
      };
      return (
        <React.Suspense fallback={<ScreenChunkFallback />}>
          <CreateScreen {...createScreenProps} />
        </React.Suspense>
      );
    }
    if (currentScreen === 'pastFlocks') {
      // Every value the past flocks screen reads, named once and in one place.
      const pastFlocksProps = {
        DialogBehavior,
        colors,
        handleRerunFlock,
        loadPastFlocks,
        pastFlocks,
        pastFlocksError,
        pastFlocksLoading,
        rerunningFlockId,
        setCurrentScreen,
        styles,
      };
      return (
        <React.Suspense fallback={<ScreenChunkFallback />}>
          <PastFlocksScreen {...pastFlocksProps} />
        </React.Suspense>
      );
    }
    if (currentScreen === 'detail') {
      // Every value the flock detail screen reads, named once and in one place.
      const flockDetailProps = {
        DialogBehavior,
        onVenuePhotoError,
        resolveEventTime,
        voteTotal,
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
        rosterError,
        retryRoster,
        markFlockCompleted,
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
      };
      return (
        <React.Suspense fallback={<ScreenChunkFallback />}>
          <FlockDetail {...flockDetailProps} />
        </React.Suspense>
      );
    }
    if (currentScreen === 'chatDetail') {
      // Every value the chat screen reads, named once and in one place.
      const chatDetailProps = {
        flockReplyingTo,
        setFlockReplyingTo,
        pinMessage,
        unpinMessage,
        // The numeric distance, for the who-is-here card.
        distanceKm,
        userLocation,
        ChatSkeleton,
        DM_PAGE_SIZE,
        DialogBehavior,
        ListSkeleton,
        SearchInputLocal,
        colorsLight,
        crowdColorFor,
        memberCountLabel,
        messagePreview,
        oldestServerId,
        onVenuePhotoError,
        paymentRoutes,
        resolveVenuePhoto,
        voteTotal,
        MissingFlockPanel,
        addReactionToMessage,
        allVenues,
        authUser,
        billPaidBy,
        billSplit,
        billTip,
        billTotal,
        budgetAmount,
        budgetCustom,
        budgetFilteredVenues,
        budgetStatus,
        budgetSubmitting,
        chatGalleryInputRef,
        chatInputHasText,
        chatNavOpen,
        chatSearch,
        chatSearchRef,
        colors,
        confirmClick,
        confirmFlockPlan,
        cancelFlockPlan,
        copiedInviteUrl,
        crowdPredictions,
        eventCrowd,
        eventCrowdLabel,
        dismissNotifAsk,
        flockAtTop,
        flockInviteAllFriends,
        flockInviteCandidates,
        flockInviteFriendsError,
        flockInviteFriendsLoading,
        flockInvitePulses,
        flockInviteRest,
        flockInviteResults,
        flockInviteSearch,
        flockInviteSelected,
        flockInviteSending,
        flockMemberLocations,
        getCategoryColor,
        getMaxPriceLevel,
        getRelativeTime,
        getSelectedFlock,
        handleChatImageSelect,
        handleChatInputChange,
        handleUnsendFlockMessage,
        handleFlockInviteSearch,
        handleSendFlockInvites,
        isDark,
        isLoading,
        isTyping,
        loadFlockInviteFriends,
        loadOlderFlockMessages,
        loadPopularVenues,
        venuesFromLabel,
        locationBannerDismissed,
        messagesLoading,
        messagesError,
        moneyError,
        reloadMoneyState,
        reloadFlockMessages,
        notifAskDismissed,
        notifStatus,
        olderLoading,
        openCameraViewfinder,
        openVenueDetail,
        loadFlockVotes,
        votesError,
        votesLoading,
        votesLoaded,
        openBirdie,
        pendingImage,
        popularVenues,
        profilePic,
        renderFlockInviteRow,
        retryFailedMessage,
        discardFailedMessage,
        selectedFlockId,
        sendChatMessage,
        setBillPaidBy,
        setBillSplit,
        setBillTip,
        setBillTotal,
        setBudgetAmount,
        setBudgetCustom,
        setBudgetStatus,
        setBudgetSubmitting,
        setChatInput,
        setChatNavOpen,
        setChatSearch,
        setCopiedInviteUrl,
        setCurrentScreen,
        setCurrentTab,
        setFlockInviteSearch,
        setFlockInviteSelected,
        setFlocks,
        setIsLoading,
        setLocationBannerDismissed,
        setModerationTarget,
        setNotifStatus,
        setPaymentOptions,
        setPendingImage,
        setPickingVenueForCreate,
        setPickingVenueForFlockId,
        setShowChatPool,
        setShowChatSearch,
        setShowCreateBill,
        setShowFlockInviteModal,
        setShowFlockMenu,
        setShowImagePreview,
        setShowLeaveConfirm,
        setShowPaymentPicker,
        setShowReactionPicker,
        setShowVenueShareModal,
        setShowVotePanel,
        setVenueDetailReturnTo,
        shareImageToChat,
        shareVenueToChat,
        sharingLocationForFlock,
        sharingLocationRef,
        showChatPool,
        showChatSearch,
        showCreateBill,
        showFlockInviteModal,
        showFlockMenu,
        showImagePreview,
        showLeaveConfirm,
        showReactionPicker,
        showToast,
        showVenueShareModal,
        showVotePanel,
        startSharingLocation,
        stopLocationSharing,
        styles,
        myTravel,
        updateTravel,
        reconfirmFlock,
        typingUser,
        updateFlockVenue,
        updateFlockVotes,
      };
      // The key is on the boundary so the element below stays the spread the extraction
      // contract pins.
      return (
        <React.Suspense key={`flock:${selectedFlockId}`} fallback={<ScreenChunkFallback chat />}>
          <ChatDetail {...chatDetailProps} />
        </React.Suspense>
      );
    }
    if (currentScreen === 'dmDetail') {
      // Every value the DM screen reads, named once and in one place.
      const dmDetailProps = {
        unpinDmVenueNow,
        handleUnsendDm,
        ChatSkeleton,
        DM_PAGE_SIZE,
        DialogBehavior,
        SearchInputLocal,
        colorsLight,
        messagePreview,
        oldestServerId,
        onVenuePhotoError,
        resolveVenuePhoto,
        allVenues,
        authUser,
        chatInputHasText,
        colors,
        confirmClick,
        currentScreen,
        deletedDmUserIds,
        dmAtTop,
        dmBlocked,
        dmChatSearch,
        dmChatSearchRef,
        dmGalleryInputRef,
        dmIsTyping,
        dmMemberLocation,
        dmMessagesLoading,
        dmMessagesError,
        reloadDmMessages,
        dmNavOpen,
        dmNotConnected,
        dmFirstMessageAsks,
        dmPendingImage,
        dmPinnedVenue,
        dmReactions,
        dmReplyingTo,
        dmRequestSending,
        dmSharingLocation,
        dmTypingUser,
        dmVenueVotes,
        dmVenueVotesError,
        getCategoryColor,
        getRelativeTime,
        handleDmImageSelect,
        handleDmInputChange,
        isDark,
        loadDmVenueVotes,
        loadOlderDms,
        loadPopularVenues,
        venuesFromLabel,
        olderLoading,
        openCameraViewfinder,
        openUserProfile,
        openVenueDetail,
        popularVenues,
        profilePic,
        retryFailedDm,
        discardFailedDm,
        selectedDm,
        selectedDmId,
        sendDmMessage,
        setChatInput,
        setCurrentScreen,
        setCurrentTab,
        setDeletedDmUserIds,
        setDirectMessages,
        setDmChatSearch,
        setDmMemberLocation,
        setDmNavOpen,
        setDmPendingImage,
        setDmReplyingTo,
        setDmRequestSending,
        setDmSharingLocation,
        startDmLocationSharing,
        setDmVenueVotes,
        setModerationTarget,
        setPickingVenueForCreate,
        setPickingVenueForDm,
        setShowDeleteDmConfirm,
        setShowDmChatSearch,
        setShowDmImagePreview,
        setShowDmMenu,
        setShowDmReactionPicker,
        setShowDmVenueSearch,
        setShowDmVotePanel,
        setVenueDetailReturnTo,
        showDeleteDmConfirm,
        showDmChatSearch,
        showDmImagePreview,
        showDmMenu,
        showDmReactionPicker,
        showDmVenueSearch,
        showDmVotePanel,
        showToast,
        userLocation,
        dismissNotifAsk,
        notifAskDismissed,
        notifStatus,
        setNotifStatus,
      };
      if (!selectedDm) return MissingDmPanel();
      return (
        <React.Suspense key={`dm:${selectedDmId}`} fallback={<ScreenChunkFallback chat />}>
          <DmDetail {...dmDetailProps} />
        </React.Suspense>
      );
    }
    if (currentScreen === 'venueDashboard') {
      if (authUser?.role !== 'venue_owner' && authUser?.role !== 'admin') {
        return null; // useEffect below will redirect
      }
      // Every value the dashboard reads, named once and in one place.
      const venueDashboardProps = {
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
        retryVenueIntel,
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
        setOwnerTableSettings,
        setPickingVenueForCreate,
        setPromotions,
        setReplyText,
        setReplyingToReview,
        setSavingVenueIntake,
        setSelectedVenueForCreate,
        setShowEventModal,
        setShowHoursModal,
        openHoursEditor,
        cancelHoursEditor,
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
        venueCoverCredit,
        venueLogoUrl,
        venueMapState,
        venueOnboardingData,
        venueProfile,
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
      };
      return (
        <React.Suspense fallback={<VenueDashboardSkeleton colors={colors} />}>
          <VenueDashboard {...venueDashboardProps} />
        </React.Suspense>
      );
    }
    if (currentScreen === 'adminRevenue') {
      if (authUser?.role !== 'admin') {
        return null; // useEffect below will redirect
      }
      // Every value the console reads, named once and in one place.
      const revenueScreenProps = {
        adminTab,
        avgSpend,
        colors,
        costsData,
        costsError,
        costsLoading,
        eventsPerVenue,
        fetchCosts,
        fetchResearchLive,
        numVenues,
        operatingCosts,
        operatingCostsSource,
        researchDemoMode,
        researchError,
        researchLiveData,
        researchLoading,
        setAdminTab,
        setAvgSpend,
        setEventsPerVenue,
        setNumVenues,
        setOperatingCosts,
        setOperatingCostsSource,
        setResearchDemoMode,
        setSubscriptionPrice,
        setTakeRate,
        styles,
        subscriptionPrice,
        switchMode,
        takeRate,
      };
      return (
        <React.Suspense fallback={<RevenueScreenSkeleton colors={colors} />}>
          <RevenueScreen {...revenueScreenProps} />
        </React.Suspense>
      );
    }
    // A cold start into a saved venue mode, while its first profile read is
    // out: the dashboard's shapes in place of the Nest (venueBootHold).
    if (venueBootHolding) return <VenueDashboardSkeleton colors={colors} />;
    switch (currentTab) {
      case 'explore': return null; // Rendered persistently below
      case 'calendar': {
        // Every value the Plans tab reads, named once and in one place.
        const calendarScreenProps = {
          EmptyMark,
          ListSkeleton,
          SearchInputLocal,
          BottomNav,
          SafetyButton,
          addEventToCalendar,
          calendarError,
          calendarLoading,
          calendarMonth,
          colors,
          confirmClick,
          feedScroll,
          flocksError,
          flocksLoading,
          formatDateStr,
          getDaysInMonth,
          getEventsForDate,
          getFirstDayOfMonth,
          isDark,
          liveWeather,
          loadCalendar,
          loadFlocks,
          newEventCategory,
          newEventTime,
          newEventTitle,
          newEventVenue,
          removeCalendarEvent,
          selectedDate,
          setCalendarMonth,
          setCurrentScreen,
          setCurrentTab,
          setNewEventCategory,
          setNewEventTime,
          setNewEventTitle,
          setNewEventVenue,
          setSelectedDate,
          setSelectedFlockId,
          setShowAddEvent,
          showAddEvent,
          styles,
          weatherForecast,
        };
        return (
          <React.Suspense fallback={<ScreenChunkFallback />}>
            <CalendarScreen {...calendarScreenProps} />
          </React.Suspense>
        );
      }
      case 'chat': {
        // Every value the Messages tab reads, named once and in one place.
        const chatListScreenProps = {
          EmptyMark,
          ListSkeleton,
          SearchInputLocal,
          messagePreview,
          conversationStamp,
          flockTileInitial,
          flockTileSwatch,
          BottomNav,
          SafetyButton,
          chatListSearchRef,
          chatSearch,
          colors,
          declinedFlockInvites,
          directMessages,
          dmsError,
          dmsLoading,
          dockedRowHeight,
          editingFlockList,
          feedScroll,
          flockOrder,
          flocks,
          flocksError,
          flocksLoading,
          getRelativeTime,
          acceptingInviteId,
          handleAcceptFlockInvite,
          handleDeclineFlockInvite,
          handleRejoinDeclinedFlock,
          highlightedInviteId,
          loadDmConversations,
          loadFlocks,
          openUserProfile,
          pendingFlockInvites,
          pinnedFlockIds,
          setChatSearch,
          setCurrentScreen,
          setCurrentTab,
          setDirectMessages,
          setEditingFlockList,
          setFlockOrder,
          setPinnedFlockIds,
          setSelectedDmId,
          setSelectedFlockId,
          setShowChatSearch,
          setShowNewDmModal,
          showChatSearch,
          simulateTyping,
          styles,
        };
        return (
          <React.Suspense fallback={<ScreenChunkFallback />}>
            <ChatListScreen {...chatListScreenProps} />
          </React.Suspense>
        );
      }
      case 'profile': {
        // Every value the You tab reads, named once and in one place.
        const profileSettingsProps = {
          openVenueDashboard,
          openAdminDashboard,
          onUserUpdated,
          DialogBehavior,
          ListSkeleton,
          PROFILE_SUBSCREEN_TITLES,
          SearchInputLocal,
          openExternal,
          sessionEndCopy,
          BottomNav,
          SafetyButton,
          Toggle,
          answerBirdieConsent,
          authUser,
          birdieConsentBusy,
          birdieConsentError,
          birdieConsented,
          blockedError,
          blockedLoading,
          blockedUsers,
          cashappCashtag,
          colors,
          confirmClick,
          crowdAlertsOn,
          deleteAlertRef,
          deleteConfirmText,
          deleteError,
          deleteNeedsReauth,
          deletePassword,
          deletingAccount,
          editingContact,
          entitlements,
          entitlementsUnknown,
          exportError,
          exportNeedsReauth,
          exportPassword,
          exportReady,
          exportingData,
          flocks,
          flocksError,
          flocksLoading,
          friendCount,
          handleDeleteContact,
          handleEditContact,
          handleExportData,
          handleSaveContact,
          handleTogglePhoneDiscovery,
          handleUnblock,
          isDark,
          isNightModeActive,
          isPro,
          loadBlockedUsers,
          loadPhoneDiscovery,
          loadTrustedContacts,
          locationEnabled,
          needsEmailVerification,
          newContact,
          newInterest,
          notifStatus,
          onLogout,
          paymentSaving,
          pendingRequests,
          phoneDiscoverable,
          phoneDiscoveryBusy,
          phoneDiscoveryError,
          phoneDiscoveryNeedsNumber,
          profileBio,
          profileName,
          profilePhone,
          profilePic,
          profileScreen,
          reliabilityScore,
          safetyLoading,
          safetyOn,
          setAutoMode,
          setCashappCashtag,
          setCropImageSrc,
          setCropOffset,
          setCropZoom,
          setCrowdAlertsEnabled,
          setCurrentScreen,
          setDeleteConfirmText,
          setDeleteError,
          setDeleteNeedsReauth,
          setDeletePassword,
          setDeletingAccount,
          setEditingContact,
          setExportError,
          setExportNeedsReauth,
          setExportPassword,
          setNewContact,
          setNewInterest,
          setNotifStatus,
          setPaymentSaving,
          setPaywallTrigger,
          setPhoneDiscoverable,
          setPhoneDiscoveryError,
          setPhoneDiscoveryNeedsNumber,
          setProfileBio,
          setProfileName,
          setProfilePhone,
          setProfileScreen,
          setSafetyEnabled,
          setShowAddContact,
          setShowDeleteAccount,
          setShowExportData,
          setShowPicModal,
          setUnblockTarget,
          setUserInterests,
          setVenmoUsername,
          setZelleIdentifier,
          showAddContact,
          showDeleteAccount,
          showExportData,
          showToast,
          streak,
          styles,
          suggestedInterests,
          switchMode,
          themeMode,
          toggleLocation,
          toggleTheme,
          trustedContacts,
          trustedContactsError,
          trustedContactsLoaded,
          unblockTarget,
          unblockingId,
          userInterests,
          userMode,
          userStatsLoaded,
          venmoUsername,
          zelleIdentifier,
        };
        return (
        <React.Suspense fallback={<ScreenChunkFallback />}>
          <PendingSwitchesContext.Provider value={pendingSwitches}>
            <ProfileSettings {...profileSettingsProps} />
          </PendingSwitchesContext.Provider>
        </React.Suspense>
      );
      }
      default: return HomeScreen();
    }
  };

  // Which screen the switch above is currently answering with.
  const screenLabel = showModeSelection ? 'modeSelection'
    : showVenueOnboarding ? 'venueOnboarding'
      : currentScreen === 'main' ? `main:${currentTab}`
        : currentScreen;

  const screenKey = currentScreen === 'detail' || currentScreen === 'chatDetail'
    ? `${screenLabel}#${selectedFlockId}`
    : currentScreen === 'dmDetail' ? `${screenLabel}#${selectedDmId}` : screenLabel;

  // The way out of a crashed screen.
  const leaveCrashedScreen = () => {
    // A remembered rejection outlives the screen.
    rearmLazyScreens();
    // Only reachable from the fallback, i.e. only after that screen has already failed to
    // render.
    setShowModeSelection(false);
    setShowVenueOnboarding(false);
    setCurrentTab('home');
    setCurrentScreen('main');
    setProfileScreen('main');
    setActiveVenue(null);
    setShowConnectPanel(false);
  };

  const screenCrashFallback = ({ error, eventId, reload, reset, newerBuild, componentStack, label }) => (
    <>
      <div
        role="alert"
        style={{ flex: 1, minWidth: 0, overflowY: 'auto', backgroundColor: 'var(--bg-primary)', padding: '28px 20px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column' }}
      >
        {/* Centred with auto margins rather than justifyContent, which clips
            the top of an overflowing child instead of scrolling to it. */}
        <div style={{ width: '100%', maxWidth: '340px', margin: 'auto' }}>
          {/*
              Try again below re-arms the chunk, so it is the way out, with one
              exception the boundary reports as newerBuild: the site has moved
              to a newer build and no longer has the file this tab is asking
              for (lib/staleBuild.js). Trying again would ask for that same
              file, so the card says what happened and the button reloads. */}
          <BirdieStill bird={isChunkLoadError(error) ? WARM_BIRD : undefined} size={96} eager style={{ margin: '0 0 12px' }} />
          <span aria-hidden="true" style={{ display: 'inline-flex', marginBottom: '10px' }}>
            {Icons.alertCircle('var(--text-tertiary)', 20)}
          </span>
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>
            {isChunkLoadError(error) ? CHUNK_ERROR_TITLE : 'This screen stopped working'}
          </h2>
          <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
            {isChunkLoadError(error)
              ? CHUNK_ERROR_BODY
              : 'Your account, your flocks and your messages are saved on the server. Anything you were typing on this screen is gone.'}
          </p>
          {newerBuild && (
            <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
              {NEWER_BUILD_NOTE}
            </p>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            {newerBuild ? (
              <button
                type="button"
                className="hit44"
                onClick={reload}
                style={{ flex: '1 1 130px', padding: '13px 16px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: colors.navyBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '700', cursor: 'pointer' }}
              >
                Reload the app
              </button>
            ) : (
              <button
                type="button"
                className="hit44"
                onClick={() => { rearmLazyScreens(); reset(); }}
                style={{ flex: '1 1 130px', padding: '13px 16px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: colors.navyBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '700', cursor: 'pointer' }}
              >
                Try again
              </button>
            )}
            <button
              type="button"
              className="hit44"
              onClick={() => { reset(); leaveCrashedScreen(); }}
              style={{ flex: '1 1 130px', padding: '13px 16px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}
            >
              Go to Nest
            </button>
            {worthReporting(error) && (
              <CrashReportButton
                error={error}
                componentStack={componentStack}
                label={label}
                className="hit44"
                style={{ flex: '1 1 100%', padding: '13px 16px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}
              />
            )}
          </div>
          {worthReporting(error) && (
            <p style={{ fontSize: 'var(--t-meta)', lineHeight: 1.5, color: 'var(--text-tertiary)', margin: '10px 0 0' }}>
              {CRASH_REPORT_NOTE}
            </p>
          )}
          {eventId && (
            <p style={{ fontSize: 'var(--t-meta)', lineHeight: 1.5, color: 'var(--text-tertiary)', margin: '16px 0 0', wordBreak: 'break-word' }}>
              Reference {eventId}
            </p>
          )}
          {/* Something to do on a broken screen. Collapsed behind its own
              button, so the failure and the two ways out are read first. */}
          <FloppyBird />
        </div>
      </div>
      {BottomNav()}
    </>
  );

  // A fallback without that last line strands the user on Discover with no navigation at
  // all.
  const exploreCrashFallback = ({ error, reload, reset, newerBuild, componentStack, label }) => (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
      <div
        role="alert"
        style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '28px 20px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column' }}
      >
        <div style={{ width: '100%', maxWidth: '340px', margin: 'auto' }}>
          <BirdieStill size={96} eager style={{ margin: '0 0 12px' }} />
          <span aria-hidden="true" style={{ display: 'inline-flex', marginBottom: '10px' }}>
            {Icons.alertCircle('var(--text-tertiary)', 20)}
          </span>
          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>
            The map stopped working
          </h2>
          <p style={{ fontSize: 'var(--t-label)', lineHeight: 1.55, color: 'var(--text-secondary)', margin: '0 0 18px' }}>
            {newerBuild
              ? NEWER_BUILD_NOTE
              : 'Nothing you saved is affected. You can try the map again, or pick another tab.'}
          </p>
          {/* newerBuild, as on the screen card above: the site no longer has
              the file Discover asked for, so the button reloads. */}
          {newerBuild ? (
            <button
              type="button"
              className="hit44"
              onClick={reload}
              style={{ padding: '13px 20px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: colors.navyBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '700', cursor: 'pointer' }}
            >
              Reload the app
            </button>
          ) : (
            <button
              type="button"
              className="hit44"
              /* A no-op for every other crash, because the helper only rebuilds a
                 poisoned lazy. */
              onClick={() => { rearmExploreScreen(); rearmMapLibreMapView(); reset(); }}
              style={{ padding: '13px 20px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: colors.navyBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '700', cursor: 'pointer' }}
            >
              Try again
            </button>
          )}
          {worthReporting(error) && (
            <>
              <CrashReportButton
                error={error}
                componentStack={componentStack}
                label={label}
                className="hit44"
                style={{ display: 'block', marginTop: '10px', padding: '13px 20px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}
              />
              <p style={{ fontSize: 'var(--t-meta)', lineHeight: 1.5, color: 'var(--text-tertiary)', margin: '10px 0 0' }}>
                {CRASH_REPORT_NOTE}
              </p>
            </>
          )}
          {/* No error text here either: see the screen fallback above. */}
          <FloppyBird />
        </div>
      </div>
      {BottomNav()}
    </div>
  );

  const verifyEmailSheetProps = {
    DialogBehavior,
    authUser,
    checkEmailConfirmedNow,
    isDark,
    resendVerification,
    verifyRefused,
    setVerifyPrompt,
    verifyChecking,
    verifyCooldown,
    verifyLinkSent,
    verifyNote,
    verifyPrompt,
  };

  const newDmModalProps = {
    DialogBehavior,
    SearchInputLocal,
    colors,
    dmModalResults,
    dmModalSearching,
    dmSearchError,
    dmSearchText,
    handleDmSearch,
    inviteFromSearch,
    inviteWaiting,
    setDmModalResults,
    setDmSearchText,
    setShowNewDmModal,
    showNewDmModal,
    startNewDmWithUser,
    suggestedUsers,
  };

  const attendanceModalProps = {
    DialogBehavior,
    colors,
    attendanceMembers,
    attendanceChecks,
    setAttendanceChecks,
    attendanceSubmitting,
    setAttendanceSubmitting,
    attendanceFlockId,
    setShowAttendanceModal,
    setFlocks,
    setReliabilityScore,
    readReliability,
    showToast,
  };

  const eventDetailOverlayProps = {
    DialogBehavior,
    colors,
    fmtMoney,
    httpUrl,
    openExternal,
    eventDetail,
    eventDetailError,
    eventDetailLoading,
    setCurrentScreen,
    setEventDetail,
    setEventDetailError,
    setEventDetailLoading,
    setSelectedVenueForCreate,
    setShowEventsView,
    userLocation,
  };

  // The first six are module-level definitions in this file rather than state.
  const searchResultsOverlayProps = {
    SearchInputLocal,
    DialogBehavior,
    EmptyMark,
    ListSkeleton,
    crowdColorFor,
    crowdInkFor,
    ownerReportShown,
    allVenues,
    budgetFilteredVenues,
    category,
    colors,
    crowdPredictions,
    handleVenueQueryChange,
    openVenueDetail,
    searchResultsInputRef,
    searchResultsSort,
    setSearchResultsSort,
    setShowSearchDropdown,
    setShowSearchResults,
    setVenueQuery,
    setVenueResults,
    tableParty,
    userLocation,
    venueLoadError,
    venueQuery,
    venueSearching,
  };

  const exploreScreenProps = {
    isExploreVisible,
    SearchInputLocal,
    DialogBehavior,
    EmptyMark,
    ListSkeleton,
    MapLibreMapView,
    REVIEW_HIDE_LOCATION_BANNER,
    fmtMoney,
    BottomNav,
    SafetyButton,
    activeVenue,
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
    connectSearchError,
    connectSearching,
    inviteFromSearch,
    inviteWaiting,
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
    getCategoryColor,
    getMaxPriceLevel,
    handleConnectSearch,
    handleSendFriendRequest,
    handleVenueQueryChange,
    isDark,
    loadVenuesAtLocation,
    locationEnabled,
    locationError,
    locationLoading,
    mapVenuesLoaded,
    openUserProfile,
    openVenueDetail,
    pickingVenueForCreate,
    pickingVenueForDm,
    pickingVenueForFlockId,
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
    tableParty,
    toggleLocation,
    userLocation,
    venueLoadError,
    venueQuery,
    venueResults,
    venueResultsFor,
    venueSearching,
    cancelPendingVenueSearch,
    runVenueSearchNow,
    commitVenueSearch,
    commitVenueResults,
    requestMapFit,
    mapFitRequest,
    pinsFor,
  };

  return (
    <div style={fullBleed
      // Real device: the wrapper IS the screen.
      ? { height: '100dvh', backgroundColor: 'var(--bg-primary)', boxSizing: 'border-box', fontFamily: "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" }
      : { minHeight: '100vh', backgroundColor: '#1a1a2e', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'calc(20px + var(--notice-h, 0px)) 20px 20px', boxSizing: 'border-box', fontFamily: "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" }}>
      <style>{`
        .btn-confirmed { position: relative !important; overflow: hidden !important; pointer-events: none !important; }
        .btn-confirmed::after {
          content: '';
          position: absolute; inset: 0;
          background: #15803d url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='2.29' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 12.5 9.5 18 20 7.5'/%3E%3C/svg%3E") center / 20px 20px no-repeat;
          border-radius: inherit;
          animation: confirmPop 1.1s ease-out forwards;
        }
        @keyframes confirmPop {
          0% { opacity: 0; transform: scale(0.5); }
          15% { opacity: 1; transform: scale(1.1); }
          25% { transform: scale(1); }
          75% { opacity: 1; }
          100% { opacity: 0; }
        }
      `}</style>
      <div style={!fullBleed && currentScreen === 'adminRevenue' ? styles.consoleContainer : styles.phoneContainer}>
        {/* On the device the spacer takes the colour of the header under it (topIsNavy
            above). */}
        {(fullBleed || currentScreen !== 'adminRevenue') && (
          <div style={fullBleed && topIsNavy ? { ...styles.notch, backgroundColor: colors.navyBg } : styles.notch}>
            <div style={styles.notchInner} />
          </div>
        )}
        <div style={styles.content}>
          {/*
             The suspense is inside the layer, not around it, so the layer itself is what
             stays mounted.

              THE WRAPPER, NOT THE LAZY, is what is mounted here. The
              boundary's "Try again" re-renders this element as it was handed
              in, so a re-armed binding could never reach it; ExploreScreenView
              beside the loader reads the binding when it renders, and its
              comment carries the mechanism. */}
          {exploreMounted && (
            <div style={{ position: 'absolute', inset: 0, zIndex: isExploreVisible ? 1 : -1, visibility: isExploreVisible ? 'visible' : 'hidden', pointerEvents: isExploreVisible ? 'auto' : 'none' }}>
              <ErrorBoundary label="screen:explore" resetKey={screenKey} fallback={exploreCrashFallback}>
                <React.Suspense fallback={null}>
                  <ExploreScreenView {...exploreScreenProps} />
                </React.Suspense>
              </ErrorBoundary>
            </div>
          )}
          {/* Landmark: the app had no main/nav/header at all, so "skip to
              content" and landmark navigation had nothing to land on. */}
          <main style={{ display: 'contents' }}>
            {/* One boundary, every screen the switch can answer with. */}
            <ErrorBoundary label={`screen:${screenLabel}`} resetKey={screenKey} fallback={screenCrashFallback}>
              <ScreenSlot render={renderScreen} />
            </ErrorBoundary>
          </main>

          {/* UGC moderation sheet (report / block) — global so it works from chat + DMs. */}
          {moderationTarget && (
            <React.Suspense fallback={null}>
              <ModerationSheet
                target={moderationTarget}
                onClose={() => setModerationTarget(null)}
                showToast={showToast}
                onBlocked={handleUserBlocked}
                onReported={(ev) => {
                  setFlocks(prev => applyTakedownToFlocks(prev, ev));
                  setDirectMessages(prev => applyTakedownToDms(prev, ev));
                  // The two the reducers above do not cover.
                  if (ev.contentType === 'venue_review') setVenueDetailReviews(prev => dropContentById(prev, ev.contentId));
                  if (ev.contentType === 'venue_reply') setVenueDetailReviews(prev => dropReplyById(prev, ev.contentId));
                  if (ev.contentType === 'venue_promotion') setVenueDetailPromos(prev => dropContentById(prev, ev.contentId));
                  // The server leaves a reported event out of this reader's
                  // later reads too (GET /public-events), so it stays gone.
                  if (ev.contentType === 'venue_event') setVenueDetailEvents(prev => dropContentById(prev, ev.contentId));
                }}
              />
            </React.Suspense>
          )}

          {/* Person card (report / block someone who has posted nothing) */}
          {userProfileTarget && (
            <div
              onClick={closeUserProfile}
              style={{ position: 'absolute', inset: 0, zIndex: 190, backgroundColor: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}
            >
              <div
                ref={personSheetDrag.sheetRef}
                onClick={(e) => e.stopPropagation()}
                style={{ width: '100%', maxWidth: '440px', backgroundColor: 'var(--bg-card-solid)', borderTopLeftRadius: '20px', borderTopRightRadius: '20px', overflow: 'hidden', boxShadow: '0 -8px 30px rgba(0,0,0,0.25)', animation: 'sheetRise 280ms cubic-bezier(0.2, 0.8, 0.2, 1)' }}
              >
                <DialogBehavior onClose={closeUserProfile} label={`About ${userProfileTarget.name}`} />
                {/* The grabber, in a full-width strip a pull down closes the
                    card from (personSheetDrag). */}
                <div aria-hidden="true" className="sheet-grab" {...personSheetDrag.handleProps} style={{ padding: '10px 0' }}>
                  <div style={{ width: '38px', height: '4px', borderRadius: '2px', backgroundColor: 'var(--border-default)', margin: '0 auto' }} />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', padding: '14px 16px 16px' }}>
                  {userProfileTarget.image ? (
                    <img src={userProfileTarget.image} alt="" style={{ width: '68px', height: '68px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} />
                  ) : (
                    <div style={{ width: '68px', height: '68px', borderRadius: 'var(--r-pill)', background: colors.navyMidBg, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontWeight: '600', fontSize: 'var(--t-title)' }}>
                      {userProfileTarget.name[0]?.toUpperCase() || '?'}
                    </div>
                  )}
                  <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: 0, textAlign: 'center', wordBreak: 'break-word' }}>{userProfileTarget.name}</h3>
                  {String(userProfileCard.forId) === String(userProfileTarget.id) && userProfileCard.status === 'loading' && (
                    <div className="skeleton" aria-hidden style={{ width: '180px', height: '12px', borderRadius: '4px', marginTop: '2px' }} />
                  )}
                  {String(userProfileCard.forId) === String(userProfileTarget.id) && userProfileCard.bio && (
                    <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '2px 0 0', textAlign: 'center', lineHeight: 1.5, maxWidth: '320px', wordBreak: 'break-word', whiteSpace: 'pre-wrap', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical' }}>{userProfileCard.bio}</p>
                  )}
                </div>

                {profileBlockStep ? (
                  <div style={{ padding: '0 16px 20px' }}>
                    <h4 style={{ fontSize: 'var(--t-body)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 6px' }}>Block {userProfileTarget.name}?</h4>
                    <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>
                      They won't be able to message you or see your activity, and you won't see theirs. Blocking is mutual, and it ends the friendship if you have one. You can undo the block in Settings, under Blocked accounts.
                    </p>
                    <div style={{ display: 'flex', gap: '10px' }}>
                      <button className="hit44" onClick={() => setProfileBlockStep(false)} disabled={profileBlocking} style={{ flex: 1, padding: '13px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: profileBlocking ? 'not-allowed' : 'pointer' }}>Cancel</button>
                      <button className="hit44" onClick={confirmProfileBlock} disabled={profileBlocking} style={{ flex: 2, padding: '13px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#EF4444', color: 'white', fontSize: 'var(--t-label)', fontWeight: '700', cursor: profileBlocking ? 'not-allowed' : 'pointer', opacity: profileBlocking ? 0.6 : 1 }}>
                        {profileBlocking ? 'Blocking...' : `Block ${userProfileTarget.name}`}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <button
                      className="hit44 glass-btn"
                      onClick={() => {
                        const person = userProfileTarget;
                        setUserProfileTarget(null);
                        setProfileBlockStep(false);
                        setModerationTarget({ userId: person.id, userName: person.name, contentType: 'profile' });
                      }}
                      style={{ width: '100%', padding: '15px 16px', textAlign: 'left', border: 'none', borderTop: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '10px' }}
                    >
                      <span aria-hidden style={{ display: 'inline-flex' }}>{Icons.flag('currentColor', 16)}</span> Report {userProfileTarget.name}
                    </button>
                    <button
                      className="hit44 glass-btn glass-danger"
                      onClick={() => setProfileBlockStep(true)}
                      style={{ width: '100%', padding: '15px 16px', textAlign: 'left', border: 'none', borderTop: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)', fontWeight: '600', color: '#EF4444', display: 'flex', alignItems: 'center', gap: '10px' }}
                    >
                      <span aria-hidden style={{ display: 'inline-flex', flexShrink: 0 }}>{Icons.ban('currentColor', 16)}</span>
                      Block {userProfileTarget.name}
                    </button>
                    <button
                      className="hit44"
                      onClick={closeUserProfile}
                      style={{ width: '100%', padding: '15px 16px', border: 'none', borderTop: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-secondary)', textAlign: 'center' }}
                    >
                      Close
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Flock Pro paywall — global sheet, opened by the Birdie meter or Settings.
          */}
          {paywallTrigger && (process.env.REACT_APP_PURCHASES !== 'off') && (
            <React.Suspense fallback={null}>
              <PaywallSheet
                open
                trigger={paywallTrigger}
                birdieResetsAt={aiResetsAt}
                place={paywallPlace}
                onClose={() => { setPaywallTrigger(null); setPaywallPlace(null); }}
                showToast={showToast}
                onUpgraded={confirmUpgrade}
                onAlreadyPro={refreshEntitlements}
                accountIsPro={isPro}
              />
            </React.Suspense>
          )}

          {/* THE FULL-SCREEN RESULTS LIST IS components/SearchResultsOverlay.js
              AS OF 2026-09-13. Its 232 lines are the panel behind "See All
              Results" under the search dropdown and the "All N results" pill on
              the map: the search field, the Map button, the three sort chips and
              a card per venue. Those two taps are the only ways in, so inline it
              was boot weight in every session that never asked for the whole
              list, and it is fetched on the first ask now and warmed at idle
              before that. The twenty-three values it closed over travel as
              searchResultsOverlayProps above; the state, the setters and the
              chosen sort stay in this component, so a list closed and reopened is
              the same list.
          */}
          {showSearchResults && (
            <React.Suspense fallback={<SearchResultsSkeleton />}>
              <SearchResultsOverlay {...searchResultsOverlayProps} />
            </React.Suspense>
          )}
        </div>
      </div>
      {/* THE EVENT DETAIL OVERLAY IS components/EventDetailOverlay.js AS OF
          2026-09-13. Its 132 lines are the full-bleed screen behind the Details
          button on an event card: the hero, the date and price cards, the venue
          block, the seat map, the retry line and the bar with Start Flock and
          Tickets. eventDetail starts null and only that button sets it, so
          inline those lines were boot weight for a screen most sessions never
          open. They are part of the "overlays" chunk now. The gate stays here
          because the gate is what makes it lazy: a component mounted
          unconditionally is a chunk fetched on first paint, which is the whole
          saving. The fourteen values it used to close over travel as
          eventDetailOverlayProps above.
      */}
      {eventDetail && (
        <React.Suspense fallback={null}>
          <EventDetailOverlay {...eventDetailOverlayProps} />
        </React.Suspense>
      )}

      {/* aria-live is set per toast type because an error holds until the user dismisses
          it and should interrupt, while a success is incidental and should wait for a
          pause. */}
      <ToastRegion colors={colors} apiRef={toastApiRef} earlyRef={toastEarlyRef} />
      {/* A friend's /add/ link: who the code is for, before anything is sent
          (openFriendLink). */}
      <FriendCodeSheet
        DialogBehavior={DialogBehavior}
        sheet={friendLinkSheet}
        isDark={isDark}
        onSend={sendFriendLink}
        onDone={closeFriendLink}
        onNotNow={closeFriendLink}
        onRetry={retryFriendLink}
      />
      <VerifyEmailSheet {...verifyEmailSheetProps} />

      {/* The friend-code scanner, a full screen of its own beside the chat camera below,
          never inside the QR tab. */}
      {qrScannerOpen && (
        <React.Suspense fallback={<QrScannerLoading onClose={closeQrScanner} />}>
          <QrScanner
            DialogBehavior={DialogBehavior}
            myFriendCode={myFriendCode}
            native={isNativeShell()}
            onAdd={addFromScanner}
            onClose={closeQrScanner}
            onOpenSettings={handleOpenAppSettings}
            onTypeCode={typeCodeInstead}
          />
        </React.Suspense>
      )}

      {/* Camera Viewfinder */}
      {showCameraViewfinder && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: '#000', zIndex: 9999, display: 'flex', flexDirection: 'column', paddingBottom: 'var(--cb-height, 0px)', boxSizing: 'border-box' }}>
          <DialogBehavior onClose={closeCameraViewfinder} label="Camera" />
          <div style={{ padding: 'calc(12px + var(--safe-top)) 16px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'absolute', top: 0, left: 0, right: 0, zIndex: 3 }}>
            <button aria-label="Close the camera" className="hit44" onClick={closeCameraViewfinder} style={{ width: '44px', height: '44px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(0,0,0,0.5)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x('white', 20)}</button>
            {/* Torch is drawn only when the track reports it. On iOS Safari and
                every desktop browser it never appears, which is correct. */}
            {cameraCaps.torch && !cameraReview ? (
              <button aria-label={cameraTorch ? 'Turn the flash off' : 'Turn the flash on'} aria-pressed={cameraTorch} className="hit44" onClick={toggleCameraTorch} style={{ width: '44px', height: '44px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: cameraTorch ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.5)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {Icons.zap(cameraTorch ? '#0f172a' : 'white', 20)}
              </button>
            ) : <div style={{ width: '44px' }} />}
          </div>

          {/* objectFit cover on a flex child with minHeight 0 is what keeps it from
              letterboxing or stretching on a portrait sensor. */}
          <div
            onPointerDown={cameraReview ? undefined : focusCameraAt}
            style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden', cursor: cameraCaps.focus && !cameraReview ? 'crosshair' : 'default' }}
          >
            <video
              ref={cameraVideoRef}
              autoPlay
              playsInline
              muted
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', transform: cameraFacing === 'user' ? 'scaleX(-1)' : 'none' }}
            />
            {/* The shot under review, laid over the (now stopped) preview at
                the same crop, so accepting it holds no surprises. */}
            {cameraReview && (
              <img
                src={cameraReview.dataUrl}
                alt="What you just captured, ready to send or retake"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            )}
            {cameraFocusPoint && (
              <div aria-hidden="true" style={{ position: 'absolute', left: cameraFocusPoint.x - 34, top: cameraFocusPoint.y - 34, width: '68px', height: '68px', borderRadius: 'var(--r-pill)', border: '2px solid rgba(255,255,255,0.9)', boxShadow: '0 0 0 1px rgba(0,0,0,0.35)', pointerEvents: 'none' }} />
            )}
            {/* Shutter blink. Short, and it only ever runs on a tap. */}
            {cameraShutter && <div aria-hidden="true" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(255,255,255,0.85)', pointerEvents: 'none' }} />}
          </div>

          {/* Zoom, again only where the track supports it. */}
          {cameraCaps.zoom && !cameraReview && (
            <div style={{ padding: '10px 24px 0', display: 'flex', alignItems: 'center', gap: '10px', backgroundColor: 'rgba(0,0,0,0.6)' }}>
              <span style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.7)', fontWeight: '500' }}>Zoom</span>
              <input
                aria-label="Zoom"
                type="range"
                min={cameraCaps.zoom.min}
                max={cameraCaps.zoom.max}
                step={cameraCaps.zoom.step}
                value={cameraZoom}
                onChange={(e) => applyCameraZoom(parseFloat(e.target.value))}
                style={{ flex: 1, accentColor: '#ffffff' }}
              />
            </div>
          )}

          {cameraReview ? (
            <div style={{ padding: '18px 24px calc(28px + var(--safe-bottom))', display: 'flex', gap: '12px', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.6)' }}>
              <button
                onClick={retakePhoto}
                disabled={cameraBusy}
                style={{ flex: 1, height: '52px', borderRadius: 'var(--r-pill)', border: '1px solid rgba(255,255,255,0.35)', backgroundColor: 'rgba(255,255,255,0.12)', color: 'white', fontSize: 'var(--t-body)', fontWeight: '600', cursor: cameraBusy ? 'default' : 'pointer' }}
              >
                Retake
              </button>
              <button
                onClick={acceptCameraPhoto}
                disabled={cameraBusy}
                style={{ flex: 1, height: '52px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: cameraBusy ? 'rgba(255,255,255,0.5)' : '#ffffff', color: '#0f172a', fontSize: 'var(--t-body)', fontWeight: '700', cursor: cameraBusy ? 'default' : 'pointer' }}
              >
                {cameraBusy ? 'Preparing…' : 'Use Photo'}
              </button>
            </div>
          ) : (
          <div style={{ padding: '18px 24px calc(28px + var(--safe-bottom))', display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.6)' }}>
            {/* Straight to the camera roll from inside the camera, so the two
                photo routes are one decision instead of two screens. */}
            <button aria-label="Choose a photo from your library" className="hit44" onClick={() => {
              const target = showCameraViewfinder;
              closeCameraViewfinder();
              setTimeout(() => (target === 'dm' ? dmGalleryInputRef : chatGalleryInputRef).current?.click(), 120);
            }} style={{ width: '44px', height: '44px', borderRadius: 'var(--r-md)', border: '1px solid rgba(255,255,255,0.35)', backgroundColor: 'rgba(255,255,255,0.12)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {Icons.image('white', 20)}
            </button>

            {/* Press feedback happens on the shutter itself: it shrinks under the finger
                and springs back. */}
            <button
              aria-label="Take a photo"
              onClick={capturePhoto}
              onPointerDown={(e) => { e.currentTarget.style.transform = 'scale(0.9)'; }}
              onPointerUp={(e) => { e.currentTarget.style.transform = 'scale(1)'; }}
              onPointerLeave={(e) => { e.currentTarget.style.transform = 'scale(1)'; }}
              style={{ width: '72px', height: '72px', borderRadius: 'var(--r-pill)', border: '4px solid white', backgroundColor: 'rgba(255,255,255,0.3)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, transition: 'transform 0.12s ease' }}
            >
              <div style={{ width: '56px', height: '56px', borderRadius: 'var(--r-pill)', backgroundColor: '#ffffff' }} />
            </button>

            <button aria-label="Switch between the front and back camera" className="hit44" onClick={flipCamera} style={{ width: '44px', height: '44px', borderRadius: 'var(--r-pill)', border: '1px solid rgba(255,255,255,0.35)', backgroundColor: 'rgba(255,255,255,0.12)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {Icons.repeat('white', 20)}
            </button>
          </div>
          )}
        </div>
      )}

      {/* The two money sheets moved to components/PaymentSheets.js, to get 171 lines of
          JSX off the boot chunk. */}
      {((showPaymentPicker && paymentOptions) || paymentFallback) && (
        <React.Suspense fallback={<div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 9999 }} />}>
          <PaymentSheets
            showPaymentPicker={showPaymentPicker}
            setShowPaymentPicker={setShowPaymentPicker}
            paymentOptions={paymentOptions}
            paymentFallback={paymentFallback}
            setPaymentFallback={setPaymentFallback}
            startPaymentHandoff={startPaymentHandoff}
            showToast={showToast}
            colors={colors}
            styles={styles}
            DialogBehavior={DialogBehavior}
            paymentRoutes={paymentRoutes}
            paymentWebHost={paymentWebHost}
            openExternal={openExternal}
          />
        </React.Suspense>
      )}

      {/*
         Nothing can reach it before a tap on a venue, a map pin, a venue card in a chat
         or a venue deep link, so the chunk is fetched then and warmed at idle before
         that.

          THE FALLBACK IS THE SHEET'S OWN SCRIM, NOT NULL, and that is not
          decoration. openVenueDetail puts { loading: true } in state before it
          fetches anything, so today the scrim and the "Loading details..." card
          commit in the tap's own render. With nothing painted while the chunk
          arrives, the map would keep panning under an app that believes a sheet
          is open: a second tap would re-enter openVenueDetail, the tab bar would
          stay live, and Escape would do nothing. The scrim holds the tap the way
          it is held now. */}
      {venueDetailModal && (
        <React.Suspense fallback={<div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.85)', zIndex: 9998 }} />}>
          <VenueDetailSheet
            DialogBehavior={DialogBehavior}
            SearchInputLocal={SearchInputLocal}
            httpUrl={httpUrl}
            colors={colors}
            venueDetailModal={venueDetailModal}
            setVenueDetailModal={closeVenueDetailSheet}
            venueDetailPhotoIdx={venueDetailPhotoIdx}
            setVenueDetailPhotoIdx={setVenueDetailPhotoIdx}
            venueDetailPlaceId={venueDetailPlaceId}
            venueDetailPromos={venueDetailPromos}
            venueDetailEvents={venueDetailEvents}
            venueDetailReviews={venueDetailReviews}
            setVenueDetailReviews={setVenueDetailReviews}
            venueDetailReviewTotal={venueDetailReviewTotal}
            setVenueDetailReviewTotal={setVenueDetailReviewTotal}
            venueDetailReviewsError={venueDetailReviewsError}
            loadVenueDetailReviews={loadVenueDetailReviews}
            venueDetailReturnTo={venueDetailReturnTo}
            setVenueDetailReturnTo={setVenueDetailReturnTo}
            setVenueDetailHistory={setVenueDetailHistory}
            showReviewForm={showReviewForm}
            setShowReviewForm={setShowReviewForm}
            reviewRating={reviewRating}
            setReviewRating={setReviewRating}
            reviewText={reviewText}
            setReviewText={setReviewText}
            reviewSubmitting={reviewSubmitting}
            setReviewSubmitting={setReviewSubmitting}
            pickingVenueForDm={pickingVenueForDm}
            setPickingVenueForDm={setPickingVenueForDm}
            pickingVenueForFlockId={pickingVenueForFlockId}
            setPickingVenueForFlockId={setPickingVenueForFlockId}
            setPickingVenueForCreate={setPickingVenueForCreate}
            setSelectedVenueForCreate={setSelectedVenueForCreate}
            selectedDmId={selectedDmId}
            setSelectedDmId={setSelectedDmId}
            setSelectedFlockId={setSelectedFlockId}
            setCurrentTab={setCurrentTab}
            setCurrentScreen={setCurrentScreen}
            flocks={flocks}
            flocksRef={flocksRef}
            meRef={meRef}
            venueDetailCrowd={venueDetailCrowd}
            partySize={partySize}
            setPartySize={setPartySize}
            setPaywallTrigger={openPaywall}
            venueOwnerView={userMode === 'venue' || currentScreen === 'venueDashboard'}
            HOUR_ORDERING_MIN_GAP={HOUR_ORDERING_MIN_GAP}
            crowdColorFor={crowdColorFor}
            crowdInkFor={crowdInkFor}
            confirmClick={confirmClick}
            showToast={showToast}
            setModerationTarget={setModerationTarget}
            pinDmVenueNow={pinDmVenueNow}
            updateFlockVenue={updateFlockVenue}
            updateFlockVotes={updateFlockVotes}
            shareVenueToChat={shareVenueToChat}
          />
        </React.Suspense>
      )}

      {/* Rendered above the SOS sheet and outside every screen, because it has to arrive
          wherever the person happens to be standing in the app. */}
      {safetyAlert && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 10100, backgroundColor: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
          {/* DialogBehavior moves focus in, traps Tab, handles Escape, and restores
              focus, like every other overlay in the stack. */}
          <DialogBehavior onClose={() => setSafetyAlert(null)} label={`${safetyAlert.name} needs help`} />
          <div role="alertdialog" aria-modal="true" aria-label={`${safetyAlert.name} needs help`} style={{ width: '100%', maxWidth: '340px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '22px', boxShadow: '0 8px 24px rgba(0,0,0,0.2)', border: '2px solid #b91c1c' }}>
            <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: '0 0 8px' }}>{safetyAlert.name} needs help</h2>
            <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>
              They pressed SOS on a plan you are both on.
              {safetyAlert.contactsAlerted === 0
                ? ' We could not reach any of their trusted contacts, so you may be the only person who knows.'
                : safetyAlert.contactsAlerted > 0
                  ? ' Their trusted contacts have already been emailed.'
                  : ''}
              {safetyAlert.lat === null ? ' They did not share their location.' : ''}
              {/* The same words the alert email uses for a fix the phone put
                  wider than a kilometre: an area to search, not a spot. */}
              {safetyAlert.lat !== null && safetyAlert.accuracy > SOS_COARSE_FIX_METRES
                ? ` Their location is approximate. The phone put it within ${sosAccuracyPhrase(safetyAlert.accuracy)}, so treat it as the area to search rather than the spot.`
                : ''}
              {/* An alarm sent again without the radius, which the server does
                  not keep: said as an area too, without a number it lacks. */}
              {safetyAlert.lat !== null && safetyAlert.approximate === true && !(safetyAlert.accuracy > 0)
                ? ' Their location is approximate, so treat it as the area to search rather than the spot.'
                : ''}
              {(() => { const t = new Date(safetyAlert.at).getTime(); return Number.isFinite(t) ? ` As of ${localeTime(new Date(t), [], { hour: 'numeric', minute: '2-digit' })}.` : ''; })()}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <a className="hit44" href="tel:911" style={{ minHeight: '48px', borderRadius: 'var(--r-sm)', backgroundColor: '#b91c1c', color: '#ffffff', fontWeight: '700', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', textDecoration: 'none' }}>
                {Icons.phone('currentColor', 18)} Call 911
              </a>
              {/* Apple Maps or Google Maps (components/ui/MapsChooser.js),
                  pinned at the alarm's position. The pin carries no name: the
                  Google link never did, and the sender's name next to where
                  they are in an emergency is not Apple's to receive either. */}
              {safetyAlert.lat !== null && (
                <button type="button" className="hit44" onClick={() => openMapsChooser({
                  place: { lat: safetyAlert.lat, lng: safetyAlert.lng },
                  googleUrl: `https://maps.google.com/?q=${safetyAlert.lat},${safetyAlert.lng}`,
                })} style={{ minHeight: '44px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'none', color: 'var(--text-primary)', fontSize: 'inherit', fontWeight: '600', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', cursor: 'pointer' }}>
                  {Icons.mapPin('currentColor', 16)} {safetyAlert.accuracy > SOS_COARSE_FIX_METRES || safetyAlert.approximate === true ? 'See the area they are in' : 'See where they are'}
                </button>
              )}
              <button className="hit44" onClick={() => setSafetyAlert(null)} style={{ minHeight: '44px', borderRadius: 'var(--r-sm)', border: 'none', background: 'none', color: 'var(--text-tertiary)', fontWeight: '600', cursor: 'pointer' }}>Dismiss</button>
            </div>
          </div>
        </div>
      )}
      {SOSModal()}
      <MapsChooserHost DialogBehavior={DialogBehavior} />
      {showAttendanceModal && (
        <React.Suspense fallback={null}>
          <AttendanceModal {...attendanceModalProps} />
        </React.Suspense>
      )}
      {ProfilePicModal()}
      {CropModal()}
      {aiAssistantModal}
      {adminPromptModal}
      <NewDmModal {...newDmModalProps} />
      {/*
         Each is headed by the rule it explains, in the stylesheet's order.

          @keyframes spin: 'spin' was referenced by every ring spinner in this
          file (map loading, venue list loading, the create button, the logo
          uploader) and DEFINED nowhere — grep the repo before deleting this
          "duplicate" of iconSpin. Without it those rings sat frozen, which is
          exactly the broken look a spinner exists to prevent. index.css's
          global prefers-reduced-motion rule already collapses it to one
          instant iteration. (iconSpin, the copy it looked like, was never
          used and is gone.)

          .skeleton (no rule here, on purpose): The class, its sweep and its
          reduced-motion rule live in index.css alone, with the reasons for
          the white sweep and for sweeping by transform. This block used to
          carry a copy of them. The boot screen, the website and every
          skeleton drawn before the signed-in app mounts paint from index.css,
          before this block exists, so that is the copy kept. The shimmer
          keyframes went with it: nothing named them, and the
          background-position sweep they were written for is the one the
          transform replaced.
      */}
      <style>{`
        @keyframes bounce {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-4px); }
        }
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes glow {
          0%, 100% { box-shadow: 0 0 5px rgba(13,40,71,0.10); }
          50% { box-shadow: 0 0 20px rgba(13,40,71,0.5); }
        }
        @keyframes ripple {
          0% { transform: scale(0); opacity: 0.5; }
          100% { transform: scale(4); opacity: 0; }
        }
        @keyframes reactionPop {
          0% { transform: scale(0); }
          50% { transform: scale(1.4); }
          75% { transform: scale(0.9); }
          100% { transform: scale(1); }
        }
        @keyframes modalBlurIn {
          from { background-color: rgba(0,0,0,0); }
          to { background-color: rgba(0,0,0,0.5); }
        }
        @keyframes modalSlideIn {
          from { transform: translateY(50px) scale(0.95); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes screenSlideIn {
          from { opacity: 0.92; transform: translateX(16px); }
          to { opacity: 1; transform: translateX(0); }
        }
        .screen-enter {
          animation: screenSlideIn 0.18s cubic-bezier(0.2, 0, 0, 1);
        }
        .modal-backdrop {
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          animation: modalBlurIn 0.3s ease-out forwards;
        }
        .modal-content {
          animation: modalSlideIn 0.25s ease-out;
        }
        *, *::before, *::after {
          box-sizing: border-box;
          -webkit-tap-highlight-color: transparent;
          font-family: 'Hanken Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        }
        body {
          margin: 0;
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
        }
        input:focus, textarea:focus {
          border-color: var(--focus-ring) !important;
          box-shadow: 0 0 0 3px rgba(13,40,71,0.1) !important;
        }
        /* A button's press and its release are index.css's PRESS block. The
           hover fade is for a pointer that can hover: on a phone a tap left
           :hover stuck on the button, dimmed, until the next tap elsewhere,
           and it outweighed the press itself. */
        @media (hover: hover) and (pointer: fine) {
          button:hover:not(:active) {
            opacity: 0.85;
          }
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        input:focus, textarea:focus, select:focus {
          border-color: var(--focus-ring) !important;
          box-shadow: 0 0 0 4px rgba(13,40,71,0.1), 0 2px 8px rgba(13,40,71,0.1) !important;
          transition: all 0.2s ease;
        }
        @keyframes barRise {
          from { transform: scaleY(0); }
          to { transform: scaleY(1); }
        }
        ::-webkit-scrollbar {
          width: 5px;
          height: 5px;
        }
        ::-webkit-scrollbar-track {
          background: transparent;
        }
        ::-webkit-scrollbar-thumb {
          background: rgba(13,40,71,0.15);
          border-radius: 4px;
          transition: background 0.2s ease;
        }
        ::-webkit-scrollbar-thumb:hover {
          background: rgba(13,40,71,0.10);
        }
        [style*="overflow"] {
          -webkit-overflow-scrolling: touch;
        }
      `}</style>
    </div>
  );
};

// Why a live session ended, in words.
const SESSION_END_COPY = {
  session_expired: 'Your session expired. Sign in again to pick up where you left off.',
  session_revoked: 'Your sign-in details changed, so Flock signed you out everywhere. Sign in again.',
  signed_out_everywhere: 'Signed out on every device, this one included. Sign in again to pick up where you left off.',
  // This is what it says instead when only this phone is out.
  signed_out_here_only: 'Signed out on this phone only. Flock could not be reached to sign out your other devices. Sign in and try Sign out everywhere again when you are back online.',
  account_deleted: 'This account was deleted. Sign in with another one, or make a new account.',
  account_suspended: 'This account is suspended. Email social@flockcorp.com if that looks wrong.',
};

function sessionEndCopy(reason) {
  return SESSION_END_COPY[reason] || SESSION_END_COPY.session_expired;
}

// FlockApp reads it from the address bar on the web and from the push router's queue in
// the iOS shell, so one sentence serves both.
const SIGNED_OUT_LINK_NOTES = {
  checkin: 'Sign in and this check-in is saved to your account.',
  invite: 'Sign in and you will be taken straight into the plan you were invited to.',
  // A friend's /add/ link, from the universal link's queue or from the code
  // the website's page kept. Shown in the invite note's place.
  addFriend: 'Sign in and you can add the friend who sent this.',
};

// The page then sends the browser to /?email_verified=<outcome>, one of 1, expired,
// invalid or error.
const EMAIL_VERIFIED_COPY = {
  1: 'Your email is confirmed.',
  expired: 'That confirmation link has expired. Sign in and Flock will send you a new one.',
  invalid: 'That confirmation link did not work. Sign in and Flock will send you a new one.',
  error: 'We could not confirm your email just now. Open the link again in a minute.',
};

// Safari holds no session, so the line above sat on a sign-in screen and read
// as "now sign in here": an account made in the app on 2026-12-11 did exactly
// that, signed in to the website a minute after confirming, was asked for a
// date of birth the app never asks for, and spent its first five minutes on
// the website while the app, already signed in, waited. The way on is back to
// the app, and the website is still there for somebody who signed up on it.
const EMAIL_VERIFIED_SIGNED_OUT_COPY = 'Your email is confirmed. Go back to the Flock app, or sign in here.';

// Read once, at module evaluation, and taken off the address bar as it is read.
function readEmailVerifiedOutcome() {
  if (typeof window === 'undefined' || !window.location) return null;
  try {
    const params = new URLSearchParams(window.location.search || '');
    const outcome = params.get('email_verified');
    if (!outcome) return null;
    params.delete('email_verified');
    const query = params.toString();
    if (window.history && typeof window.history.replaceState === 'function') {
      window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash || ''}`);
    }
    // Fall through to the generic failure rather than to silence.
    return Object.prototype.hasOwnProperty.call(EMAIL_VERIFIED_COPY, outcome) ? outcome : 'error';
  } catch {
    return null;
  }
}

const EMAIL_VERIFIED_OUTCOME = readEmailVerifiedOutcome();

// Never read in a build without a web checkout to come back from: off, and the
// App Store build (iap), which sells Pro through Apple only
// (lib/purchasesBuild.js).
let PRO_RETURN = (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') ? readProReturn() : null;

// Back from Stripe after a venue bought Roost: ?venue_billing=success|manage|cancelled.
// Same read-once rule, and the same builds; lib/venueBillingReturn.js has the rest.
let VENUE_BILLING_RETURN = (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') ? readVenueBillingReturn() : null;

// A boot-time auth rejection, translated.
function bootSessionCopy(err) {
  if (err?.status === 403 && !err?.data?.emailVerificationRequired) {
    return sessionEndCopy('account_suspended');
  }
  return sessionEndCopy('session_expired');
}

const FlockApp = () => {
  const [authUser, setAuthUser] = useState(null);
  // /signup deep-links straight to account creation (the marketing site's "Create
  // account" CTA); every other path, native shell included, opens on sign-in.
  const [authScreen, setAuthScreen] = useState(() => {
    if (typeof window === 'undefined') return 'login';
    if (window.location.pathname === '/signup') return 'signup';
    // The website's venue card links here; with no session that is the venue
    // sign-in, not the consumer one with a small link at the bottom.
    if (new URLSearchParams(window.location.search || '').get('venue') === 'true') return 'venue-login';
    return 'login';
  });
  const [authChecking, setAuthChecking] = useState(true);
  // A cold start that has a stored session but cannot reach the server.
  const [bootUnreachable, setBootUnreachable] = useState(false);
  // True from the first render for a load that came to run a venue: the
  // email link of a venue sign-up (services/venueIntent.js), or the site's
  // venue link opened by somebody already signed in. That link was honoured
  // only for an account that was an owner already, so a new one had no door.
  const [venueLoginFlag, setVenueLoginFlag] = useState(() => (
    hasVenueIntent()
    || (typeof window !== 'undefined' && new URLSearchParams(window.location.search || '').get('venue') === 'true')
  ));
  // The line shown on the sign-in screen when the session ended without the
  // user pressing Log out. Empty for a normal logout.
  const [sessionNote, setSessionNote] = useState('');
  // A tag tap from a phone with no session lands here.
  const [checkinNote, setCheckinNote] = useState(() => (
    (typeof window !== 'undefined' && /^\/checkin\//.test(window.location?.pathname || ''))
      ? SIGNED_OUT_LINK_NOTES.checkin
      : ''
  ));
  const [inviteNote, setInviteNote] = useState(() => (
    (typeof window !== 'undefined' && /^\/i\//.test(window.location?.pathname || ''))
      ? SIGNED_OUT_LINK_NOTES.invite
      : (pendingFriendCode() ? SIGNED_OUT_LINK_NOTES.addFriend : '')
  ));
  // THE iOS SHELL NEVER HAS THOSE PATHS. Both notes above read the address
  // bar, which is right on the web and never true in the app: the WebView
  // stays on capacitor://localhost/, and a universal link arrives through
  // appUrlOpen or the launch URL instead (services/pushNavigation.js), where it
  // waits in the queue until somebody signs in. So the notes also follow that
  // queue, which is watched here and never taken from: FlockAppInner still acts
  // on the link after sign-in. The notes say exactly what is waiting: once the
  // queue is handed over, dropped, or replaced by a later tap (it keeps only
  // the newest), the promise a note made is kept or gone, and the note goes.
  useEffect(() => watchPendingNavigation((waiting) => {
    const screen = waiting ? waiting.screen : null;
    setCheckinNote(screen === 'checkin' ? SIGNED_OUT_LINK_NOTES.checkin : '');
    setInviteNote(screen === 'invite' ? SIGNED_OUT_LINK_NOTES.invite : '');
    if (screen === 'addFriend' && waiting.code) rememberFriendCode(waiting.code);
    if (screen !== 'invite' && (screen === 'addFriend' || pendingFriendCode())) setInviteNote(SIGNED_OUT_LINK_NOTES.addFriend);
  }), []);
  // What the confirmation link in the signup email came back with, if this boot
  // is the one that followed it. See EMAIL_VERIFIED_COPY.
  const [linkNote, setLinkNote] = useState(() => EMAIL_VERIFIED_COPY[EMAIL_VERIFIED_OUTCOME] || '');
  // A DEAD LINK SENDS A LIVE ONE (2026-12-08). Links last 24 hours, and the
  // note above told a person holding an old one to "ask Flock for a new one"
  // without saying how; the only way was a small "Send the link" button in a
  // banner. An account made on 11-22 came back on 11-28 still unconfirmed,
  // and no second link was ever asked for. So once the session is known and
  // the account is still unconfirmed, an expired or broken link asks for the
  // new one itself, once per page load, and the note says where it went. The
  // server's resend budget (one a minute, five an hour) still applies; a
  // refusal leaves the original note in place.
  const deadLinkResentRef = useRef(false);
  useEffect(() => {
    if (deadLinkResentRef.current) return;
    if (EMAIL_VERIFIED_OUTCOME !== 'expired' && EMAIL_VERIFIED_OUTCOME !== 'invalid') return;
    if (!authUser || authUser.email_verified !== false) return;
    deadLinkResentRef.current = true;
    resendVerificationEmail()
      .then((data) => {
        // A link that "did not work" because it had already been used: the
        // address is confirmed, and no new link is coming.
        if (data?.email_verified === true) {
          setAuthUser((prev) => (prev ? { ...prev, email_verified: true } : prev));
          setLinkNote(EMAIL_VERIFIED_COPY[1]);
          return;
        }
        if (data?.mailRefused || data?.verificationSent === false) return;
        const where = authUser.email ? ` to ${authUser.email}` : '';
        setLinkNote(`That link had ${EMAIL_VERIFIED_OUTCOME === 'expired' ? 'expired' : 'stopped working'}, so a new one is on its way${where}. It lasts 24 hours.`);
      })
      .catch(() => { /* the original note stays, and the banner's Send the link still works */ });
  }, [authUser]);
  // Latched for the life of one session so the teardown runs exactly once.
  const sessionEndedRef = useRef(false);
  // A stray revoke arriving after a deliberate sign-out must not put a message on a
  // screen the user walked to on purpose.
  const sessionEndedByRevokeRef = useRef(false);
  // Whether a session actually ran in this page load, as against a stored one
  // the boot found already dead. See the notification clear in endSession.
  const sessionLiveRef = useRef(false);

  // One teardown, three callers: the Log out button, the socket's session_revoked event,
  // and api.js's flock-session-expired window event.
  const endSession = useCallback((note, opts) => {
    const specific = !!(opts && opts.specific);
    if (sessionEndedRef.current) {
      if (specific && note && sessionEndedByRevokeRef.current) setSessionNote(note);
      return;
    }
    sessionEndedRef.current = true;
    sessionEndedByRevokeRef.current = !!note;
    // Whether a session ran in this page load, read before it is cleared
    // below. The notifications and the auth screen both turn on it.
    const ranHere = sessionLiveRef.current;
    unregisterPushToken().catch(() => {});
    // A session that ran takes its notifications with it: the ones still in
    // the tray and any tap still waiting to be routed. Left behind, the last
    // account's alarm, messages and invites stayed one tap from opening in
    // whoever signed in next. Not at a boot that finds a stored session already
    // dead: nothing ran, and a tap waiting there is most often the same person
    // coming back to sign in again. The safety branch in FlockAppInner refuses
    // an alarm meant for another account either way (safetyIntentIsFor).
    if (sessionLiveRef.current) forgetDeliveredNotifications();
    sessionLiveRef.current = false;
    disconnectSocket();
    // Nothing here may clear auth state itself: a second half-clearing path is how the
    // leak survived.
    logout().catch(() => {});
    // A boot that found the session already dead keeps both.
    setInviteNote((note) => (note === SIGNED_OUT_LINK_NOTES.addFriend && !pendingFriendCode() ? '' : note));
    setAuthUser(null);
    // The expiry note still shows over it.
    if (ranHere) setAuthScreen('login');
    setVenueLoginFlag(false);
    setSessionNote(note || '');
  }, []);

  // Every way a session starts, so the latch above is armed again and a stale
  // note never survives into the new session.
  const beginSession = useCallback((user) => {
    sessionEndedRef.current = false;
    sessionEndedByRevokeRef.current = false;
    sessionLiveRef.current = true;
    setSessionNote('');
    setAuthUser(user);
    // Pull the ACCOUNT's settings on every session start.
    pullSettings().catch(() => {});
    // Sent here from /pro to sign in: go back there (lib/returnAfterSignIn.js holds the
    // one allowed path, so nothing else can steer this).
    const back = (process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap') ? takeReturnAfterSignIn() : null;
    if (back) window.location.assign(back);
  }, []);

  // Plain "Flock" and not the headline: the headline is an ad, and this is the tab
  // someone keeps open while the night is being planned.
  useEffect(() => {
    document.title = 'Flock';
  }, []);

  useEffect(() => {
    if (EMAIL_VERIFIED_OUTCOME) trackEmailVerified(EMAIL_VERIFIED_OUTCOME);
  }, []);

  // The server can cut a live session mid-flight: a ban, an account deletion, a password
  // change, an OAuth account claim.
  useEffect(() => {
    const unsubscribe = onSessionRevoked((payload) => {
      const reason = payload && payload.reason;
      // Every other reason is a real revocation and ends it as before.
      if (reason === 'session_expired' && hasRenewableSession()) {
        renewSession()
          .then((outcome) => {
            if (outcome !== 'ok') endSession(sessionEndCopy(reason), { specific: false });
          })
          .catch(() => { /* the wire, not a verdict: the session stays */ });
        return;
      }
      endSession(sessionEndCopy(reason), { specific: !!reason && reason !== 'session_expired' });
    });
    const onExpired = () => endSession(sessionEndCopy('session_expired'));
    window.addEventListener('flock-session-expired', onExpired);
    // 'flock-account-switched' (another tab of this browser signed in as somebody else,
    // or signed out) is not handled here.
    return () => {
      unsubscribe();
      window.removeEventListener('flock-session-expired', onExpired);
    };
  }, [endSession]);

  useEffect(() => {
    if (!isLoggedIn()) {
      setAuthChecking(false);
      return undefined;
    }
    let retryTimer = null;
    let retryHandler = null;
    let retryOnVisible = null;
    const stopRetrying = () => {
      if (retryHandler) window.removeEventListener('online', retryHandler);
      if (retryOnVisible) document.removeEventListener('visibilitychange', retryOnVisible);
      if (retryTimer) clearInterval(retryTimer);
      retryHandler = null;
      retryOnVisible = null;
      retryTimer = null;
    };

    // This was Promise.all([getCurrentUser(), pullSettings()]), so the
    // "Loading..." screen was held for the SLOWER of the two — and nothing on
    // the first screen reads settings. Worse, beginSession below calls
    // pullSettings() itself (deliberately, so signing in mid-session picks up
    // the account's switches), so a cold boot fetched the same endpoint twice
    // and blocked on the first copy.
    const me = getCurrentUser();
    primeBootReads();
    me
      .then((data) => {
        beginSession(data.user || data);
        // This used to call requestNotificationPermission, which on a device
        // that had never been asked drew the prompt seconds after signup over
        // an empty home screen. iOS allows one prompt per install and a denial
        // is permanent, so that spent the only ask the app will ever get at
        // the moment it could explain itself least. The ask now lives where
        // its reason is on screen; this line only carries the token.
        if (localStorage.getItem('flock_notif_denied') !== 'true') {
          syncPushRegistration().catch(() => {});
        }
      })
      .catch((err) => {
        // Only an actual auth rejection ends the session. A cold start with
        // no network used to land here and call logout(), so going through a
        // tunnel deleted your login. Keep the token and retry when
        // connectivity returns; OfflineGate covers the UI meanwhile.
        if (err?.status === 401 || err?.status === 403) {
          // api.js has already fired flock-session-expired for the 401 case,
          // so this is usually a no-op that only matters for a 403.
          setBootUnreachable(false);
          endSession(bootSessionCopy(err));
          return;
        }
        // Not an auth rejection: the wire is dead but the session is fine. Say
        // so rather than show a sign-in form that cannot possibly work.
        setBootUnreachable(true);
        retryHandler = () => {
          getCurrentUser()
            .then((d) => {
              setBootUnreachable(false);
              beginSession(d.user || d);
              stopRetrying();
            })
            .catch((e) => {
              if (e?.status === 401 || e?.status === 403) {
                setBootUnreachable(false);
                endSession(bootSessionCopy(e));
                stopRetrying();
                return;
              }
              // Every other failure keeps the loop alive, and now says so.
              console.warn('[boot] still unreachable, retrying:', e?.status || 'network', e?.message || '');
            });
        };
        // Fire the moment the tab is visible again instead of waiting out one more silent
        // interval.
        retryOnVisible = () => { if (document.visibilityState === 'visible') retryHandler(); };
        document.addEventListener('visibilitychange', retryOnVisible);
        window.addEventListener('online', retryHandler);
        retryTimer = setInterval(retryHandler, 15000);
      })
      .finally(() => setAuthChecking(false));

    return stopRetrying;
  }, [beginSession, endSession]);

  // The link is the newer fact when both exist, so it wins.
  const linkText = (linkNote === EMAIL_VERIFIED_COPY[1] && !authUser && !isNativeShell())
    ? EMAIL_VERIFIED_SIGNED_OUT_COPY
    : linkNote;
  const noticeText = linkText || sessionNote || (!authUser ? (checkinNote || inviteNote) : '');
  const notice = noticeText ? (
    <NoticeBar onDismiss={() => { setLinkNote(''); setSessionNote(''); setCheckinNote(''); setInviteNote(''); }}>
      {withSupportAddress(noticeText)}
    </NoticeBar>
  ) : null;

  // A stored session waiting on GET /me, which is every cold start.
  if (authChecking) {
    return (
      <SessionBootSkeleton
        pathname={window.location?.pathname || ''}
        search={window.location?.search || ''}
        savedMode={lsGet('flockUserMode')}
      />
    );
  }

  // A stored session that cannot reach the server on boot.
  if (!authUser && bootUnreachable) {
    return (
      <>
        {notice}
        <div style={{
          minHeight: '100vh',
          backgroundColor: '#1e293b',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          fontFamily: "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, sans-serif",
        }}>
          <div style={{ textAlign: 'center', maxWidth: '340px' }}>
            <div style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: '#f1ede0', letterSpacing: '-0.5px', marginBottom: '10px' }}>Flock</div>
            <BirdieStill size={96} eager style={{ margin: '0 auto 12px' }} />
            <h1 style={{ fontSize: 'var(--t-title)', fontWeight: '600', color: '#f1ede0', margin: '0 0 8px' }}>Couldn't reach Flock</h1>
            <p style={{ fontSize: 'var(--t-body)', color: 'rgba(241,237,224,0.7)', margin: '0 0 20px', lineHeight: 1.5 }}>You are still signed in. Check your connection and Flock will pick up where you left off. It keeps trying on its own.</p>
            <button
              type="button"
              className="hit44"
              onClick={() => window.location.reload()}
              style={{ padding: '12px 22px', borderRadius: 'var(--r-md)', border: '1px solid rgba(244,239,227,0.3)', background: 'rgba(244,239,227,0.1)', color: '#f1ede0', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer', fontFamily: 'inherit' }}
            >
              Try again
            </button>
          </div>
        </div>
      </>
    );
  }

  if (!authUser) {
    const authScreenEl = authScreen === 'signup' ? (
      <SignupScreen
        onSignupSuccess={beginSession}
        onSwitchToLogin={() => setAuthScreen('login')}
      />
    ) : authScreen === 'venue-login' ? (
      <React.Suspense fallback={<div className="auth-root" />}>
        <VenueLoginScreen
          onLoginSuccess={(user) => {
            beginSession(user);
            setVenueLoginFlag(true);
          }}
          onSwitchToUserLogin={() => { setVenueLoginFlag(false); setAuthScreen('login'); }}
        />
      </React.Suspense>
    ) : (
      <LoginScreen
        onLoginSuccess={beginSession}
        onSwitchToSignup={() => setAuthScreen('signup')}
        onSwitchToVenueLogin={() => setAuthScreen('venue-login')}
      />
    );

    /*
       The google script loads with this provider, so it lives here and not at the root.

       Mounting GoogleOAuthProvider is what injects
       https://accounts.google.com/gsi/client. It used to wrap the whole app,
       so every launch fetched about 100 KB of third-party JavaScript, over a
       third-party DNS and TLS handshake, competing with the app's own chunks,
       for a "Continue with Google" button that a signed-in person is never
       going to see.

       On iOS it was worse than wasted. components/auth/useGoogleAuth.js sets
       out at length why GIS is a dead path inside the Capacitor WebView: the
       popup escapes to Safari with no opener left to postMessage a token back
       to, and capacitor://localhost is not a registrable origin so the request
       is refused before a consent screen can render. Native signs in through
       @capgo/capacitor-social-login. The script was downloaded on every launch
       of the App Store build to power a flow that cannot run there at all.
    */
    return (
      <>
        {notice}
        {GOOGLE_CLIENT_ID ? (
          <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
            {authScreenEl}
          </GoogleOAuthProvider>
        ) : authScreenEl}
      </>
    );
  }

  // Deleting an account is that case by construction: the server COMMITs the
  // delete, cuts every socket for the account and only then answers, so any
  // request already in flight on this device comes back 401, api.js dispatches
  // 'flock-session-expired', and the generic "Your session expired" line
  // latches BEFORE the delete call returns. Without { specific: true } the
  // account_deleted line arrives second, hits the early return, and the person
  // who just deleted their account reads the expired-session copy: the exact
  // screen this commit exists to stop them seeing. A note is only ever passed
  // by a caller that knows why the session ended, so a note is the flag.
  //
  // ONLY A STRING IS A NOTE. VenueDashboard's Sign out button was
  // `onClick={onLogout}`, which handed over the click event: truthy, so it was
  // kept as the sentence and rendered, and React's "objects are not valid as a
  // React child" took the whole app down to the root crash card for every
  // owner who signed out from the dashboard. Anything else is a plain sign-out.
  return (
    <>
      {/* Only ever a linkNote here: sessionNote does not survive having a
          session. See the notice block above. */}
      {notice}
      <FlockAppInner authUser={authUser} venueLoginFlag={venueLoginFlag} onLogout={(note) => endSession(typeof note === 'string' ? note : '', { specific: typeof note === 'string' && !!note })} onUserPatch={(patch) => setAuthUser(prev => (prev ? { ...prev, ...patch } : prev))} />
    </>
  );
};

// Wrap with Google OAuth provider (GoogleOAuthProvider is imported at the top)
const GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || '';

/* index.css already answers `prefers-reduced-motion: reduce` by collapsing every CSS
   animation and transition in the app to about a millisecond. */
/* A module-scope const, not an inline arrow. */
const loadMotionFeatures = () => import('framer-motion').then((mod) => mod.domAnimation);
/* The reasoning is written out at the new site, above the auth return in FlockApp. */
const FlockAppWithProviders = () => (
  <LazyMotion features={loadMotionFeatures} strict>
    <MotionConfig reducedMotion="user">
      <OfflineGate />
      <FlockApp />
    </MotionConfig>
  </LazyMotion>
);

export default FlockAppWithProviders;
