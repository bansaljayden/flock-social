import React from 'react';
import { budgetQuestionFor } from '../lib/nestTime';
import { useStableFn } from '../components/chat/useStableFn';
import { ShareVenueList, SuggestedVenues } from '../components/chat/VenueLists';
import { highlightMatches, PhotoViewer, useConnectionState, usePhotoViewer } from '../components/chat/threadParts';
import { leaveFlock as apiLeaveFlock, createBillSplit, createFlockInviteLink, getFlockMessageImage, getPaymentLinks, ghostCommit, lockBudget, resetBudget, sendBillReminder, sendBudgetReminder, settleShare, submitBudget, unsettleShare, getBillSplit, userMessage } from '../services/api';
import { leaveFlock } from '../services/socket';
import NotifyAsk, { turnOnNotifications } from '../components/ui/NotifyAsk';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import { SkeletonBar, SkeletonStatus } from '../components/ui/Skeleton';


import {
  BillCard,
  billTally,
  canQuote,
  ChatInputBar,
  ComposerPlusSheet,
  coveredByCredit,
  MessageList,
  NudgeRow,
  PinStrip,
  PinnedMessageBar,
  PollCard,
  runColourFor,
  WhoIsHereCard,
  StatusLine,
  TypingRow,
  VenueCardRow,
} from '../components/chat';
import { VENUE_PHOTO_PLACEHOLDER } from '../lib/venuePhoto';
import { GoogleMapsMark } from '../components/ui/GoogleCredit';
import { isEstimateBill, isQuarantinedBill, owedOn, shellEstimate } from '../lib/billShares';
import { mergeBudgetUpdate, budgetCrowdSize, budgetShortOfAmounts } from '../lib/budgetStatus';
import { askedCount } from '../lib/planAsked';
import { lsSet } from '../lib/storage';
import { createDraftStore } from '../lib/draftStore';
import { MESSAGE_MAX_CHARS } from '../lib/messageLimits';
import { flockTablePlaceIds, tablePartyFor, useTableSummaries } from '../lib/tableSummaries';
import TableAvailability, { tableCompactText } from '../components/venue/TableAvailability';
import VenueDealLine, { dealSpokenText } from '../components/venue/VenueDealLine';
import { isNightOver, endedUnlocked, stillInAsked, wasCalledOff } from '../lib/planNight';
import { planDayOf } from '../lib/usualNight';
import { MAX_SEATS, etaMinutes, formatEta } from '../lib/travel';
import { formatDistanceAway } from '../lib/distance';
import useKeyboardComposer from '../hooks/useKeyboardComposer';
import useEdgeSwipeBack from '../hooks/useEdgeSwipeBack';
import useSheetDrag from '../hooks/useSheetDrag';
import useScrollBoxKeyboard from '../hooks/useScrollBoxKeyboard';
import useMenuKeys from '../hooks/useMenuKeys';
import { hapticSuccess, hapticSelection } from '../services/haptics';

import { readFlockDraft, keepFlockDraft, flockDraftGeneration } from '../lib/flockDrafts';
import { localeTime } from '../lib/localeFormat';
import { copyText } from '../lib/copyText';
import { samePlace, withMyVoteOn, withoutMyVote, withPlansPlace } from '../lib/venuePick';
import { initialOf } from '../lib/initialOf';


const firstNameOf = (name) => {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  return trimmed.split(/\s+/)[0];
};

export const flockReceipt = (message, readers) => {
  const fallback = { status: message?.status || null, openedBy: message?.openedBy || null };
  const id = Number(message?.id);
  const list = Array.isArray(readers) ? readers : [];
  if (!Number.isFinite(id) || list.length === 0) return fallback;

  const openers = list.filter((r) => (Number(r?.lastOpenedMessageId) || 0) >= id);
  if (openers.length > 0) {
    return { status: 'opened', openedBy: openers.map((r) => firstNameOf(r.name)).filter(Boolean) };
  }
  if (list.some((r) => (Number(r?.lastDeliveredMessageId) || 0) >= id)) {
    return { status: 'delivered', openedBy: null };
  }
  return fallback;
};

const BILL_ROW_ID = 'bill-card';
const POLL_ROW_ID = 'poll-card';
const NUDGE_ROW_ID = 'nudge-row';

const OWN_RUN_COLOUR = 'var(--chat-accent)';
const WHO_ROW_ID = 'who-is-here';
const SYNTHETIC_ROW_IDS = [POLL_ROW_ID, BILL_ROW_ID, WHO_ROW_ID, NUDGE_ROW_ID];

const TRAVEL_MODE_CHIPS = Object.freeze([
  { mode: 'walk', label: 'Walk' },
  { mode: 'drive', label: 'Drive' },
  { mode: 'transit', label: 'Transit' },
]);
const travelChipStyle = (pressed) => ({
  padding: '4px 8px',
  borderRadius: 'var(--r-sm)',
  border: pressed ? '1px solid white' : '1px solid rgba(255,255,255,0.3)',
  background: pressed ? 'white' : 'rgba(255,255,255,0.15)',
  color: pressed ? '#047857' : 'white',
  fontSize: 'var(--t-meta)',
  fontWeight: '600',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
});

// A phone's position drifts indoors, so 200 m counts as at the venue.
const AT_VENUE_KM = 0.2;
const POSITION_FRESH_MS = 10 * 60 * 1000;
/* Coarse on purpose: a move re-keys the row cache below. */
const POSITION_CLOCK_MS = 30 * 1000;

/* How long "Start the budget over" stays armed after the first tap. */
const BUDGET_RESET_ARM_MS = 6000;
// BILL_REMINDER_WINDOW_MINUTES in backend/routes/billing.js.
const BILL_REMIND_EVERY_MS = 60 * 60 * 1000;

/* The least a share sheet is up before a person can have closed it. One that ends sooner never
   opened, which a browser reports the way it reports a person backing out. */
const SHARE_SHEET_SEEN_MS = 300;

function reconfirmDeadlineLabel(iso) {
  const at = iso ? new Date(iso) : null;
  if (!at || !Number.isFinite(at.getTime())) return null;
  return localeTime(at, 'en-US', { hour: 'numeric', minute: '2-digit' });
}

const tallyOf = (r) => (r && Number.isFinite(Number(r.shareCount))
  ? { shareCount: Number(r.shareCount), settledCount: Number(r.settledCount) || 0, fullySettled: !!r.fullySettled }
  : {});

/** A figure the server withholds arrives as null and is not printed. */
const HIDDEN_FIGURE = 'no group number to show';
const HIDDEN_TOTAL = 'not shown';
const shareFigure = (s, withheldWords = HIDDEN_FIGURE) => {
  if (typeof s?.amount !== 'number') return withheldWords;
  const paid = Number(s.paidAmount);
  if (!s.settled && paid > 0) {
    const left = typeof s.outstanding === 'number'
      ? s.outstanding
      : Math.max(0, Math.round((s.amount - paid) * 100)) / 100;
    return `$${left.toFixed(2)} left of $${s.amount.toFixed(2)}`;
  }
  if (s.settled && paid > s.amount) {
    return `paid $${paid.toFixed(2)}, owed back $${(Math.round((paid - s.amount) * 100) / 100).toFixed(2)}`;
  }
  return `$${s.amount.toFixed(2)}`;
};
// What /payment-links will ask for: the outstanding figure, or the share on
// a body from before the credit column existed.
const settleUpFigure = (bill, userId) => {
  const mine = (bill?.shares || []).find((s) => String(s.userId) === String(userId));
  const figure = mine?.outstanding ?? mine?.amount;
  return typeof figure === 'number' ? ` · $${figure.toFixed(2)}` : '';
};
const owingFirstName = (bill) => {
  const payer = String(bill?.paidBy?.id ?? '');
  const owing = (bill?.shares || []).filter((s) => !s.settled && String(s.userId) !== payer);
  return owing.length === 1 ? String(owing[0].name || '').trim().split(/\s+/)[0] : '';
};
const remindedFirstName = (bill, userId) => {
  if (userId === null || userId === undefined) return '';
  const share = (bill?.shares || []).find((s) => String(s.userId) === String(userId));
  return share ? String(share.name || '').trim().split(/\s+/)[0] : '';
};
/* Asks the route for the flock's live guest link and puts it in `heldRef`, the link the
   invite sheet's Share tap sends without waiting on anything. */
function refreshHeldInviteLink(heldRef, flockId, { quiet = true } = {}) {
  const before = heldRef.current;
  const was = before && before.flockId === flockId ? before.url : null;
  return Promise.resolve()
    .then(() => createFlockInviteLink(flockId, false, { quiet }))
    .then((r) => {
      if (!r?.url || heldRef.current !== before) return null;
      heldRef.current = { flockId, url: r.url };
      return was && was !== r.url ? { from: was, to: r.url } : null;
    })
    .catch(() => null);
}

export default function ChatDetail({
  ChatSkeleton,
  DM_PAGE_SIZE,
  DialogBehavior,
  ListSkeleton,
  SearchInputLocal,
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
  chatSearch,
  chatSearchRef,
  colors,
  flockReplyingTo,
  setFlockReplyingTo,
  pinMessage,
  unpinMessage,
  distanceKm,
  confirmClick,
  // Resolves true only once the server has agreed, which is what closes the confirm dialog below.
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
  flockInviteOnPlan,
  flockInviteResults,
  flockInviteSearch,
  flockInviteSelected,
  flockInviteSending,
  flockMemberLocations,
  getCategoryColor,
  getMaxPriceLevel,
  getSelectedFlock,
  handleChatImageSelect,
  handleChatInputChange,
  handleUnsendFlockMessage,
  handleFlockInviteSearch,
  handleSendFlockInvites,
  isLoading,
  isTyping,
  loadFlockInviteFriends,
  loadOlderFlockMessages,
  loadPopularVenues,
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
  openBirdie,
  votesError,
  votesLoading,
  votesLoaded,
  pendingImage,
  popularVenues,
  venuesFromLabel,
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
  chatStillOn,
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
  tapSeq,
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
  userLocation,
}) {

    const keyboard = useKeyboardComposer();

    const leaveToList = () => { leaveChatScreen(); setCurrentScreen('main'); };
    const edgeBack = useEdgeSwipeBack(leaveToList, { anywhere: true });

    const poolSheetDrag = useSheetDrag(() => { setShowChatPool(false); setShowCreateBill(false); });
    // The Amount and Bill total fields have Submit under them, so the sheet keeps them above the keys.
    const poolRoomRef = React.useRef(null);
    useScrollBoxKeyboard(poolSheetDrag.sheetRef, poolRoomRef);
    const voteSheetDrag = useSheetDrag(() => setShowVotePanel(false));
    const inviteSheetDrag = useSheetDrag(() => setShowFlockInviteModal(false));
    const flockMenuRef = React.useRef(null);
    const flockMenuButtonRef = React.useRef(null);
    useMenuKeys(showFlockMenu, () => setShowFlockMenu(false), flockMenuRef, flockMenuButtonRef);

    /* Module scope, not localStorage: a half-written sentence is not worth keeping on disk. */
    const draftAccountId = authUser?.id;
    const draftStoreRef = React.useRef(null);
    if (!draftStoreRef.current) draftStoreRef.current = createDraftStore(readFlockDraft(draftAccountId, selectedFlockId));
    const draftRef = React.useRef('');
    const writeDraft = React.useCallback((next) => {
      draftRef.current = next;
      draftStoreRef.current.set(next);
    }, []);
    /* Put the stashed sentence back into App.js's shared ref too, or the box would show
       text that Send does not read. */
    const restoredForRef = React.useRef(null);
    React.useEffect(() => {
      const id = selectedFlockId;
      if (!id || restoredForRef.current === id) return;
      restoredForRef.current = id;
      const stashed = readFlockDraft(draftAccountId, id);
      if (!stashed) return;
      writeDraft(stashed);
      setChatInput(stashed);
      /* Send is armed by this flag as well as App.js's, and only a keystroke
         sets it, so a sentence put back without one could not be sent. */
      setComposerHasRealText(stashed.trim().length > 0);
    }, [selectedFlockId, draftAccountId, writeDraft, setChatInput]);

    React.useEffect(() => {
      const openedUnder = flockDraftGeneration();
      return () => {
        const id = restoredForRef.current;
        if (id) keepFlockDraft(draftAccountId, id, draftRef.current, openedUnder);
      };
    }, [draftAccountId]);

    const hadTextRef = React.useRef(false);
    React.useEffect(() => {
      const mirrorHasRealText = draftRef.current.trim().length > 0;
      if (hadTextRef.current && !chatInputHasText && mirrorHasRealText) writeDraft('');
      hadTextRef.current = chatInputHasText;
    }, [chatInputHasText, writeDraft]);

    const [actionsRect, setActionsRect] = React.useState(null);
    const [plusOpen, setPlusOpen] = React.useState(false);

    const photo = usePhotoViewer('image', (id) => getFlockMessageImage(flock.id, id), tapSeq);

    const [composerHasRealText, setComposerHasRealText] = React.useState(false);
    const connectionState = useConnectionState();

    const [pinIndex, setPinIndex] = React.useState(0);

    const [nudgeDismissed, setNudgeDismissed] = React.useState({});
    const dismissNudge = React.useCallback((key) => {
      setNudgeDismissed((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
      try {
        localStorage.setItem(`flock_nudge_${key}`, '1');
      } catch (err) {
      }
    }, []);
    const nudgeStorageRef = React.useRef({});
    const nudgeIsDismissed = React.useCallback((key) => {
      if (nudgeDismissed[key]) return true;
      const cache = nudgeStorageRef.current;
      if (key in cache) return cache[key];
      let stored = false;
      try {
        stored = localStorage.getItem(`flock_nudge_${key}`) === '1';
      } catch (err) {
        stored = false;
      }
      cache[key] = stored;
      return stored;
    }, [nudgeDismissed]);
    const leaveChatScreen = () => {
      setChatInput('');
      setComposerHasRealText(false);
      if (selectedFlockId) keepFlockDraft(draftAccountId, selectedFlockId, draftRef.current);
      restoredForRef.current = null;
      writeDraft('');
      setPendingImage(null);
      setShowImagePreview(false);
      setPlusOpen(false);
      setShowFlockMenu(false);
      setShowLeaveConfirm(false);
      setShowChatSearch(false);
      setChatSearch('');
      setShowVotePanel(false);
    };

    /* These hooks sit above the early return below. */
    const stableColourFor = useStableFn((run) => (run.isMine ? OWN_RUN_COLOUR : runColourFor(run.senderId)));
    /* MessageRow calls these while it renders, so they do not go through useStableFn. */
    const renderCardRef = React.useRef(null);
    const renderStatusRef = React.useRef(null);
    const stableRenderCard = React.useCallback((m) => (renderCardRef.current ? renderCardRef.current(m) : null), []);
    const stableRenderStatus = React.useCallback((m) => (renderStatusRef.current ? renderStatusRef.current(m) : null), []);
    const stableLoadOlder = useStableFn(() => loadOlderHere());
    const stableLongPress = useStableFn((m, detail) => openMessageActions(m, detail));
    // Only a row somebody can reply to (canQuote). MessageRow already takes no
    // swipe on any other, and the check here is what the menu's Reply makes.
    const stableSwipeReply = useStableFn((m) => { const row = originalRow(m); if (canQuote(row)) setFlockReplyingTo(row); });
    const stableOpenImage = useStableFn((m) => photo.open(originalRow(m)));
    const stableReactionTap = useStableFn((emoji, m) => addReactionToMessage(flock.id, m.id, emoji));

    const rowsCacheRef = React.useRef({ inputs: null, rows: null });

    const rowIndexCacheRef = React.useRef({ source: null, byId: null });

    /* State, not a ref: moving it is what redraws the rows. */
    const [positionClock, setPositionClock] = React.useState(0);
    const hasPositions = Object.keys(flockMemberLocations || {}).length > 0;
    React.useEffect(() => {
      if (!hasPositions) return;
      const id = setInterval(() => setPositionClock(Math.floor(Date.now() / POSITION_CLOCK_MS)), POSITION_CLOCK_MS);
      return () => clearInterval(id);
    }, [hasPositions]);

    const [reconfirmPending, setReconfirmPending] = React.useState(false);

    const [billCreatingFor, setBillCreatingFor] = React.useState(null);
    const billCreatingRef = React.useRef(null);
    const billCreating = billCreatingFor != null && billCreatingFor === selectedFlockId;

    const [budgetResetArmed, setBudgetResetArmed] = React.useState(false);
    React.useEffect(() => {
      if (!budgetResetArmed) return undefined;
      const id = setTimeout(() => setBudgetResetArmed(false), BUDGET_RESET_ARM_MS);
      return () => clearTimeout(id);
    }, [budgetResetArmed]);

    /* Each is null, 'confirm' or 'working'. */
    const [cancelPlanStep, setCancelPlanStep] = React.useState(null);
    const [newLinkStep, setNewLinkStep] = React.useState(null);
    const [replacedLinkUrl, setReplacedLinkUrl] = React.useState('');
    // A notification tapped for this same chat: what was open over it closes.
    React.useEffect(() => {
      setPlusOpen(false);
      setActionsRect(null);
      setCancelPlanStep((step) => (step === 'working' ? step : null));
      setNewLinkStep((step) => (step === 'working' ? step : null));
    }, [tapSeq]);

    /* The share sheet and the clipboard open only inside the tap's own activation, and an
       await on the network spends it (the rule CreateScreen's sendLink is built on). */
    const inviteLinkRef = React.useRef(null);
    const inviteSheetFlock = showFlockInviteModal ? getSelectedFlock() : null;
    const inviteSheetClosed = !!inviteSheetFlock
      && (inviteSheetFlock.status === 'completed' || inviteSheetFlock.status === 'cancelled');
    React.useEffect(() => {
      if (!showFlockInviteModal || !selectedFlockId || inviteSheetClosed) return;
      inviteLinkRef.current = null;
      refreshHeldInviteLink(inviteLinkRef, selectedFlockId);
    }, [showFlockInviteModal, selectedFlockId, inviteSheetClosed]);
    // Whether the link on show was really copied. The panel says "Copied."
    // only then; a refused copy shows the link without claiming it.
    const [inviteLinkCopied, setInviteLinkCopied] = React.useState(false);
    /* The creator can make a new link from another phone, and the tap sends what is held,
       so without another look it would keep sending the link that replacement killed. */
    React.useEffect(() => {
      if (!showFlockInviteModal || !selectedFlockId || inviteSheetClosed) return undefined;
      const flockId = selectedFlockId;
      const onVisible = () => {
        if (document.visibilityState !== 'visible') return;
        refreshHeldInviteLink(inviteLinkRef, flockId).then((swap) => {
          if (!swap || swap.from !== copiedInviteUrl) return;
          setInviteLinkCopied(false);
          setReplacedLinkUrl(swap.to);
          setCopiedInviteUrl(swap.to);
        });
      };
      document.addEventListener('visibilitychange', onVisible);
      return () => document.removeEventListener('visibilitychange', onVisible);
    }, [showFlockInviteModal, selectedFlockId, inviteSheetClosed, copiedInviteUrl, setCopiedInviteUrl]);
    /* POST /api/billing/:id/remind allows one per plan an hour, so once one has gone the
       control says so rather than offering a second that could only be refused. */
    const [billRemind, setBillRemind] = React.useState({});
    const billRemindingRef = React.useRef(null);
    // When each went out. A timer stops while the app is in the background, so coming back looks too.
    const billRemindedAtRef = React.useRef({});
    React.useEffect(() => {
      const hourLeft = Object.keys(billRemind).filter((id) => billRemind[id] === 'sent')
        .map((id) => billRemindedAtRef.current[id] + BILL_REMIND_EVERY_MS - Date.now());
      if (hourLeft.length === 0) return undefined;
      const offerAgain = () => setBillRemind(prev => {
        const over = Object.keys(prev).filter((id) => prev[id] === 'sent' && Date.now() >= billRemindedAtRef.current[id] + BILL_REMIND_EVERY_MS);
        if (over.length === 0) return prev;
        const next = { ...prev };
        over.forEach((id) => { delete next[id]; });
        return next;
      });
      const timer = setTimeout(offerAgain, Math.max(0, Math.min(...hourLeft)));
      document.addEventListener('visibilitychange', offerAgain);
      return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', offerAgain); };
    }, [billRemind]);
    /* The ref is the guard, read first because two taps can land before a repaint; the
       state is what the card and the sheet draw. */
    const [billPending, setBillPending] = React.useState(null);
    // The posted bill being corrected in the form, by its id.
    const [billChangingId, setBillChangingId] = React.useState(null);
    const billPendingRef = React.useRef(null);
    /* 'submit', 'skip', 'lock' or 'remind'. */
    const [budgetPending, setBudgetPending] = React.useState(null);
    const budgetPendingRef = React.useRef(null);

    const flock = getSelectedFlock();
    const tableParty = tablePartyFor(flock);
    // Live table lines and deals stop with the plan.
    const tablesOver = !!flock && (flock.status === 'completed' || flock.status === 'cancelled' || isNightOver(flock));
    const tableSummaries = useTableSummaries(tablesOver ? [] : flockTablePlaceIds(flock), tableParty);
    const dealsShown = !tablesOver;
    if (!flock) return <MissingFlockPanel />;
    const locBannerAsk = (() => {
      if (flock.status !== 'confirmed' || sharingLocationForFlock) return false;
      if (flock.eventTime) {
        const et = new Date(flock.eventTime).getTime();
        if (Number.isFinite(et)) {
          const now = Date.now();
          if (now < et - 3 * 3600 * 1000 || now > et + 6 * 3600 * 1000) return false;
        }
      }
      return locationBannerDismissed[flock.id] !== (flock.eventTime || true);
    })();

    const visibleMessages = showChatSearch && chatSearch.trim()
      ? flock.messages.filter(m => {
          const q = chatSearch.toLowerCase();
          return (m.text || '').toLowerCase().includes(q) || (m.sender || '').toLowerCase().includes(q);
        })
      : flock.messages;
    const reactions = ['❤️', '👍', '😂', '🔥'];
    // PUT /api/flocks/:id is creator-only.
    const isCreator = String(flock.creatorId) === String(authUser?.id);
    const planClosed = flock.status === 'completed' || flock.status === 'cancelled';
    // A member cannot leave a finished plan (the route answers 409), so their menu would be empty.
    const menuHasSomething = isCreator || flock.status !== 'completed';
    // A place locked in closes the venue vote too; the server refuses one after it.
    const voteClosed = planClosed || flock.status === 'confirmed' || flock.status === 'locked';
    const billBar = billTally(billSplit);
    // A ghost commit creates a REAL bill_splits row with paid_by NULL, so it is
    // not "no bill yet": it is a shell holding estimates from the group budget,
    // and the server marks it hasPayer: false.
    const billSplitQuarantined = isQuarantinedBill(billSplit);
    // The server takes no new payer once somebody has paid the one who has gone.
    const billSplitIsShell = !!billSplit && billSplit.hasPayer === false && !billSplitQuarantined && !billSplit.lockedByPayments;
    const billSplitIsEstimate = billSplitIsShell && isEstimateBill(billSplit);
    /* The bill form is inside the cash pool sheet, so the tile opens that sheet too. */
    const billFormOffered = !moneyError && !billSplitQuarantined && (!billSplit || billSplitIsShell)
      && (!flock.budgetEnabled
        || flock.status === 'completed'
        || endedUnlocked(flock)
        || (flock.status === 'confirmed'
          && !!(budgetStatus?.userSubmitted || budgetStatus?.budgetLocked)));
    // The two people POST /create lets rewrite a posted bill; only the payer can hand it on.
    const iPaidBill = !!billSplit && String(billSplit.paidBy?.id ?? '') === String(authUser?.id ?? '');
    const billCanChange = !!billSplit && !moneyError && !billSplitQuarantined && billSplit.hasPayer !== false && (iPaidBill || isCreator);
    const billChanging = billCanChange && billChangingId === billSplit.id;
    const billFormOpen = showCreateBill && (!billSplit || billSplitIsShell || billChanging);
    const billPeople = Math.max(1, flock.billableCount ?? (flock.members?.length || flock.memberCount || 1));
    const guestsGoing = (flock.guests || []).some((g) => g.status === 'accepted');
    // The server refuses a new payer once anybody has paid the first one back.
    const paidBack = (billSplit?.shares || []).some((s) => String(s.userId) !== String(authUser?.id)
      && ((s.settled && Number(s.amount) > 0) || Number(s.paidAmount) > 0));
    const canNamePayer = billChanging ? iPaidBill && !paidBack : (flock.creatorId && String(flock.creatorId) === String(authUser?.id));
    const changeBill = () => {
      setBillTotal(typeof billSplit.totalAmount === 'number' ? String(billSplit.totalAmount) : '');
      setBillTip(Number(billSplit.tipPercent) || 0);
      setBillPaidBy(billSplit.paidBy?.id ?? null);
      setBillChangingId(billSplit.id);
      setShowCreateBill(true);
    };
    const estimatedShare = budgetStatus?.ceiling != null && Number.isFinite(Number(budgetStatus.ceiling))
      ? Number(budgetStatus.ceiling)
      : null;
    /* A posted bill whose payer has gone is not a shell: it keeps its total and its
       count, like any bill somebody rang up. */
    const shellFigure = billSplitIsEstimate ? shellEstimate(billSplit, authUser?.id, estimatedShare) : null;
    const billPillMoney = billSplitIsEstimate
      ? (shellFigure != null ? `~$${shellFigure.toFixed(2)} each` : null)
      : (typeof billSplit?.totalWithTip === 'number' ? `$${billSplit.totalWithTip.toFixed(2)}` : null);
    // No count on a quarantined bill either: its settled flags are withheld,
    // so "0/3" would be a claim about three rows nobody can see.
    const billPillCount = !billSplitIsEstimate && !billSplitQuarantined && billBar.total > 0 ? `${billBar.settled}/${billBar.total}` : null;
    const billPillLabel = billBar.all && !billSplitIsEstimate
      ? (billPillMoney ? `${billPillMoney} · settled` : 'Settled')
      : ([billPillMoney, billPillCount].filter(Boolean).join(' · ') || 'Bill');
    const ghostAsk = !billSplit
      && flock.status === 'confirmed'
      && flock.budgetEnabled
      && flock.ghostModeEnabled
      && estimatedShare != null && estimatedShare > 0;
    const billForCard = billSplit || (ghostAsk ? { hasPayer: false, shares: [] } : null);

    // A hold on the bill's actions or the budget's buttons for the plan on screen, or
    // null when one of its own is already on the wire, which the caller reads as
    // "ignore this tap".
    const takeHold = (ref, setHold, action) => {
      if (ref.current && ref.current.id === selectedFlockId) return null;
      const hold = { id: selectedFlockId, action };
      ref.current = hold;
      setHold(hold);
      return hold;
    };
    const dropHold = (ref, setHold, hold) => {
      if (ref.current !== hold) return;
      ref.current = null;
      setHold(null);
    };
    const billBusy = billPending && billPending.id === selectedFlockId ? billPending.action : null;
    const budgetBusy = budgetPending && budgetPending.id === selectedFlockId ? budgetPending.action : null;

    // The flip a settle or an undo makes on the tap, the same flip again with the
    // server's tallies once it answers, and the row put back when it refuses. Only ever
    // on this plan's bill: the answer can land with another plan's on screen.
    const setMyShare = (patch, tally = {}) => setBillSplit(prev => {
      if (!prev || String(prev.flockId) !== String(selectedFlockId)) return prev;
      return {
        ...prev,
        ...tally,
        shares: prev.shares.map(s => String(s.userId) === String(authUser?.id) ? { ...s, ...(typeof patch === 'function' ? patch(s) : patch) } : s),
      };
    });
    const myShareNow = () => {
      const s = (billSplit?.shares || []).find(x => String(x.userId) === String(authUser?.id));
      return s ? { settled: s.settled, settledAt: s.settledAt, outstanding: s.outstanding } : {};
    };

    // Settling is a handoff, never an automatic write.
    const startSettleUp = async () => {
      const hold = takeHold(billPendingRef, setBillPending, 'settle');
      if (!hold) return;
      setPaymentOptions({ loading: true, methods: [] });
      setShowPaymentPicker(true);
      try {
        const result = await getPaymentLinks(selectedFlockId);
        if (!chatStillOn(selectedFlockId)) return;
        const methods = (result.methods || []).filter((m) => paymentRoutes(m).actionable);
        setPaymentOptions({ ...result, methods });
      } catch (err) {
        if (!chatStillOn(selectedFlockId)) return;
        setShowPaymentPicker(false);
        setPaymentOptions(null);
        showToast(userMessage(err, 'Could not load payment links. Use "Mark as Paid" after paying.'), 'error');
      } finally {
        dropHold(billPendingRef, setBillPending, hold);
      }
    };

    const undoMySettle = async () => {
      const hold = takeHold(billPendingRef, setBillPending, 'undo');
      if (!hold) return;
      const before = myShareNow();
      const unpaid = (s) => ({ settled: false, settledAt: null, outstanding: owedOn(s) });
      setMyShare(unpaid);
      try {
        const unsettled = await unsettleShare(selectedFlockId);
        setMyShare(unpaid, tallyOf(unsettled));
        // Owed again, so the Nest says so again (the route refuses the payer
        // and a payerless bill, so this is always a share owed to somebody).
        setFlocks(prev => prev.map(f => f.id === selectedFlockId ? { ...f, iOwe: true } : f));
        showToast('Your share is marked unpaid again');
      } catch (err) {
        setMyShare(before);
        showToast(userMessage(err, 'Could not mark your share unpaid. Try again.'), 'error');
      } finally {
        dropHold(billPendingRef, setBillPending, hold);
      }
    };

    const remindUnpaid = async () => {
      const id = selectedFlockId;
      if (billRemindingRef.current === id || billRemind[id] === 'sent') return;
      billRemindingRef.current = id;
      setBillRemind(prev => ({ ...prev, [id]: 'working' }));
      try {
        const r = await sendBillReminder(id);
        const n = Number(r?.reminded) || 0;
        billRemindedAtRef.current[id] = Date.now();
        setBillRemind(prev => ({ ...prev, [id]: 'sent' }));
        const one = n === 1 ? remindedFirstName(billSplit, r?.remindedId) : '';
        showToast(n === 1 ? (one ? `Reminded ${one}` : 'Reminded the one person who has not paid') : `Reminded the ${n} people who have not paid`);
      } catch (err) {
        if (err?.status === 429) {
          billRemindedAtRef.current[id] = Date.now();
          setBillRemind(prev => ({ ...prev, [id]: 'sent' }));
          showToast(userMessage(err, 'A reminder already went out in the last hour.'));
        } else {
          setBillRemind(prev => { const next = { ...prev }; delete next[id]; return next; });
          showToast(userMessage(err, 'The reminder did not send. Try again.'), 'error');
        }
      } finally {
        if (billRemindingRef.current === id) billRemindingRef.current = null;
      }
    };

    const commitEstimatedShare = async () => {
      const hold = takeHold(billPendingRef, setBillPending, 'commit');
      if (!hold) return;
      try {
        await ghostCommit(selectedFlockId);
        try { const d = await getBillSplit(selectedFlockId); if (chatStillOn(selectedFlockId)) setBillSplit(d.bill); } catch (_) { /* the socket event covers it */ }
        showToast('Promised');
      } catch (err) {
        showToast(userMessage(err, 'Could not save your promise. Try again.'), 'error');
      } finally {
        dropHold(billPendingRef, setBillPending, hold);
      }
    };
    const canSendComposerText = chatInputHasText && composerHasRealText;

    const noPlaceYet = votesLoaded && (flock.votes || []).length === 0 && !(flock.venue && flock.venue !== 'TBD');

    const pinModel = (() => {
      if (flock.venue && flock.venue !== 'TBD') {
        // A Google photo only where the strip's tap reaches the venue's sheet, which
        // credits it; the place id is also what puts Google's attribution beside
        // "Pinned".
        return { kind: 'venue', name: flock.venue, thumbUrl: (flock.venueId && flock.venuePhoto) || undefined, caption: 'Pinned', placeId: flock.venueId || null };
      }
      const openVotes = flock.votes || [];
      // "Vote open" on a plan that has ended is a ballot the server will not
      // take, so a closed plan with no venue simply has no strip.
      if (openVotes.length === 0 || planClosed) return null;
      /* The vote panel's own arithmetic, so the strip and the panel it opens cannot
         report two different tallies. */
      const votedCount = new Set(openVotes.flatMap(v => v.voters || [])).size
        + openVotes.reduce((sum, v) => sum + (v.guestCount || 0), 0);
      const roster = Number(flock.memberCount) || (flock.members || []).length;
      return { kind: 'vote', votedCount, memberCount: roster > 0 ? roster : undefined };
    })();

    const openPinStrip = (model) => {
      if (model && model.kind === 'vote') {
        setShowVotePanel(true);
        loadPopularVenues();
        return;
      }
      // The place's sheet opens over the chat, so closing it is being back.
      if (flock.venueId) {
        openVenueDetail(flock.venueId, { name: flock.venue, formatted_address: flock.venueAddress, place_id: flock.venueId, rating: flock.venueRating, lat: flock.venueLat, lng: flock.venueLng, ...planDayOf(flock.eventTime) });
        return;
      }
      if (!flock.venueLat) return;
      leaveChatScreen();
      setVenueDetailReturnTo({ tab: 'chat', screen: 'chatDetail', flockId: selectedFlockId });
      setCurrentTab('explore');
      setCurrentScreen('main');
      setTimeout(() => {
        if (window.__flockPanToVenue) {
          window.__flockPanToVenue({ lat: flock.venueLat, lng: flock.venueLng, name: flock.venue, address: flock.venueAddress, rating: flock.venueRating });
        }
      }, 300);
    };

    /* Rows vote or share on a tap, so the photo is its own button and opens the venue's sheet,
       which credits it. */
    const openListVenue = (venue) => {
      openVenueDetail(venue.place_id, { name: venue.name, formatted_address: venue.addr || venue.formatted_address, place_id: venue.place_id, rating: venue.stars ?? venue.rating ?? null, photo_url: resolveVenuePhoto(venue.photo_url), photo_attribution: venue.photo_attribution || null, lat: venue.location?.latitude, lng: venue.location?.longitude, ...planDayOf(flock.eventTime) });
    };

    const changePinnedPlace = () => {
      leaveChatScreen();
      setPickingVenueForCreate(true);
      setPickingVenueForFlockId(flock.id);
      setCurrentTab('explore');
      setCurrentScreen('main');
    };

    // Plain functions, not useCallback, on purpose.

    const searchActive = showChatSearch && !!chatSearch.trim();

    // A dressed row's `text` can be an array of highlight nodes, which must not reach the server.
    /* The sheet stays for browsing and suggesting. The place the plan was made with is one of the
       options before anyone votes for it, as it is in the vote panel. */
    const pollVoteRows = withPlansPlace(flock.votes, flock.venue, flock.venueId);
    const pollLockedName = (flock.status === 'confirmed' || flock.status === 'completed')
      ? (flock.venue && flock.venue !== 'TBD' ? flock.venue : null)
      : null;
    const pollForCard = pollVoteRows.length > 0;
    const pollAnchorMs = (() => {
      if (!pollForCard) return NaN;
      const firstCard = (flock.messages || []).find((m) => m.message_type === 'venue_card' && m.venue_data);
      return firstCard?.sentAt ? new Date(firstCard.sentAt).getTime() : NaN;
    })();

    const whoIsHere = (() => {
      const positions = flockMemberLocations || {};
      const nowMs = Date.now();
      const hasVenue = Number.isFinite(Number(flock.venueLat)) && Number.isFinite(Number(flock.venueLng));
      let near = 0;
      let onTheWay = 0;
      const nearPeople = [];
      const travellers = [];
      for (const [uid, loc] of Object.entries(positions)) {
        if (String(uid) === String(authUser?.id)) continue;
        if (!loc || !Number.isFinite(Number(loc.lat)) || !Number.isFinite(Number(loc.lng))) continue;
        // This flock's people only. The session map holds every flock's
        // sharers, so a position that names another flock is not "here".
        if (loc.flockId != null && String(loc.flockId) !== String(flock.id)) continue;
        const at = loc.timestamp ? new Date(loc.timestamp).getTime() : NaN;
        if (!Number.isFinite(at) || nowMs - at > POSITION_FRESH_MS) continue;
        // No venue yet means nobody can be "near" it, but people are still moving toward
        // each other and "2 on the way" is true.
        const isNear = hasVenue
          && distanceKm(Number(loc.lat), Number(loc.lng), Number(flock.venueLat), Number(flock.venueLng)) <= AT_VENUE_KM;
        if (isNear) {
          near += 1;
          const member = (flock.members || []).find((mm) => String(mm.id) === String(uid)) || null;
          nearPeople.push({ id: uid, name: loc.name || member?.name || 'Member', avatarUrl: member?.image || undefined });
        } else {
          onTheWay += 1;
          /* A position with an intent is somebody saying what they are doing, so the card names
             them. */
          if (loc.intent === 'omw' || loc.intent === 'need_ride') {
            const member = (flock.members || []).find((mm) => String(mm.id) === String(uid)) || null;
            const km = hasVenue
              ? distanceKm(Number(loc.lat), Number(loc.lng), Number(flock.venueLat), Number(flock.venueLng))
              : null;
            travellers.push({
              id: uid,
              name: loc.name || member?.name || 'Member',
              avatarUrl: member?.image || undefined,
              intent: loc.intent,
              mode: loc.mode,
              seats: loc.mode === 'drive' ? loc.seats : undefined,
              distanceKm: km,
              etaLabel: formatEta(etaMinutes(km, loc.mode)),
              distanceLabel: formatDistanceAway(km),
            });
          }
        }
      }
      return (near === 0 && onTheWay === 0) ? null : { near, onTheWay, people: nearPeople, hasVenue, travellers };
    })();
    // The reader's own position is not one of the N, and another flock's are not.
    const sharingHere = Object.entries(flockMemberLocations || {}).filter(([uid, loc]) => (
      String(uid) !== String(authUser?.id)
      && loc && (loc.flockId == null || String(loc.flockId) === String(flock.id))
    )).length;
    // The seat count the bar's stepper shows and steps from. Absent means
    // none offered, which is also what a car with no count says on the wire.
    const mySeats = Number.isInteger(myTravel?.seats) ? myTravel.seats : 0;

    const answerStillIn = async () => {
      if (reconfirmPending) return;
      setReconfirmPending(true);
      try { await reconfirmFlock(flock.id); } finally { setReconfirmPending(false); }
    };

    /* The share's own gate, one copy for the three tiles that start one (Share location,
       On my way, Need a ride). */
    const readyToShare = () => {
      setPlusOpen(false);
      const roster = flock.members || [];
      const otherMembers = roster.length > 0
        ? roster.filter(m => m.id !== authUser?.id).length
        : Math.max(0, (Number(flock.memberCount) || 0) - 1);
      if (otherMembers === 0) {
        showToast(askedCount(flock) > 1 ? "Nobody else has said they're coming yet" : 'No one else in this flock to share with', 'error');
        return false;
      }
      return true;
    };

    /* The bar takes `{ id, preview }`. */
    const pinnedForBar = (flock.pins || []).map((p) => ({
      id: p.id,
      preview: messagePreview({ text: p.text, message_type: p.messageType, hadContent: true }),
    }));

    const jumpToMessage = (messageId) => {
      const id = Number(messageId);
      if (!Number.isFinite(id)) return;
      const el = document.querySelector(`[data-message-id="${id}"]`);
      if (!el) {
        showToast('That message is further back in the chat.');
        return;
      }
      el.scrollIntoView({ block: 'center' });
    };

    const nudgeKey = `${flock.id}:no_venue`;
    const nudgeForCard = (
      pollVoteRows.length === 0
      // A place set when the plan was made is a pick, votes or not.
      && !flock.venue
      && flock.status !== 'confirmed'
      && flock.status !== 'completed'
      && flock.status !== 'cancelled'
      && (flock.messages || []).length > 0
      && !isTyping
      && votesLoaded
      && !nudgeIsDismissed(nudgeKey)
    )
      ? { key: nudgeKey, text: 'Nobody has picked a place yet.', actionLabel: 'Open the vote' }
      : null;

    const sourceRows = flock.messages || [];
    const sourceRowById = (() => {
      const cache = rowIndexCacheRef.current;
      if (cache.source === sourceRows && cache.byId) return cache.byId;
      const byId = new Map();
      for (const m of sourceRows) byId.set(m.id, m);
      rowIndexCacheRef.current = { source: sourceRows, byId };
      return byId;
    })();
    const originalRow = (m) => (m && sourceRowById.get(m.id)) || m;
    /* MessageRow is memoised on its row, so the vote a card draws has to ride on the row. */
    const voteOnCard = (vc) => {
      const existingVote = (flock.votes || []).find(v => v.venue === vc.name);
      const voted = !!existingVote && (existingVote.voters || []).includes('You');
      // The real tally or nothing: a guess would be a vote nobody cast.
      return { active: voted, count: existingVote ? voteTotal(existingVote) : null, closed: voteClosed };
    };
    const needsDressing = searchActive
      // EVERY venue card, not only one carrying a caption, because every one
      // of them needs its vote stamped on by the pass below.
      || visibleMessages.some((m) => m.message_type === 'venue_card' && m.venue_data)
      || visibleMessages.some((m) => m.reply_to);
    const listRows = needsDressing ? visibleMessages.map((m) => {
      const isCard = m.message_type === 'venue_card' && m.venue_data;
      const carded0 = isCard ? { ...m, text: '' } : m;
      /* hadContent makes an image quote read "Photo" instead of the empty-message words. */
      const carded1 = m.reply_to
        ? { ...carded0, reply_to: { ...m.reply_to, text: messagePreview({ ...m.reply_to, hadContent: true }) } }
        : carded0;
      const carded = isCard
        ? { ...carded1, vote: voteOnCard(m.venue_data), tables: tableSummaries[m.venue_data.place_id] || null }
        : carded1;
      if (isCard || !searchActive || typeof m.text !== 'string' || !m.text.toLowerCase().includes(chatSearch.toLowerCase())) return carded;
      return { ...carded, text: highlightMatches(m.text, chatSearch) };
    }) : visibleMessages;

    /* A row with no parseable time goes on the end. */
    const spliceByTime = (rows, row, whenMs) => {
      let at = rows.length;
      if (Number.isFinite(whenMs)) {
        const after = rows.findIndex((m) => {
          const t = m.sentAt ? new Date(m.sentAt).getTime() : NaN;
          return Number.isFinite(t) && t > whenMs;
        });
        if (after >= 0) at = after;
      }
      const next = rows.slice();
      next.splice(at, 0, row);
      return next;
    };

    /* The rows are kept between renders; every input they are built from must be in the list
       below. */
    /* Compared at the END, once the rows exist. */
    const rememberRows = (built, inputs) => {
      const last = rowsCacheRef.current;
      const same = last.rows !== null
        && last.inputs.length === inputs.length
        && inputs.every((v, i) => Object.is(v, last.inputs[i]));
      if (same) return last.rows;
      const rows = built === last.rows ? built.slice() : built;
      rowsCacheRef.current = { inputs, rows };
      return rows;
    };

    let streamRows = listRows;
    if (!searchActive) {
      if (pollForCard) {
        streamRows = spliceByTime(streamRows, { id: POLL_ROW_ID, message_type: 'system', poll: { rows: pollVoteRows, lockedName: pollLockedName, closed: voteClosed } }, pollAnchorMs);
      }
      if (billForCard) {
        const created = billForCard.createdAt ? new Date(billForCard.createdAt).getTime() : NaN;
        // With the payer's reminder state, the plan's closed flag and the
        // bill action on the wire, which the card draws too.
        streamRows = spliceByTime(streamRows, { id: BILL_ROW_ID, message_type: 'system', bill: billForCard, closed: planClosed, remind: billRemind[selectedFlockId] || null, pending: billBusy }, created);
      }
      // On the end: this is the room right now, not a moment in the scrollback.
      if (whoIsHere) {
        streamRows = spliceByTime(streamRows, { id: WHO_ROW_ID, message_type: 'system', who: whoIsHere }, NaN);
      }
      // The nudge goes last and carries no anchor, so it lands on the end.
      if (nudgeForCard) {
        streamRows = spliceByTime(streamRows, { id: NUDGE_ROW_ID, message_type: 'system', nudge: nudgeForCard }, NaN);
      }
    }

    streamRows = rememberRows(streamRows, [
      flock,
      /* A search drops the cards and rewrites the rows it keeps. */
      showChatSearch,
      chatSearch,
      billSplit,
      billRemind,
      /* The settle, commit or undo on the wire, which holds the card's
         controls and labels the one that was pressed. */
      billPending,
      /* The shell card's figure, and whether one is drawn. */
      budgetStatus,
      flockMemberLocations,
      /* The viewer: kept out of those counts, and the bill card's viewerId,
         own share and Undo test, and the poll card's host test. */
      authUser,
      nudgeForCard ? nudgeForCard.key : null,
      nudgeDismissed,
      positionClock,
      /* So the day labels regroup after midnight. */
      new Date().toDateString(),
      /* Every write a card carries goes against this id. */
      selectedFlockId,
      /* The poll card's Lock falls back to this for the place id. */
      allVenues,
    ]);

    // A venue card is the one message shape the screen draws itself.
    const flockVotesAll = flock.votes || [];

    const handleQuickVote = (venueName, venueType, venuePlaceId) => {
      const existingVote = flockVotesAll.find(v => v.venue === venueName);
      if (existingVote && existingVote.voters.includes('You')) return; // already voted
      updateFlockVotes(selectedFlockId, withMyVoteOn(flockVotesAll, { name: venueName, type: venueType, place_id: venuePlaceId }));
    };

    const handleUnvote = () => updateFlockVotes(selectedFlockId, withoutMyVote(flockVotesAll));

    // Confirm takes the vote row, so the place id is kept: its own, then the chat's venue
    // card, then the pins. One PUT carries the venue and the confirmation, so members get one
    // push.
    const handleConfirmVenue = (row) => {
      const venueName = typeof row === 'string' ? row : row.venue;
      const rowPlaceId = typeof row === 'string' ? null : (row.place_id || null);
      // Two branches of one name are two places: the name decides only where an id is missing.
      const isIt = (v) => (rowPlaceId && v.place_id ? v.place_id === rowPlaceId : v.name === venueName);
      const card = (flock.messages || []).find(m => m.message_type === 'venue_card' && m.venue_data && isIt(m.venue_data))?.venue_data || null;
      const pin = allVenues.find(isIt) || null;
      const placeId = rowPlaceId || card?.place_id || pin?.place_id || null;
      // The place the plan is already at keeps what the plan knows of it. The server tells the
      // two apart the same way (PUT /api/flocks/:id): by place id when both have one, else by name.
      const own = (placeId && flock.venueId ? placeId === flock.venueId : venueName === flock.venue) ? flock : {};
      setShowVotePanel(false);
      // A card as the server stores it carries latitude/longitude (utils/venuePayload.js); lat/lng
      // is only the sender's own copy before it went through.
      return updateFlockVenue(selectedFlockId, {
        name: venueName,
        addr: card?.addr || pin?.addr || pin?.formatted_address || own.venueAddress || '',
        place_id: placeId || own.venueId || null,
        lat: card?.lat ?? card?.latitude ?? pin?.location?.latitude ?? own.venueLat ?? null,
        lng: card?.lng ?? card?.longitude ?? pin?.location?.longitude ?? own.venueLng ?? null,
        photo_url: card?.photo_url || pin?.photo_url || own.venuePhoto || null,
        rating: card?.rating || card?.stars || pin?.stars || pin?.rating || own.venueRating || null,
        price_level: own.venuePriceLevel || null,
        status: 'confirmed',
      });
    };

    const renderCard = (m) => {
      if (m.id === WHO_ROW_ID) {
        const who = m.who;
        if (!who) return null;
        return (
          <WhoIsHereCard
            /* Named only when the group has actually picked one. */
            venueName={who.hasVenue ? (flock.venue && flock.venue !== 'TBD' ? flock.venue : null) : null}
            nearCount={who.near}
            onTheWayCount={who.onTheWay}
            members={who.people}
            travellers={who.travellers}
            onOpenMap={() => {
              leaveChatScreen();
              setVenueDetailReturnTo({ tab: 'chat', screen: 'chatDetail', flockId: selectedFlockId });
              setCurrentTab('explore');
              setCurrentScreen('main');
            }}
          />
        );
      }

      if (m.id === NUDGE_ROW_ID) {
        const nudge = m.nudge;
        if (!nudge) return null;
        return (
          <NudgeRow
            text={nudge.text}
            actionLabel={nudge.actionLabel}
            /* No dismissal: picking a place is what clears the nudge. */
            onAction={() => setShowVotePanel(true)}
            onDismiss={() => dismissNudge(nudge.key)}
          />
        );
      }

      if (m.id === POLL_ROW_ID) {
        const poll = m.poll;
        if (!poll) return null;
        const pollRows = poll.rows || [];
        const voterNames = new Set(pollRows.flatMap((v) => v.voters || []));
        const guestVotes = pollRows.reduce((sum, v) => sum + (v.guestCount || 0), 0);
        const options = [...pollRows]
          .sort((a, b) => voteTotal(b) - voteTotal(a))
          .map((v) => ({
            id: v.place_id || v.venue,
            name: v.venue,
            // A Google place, which is what puts Google's attribution on the
            // card (components/chat/cards/PollCard.js).
            placeId: v.place_id || null,
            voteCount: voteTotal(v),
            voted: (v.voters || []).includes('You'),
            // Only when the row really carries one.
            ...(typeof v.rating === 'number' ? { rating: v.rating } : {}),
            ...(dealsShown && v.deal ? { deal: v.deal } : {}),
          }));
        return (
          <PollCard
            options={options}
            votedCount={voterNames.size + guestVotes}
            memberCount={flock.memberCount ?? (flock.members || []).length}
            isHost={!poll.closed && !!flock.creatorId && String(flock.creatorId) === String(authUser?.id)}
            lockedName={poll.lockedName}
            closed={poll.closed}
            /* Toggle, matching the venue card row on this same screen: a tap on the
               option you already picked takes the vote back. */
            onVote={poll.closed ? undefined : (o) => {
              if (o.voted) handleUnvote();
              else handleQuickVote(o.name, 'Venue', o.id === o.name ? null : o.id);
            }}
            onLock={(o) => handleConfirmVenue({ venue: o.name, place_id: o.id === o.name ? null : o.id })}
            onOpen={poll.closed ? undefined : () => setShowVotePanel(true)}
          />
        );
      }

      if (m.id === BILL_ROW_ID) {
        const bill = m.bill;
        if (!bill) return null;
        const roster = {};
        for (const mem of flock.members || []) {
          if (mem && typeof mem === 'object' && mem.id != null) roster[mem.id] = { avatarUrl: mem.image || undefined };
        }
        // Payerless and estimate are two questions; see billSplitIsEstimate.
        const settlesNothing = bill.hasPayer === false || isQuarantinedBill(bill);
        const myShare = (bill.shares || []).find((s) => String(s.userId) === String(authUser?.id)) || null;
        return (
          <BillCard
            bill={bill}
            viewerId={authUser?.id}
            members={roster}
            estimatedShare={estimatedShare}
            onOpen={() => setShowChatPool(true)}
            /* Not once the plan has ended: POST /ghost-commit refuses a finished plan
               (FLOCK_CLOSED), like every other budget answer. */
            onCommit={isEstimateBill(bill) && !m.closed ? commitEstimatedShare : undefined}
            onSettle={!settlesNothing && myShare && !myShare.settled ? startSettleUp : undefined}
            /* Hidden on a payerless bill too: POST /settle refuses one, so a payment
               taken back there could never be marked paid again. */
            onUndo={!settlesNothing && myShare && myShare.settled && !coveredByCredit(myShare)
              && String(bill.paidBy?.id ?? '') !== String(authUser?.id ?? '')
              ? undoMySettle
              : undefined}
            /* The card draws Remind for the payer alone and only while somebody owes;
               once one has gone out it is not offered again (remindUnpaid has why). */
            onRemind={!settlesNothing && m.remind !== 'sent' ? remindUnpaid : undefined}
            pendingAction={m.pending || (m.remind === 'working' ? 'remind' : null)}
          />
        );
      }
      if (m.message_type === 'venue_card' && m.venue_data) {
        const vc = m.venue_data;
        const voted = !!(m.vote && m.vote.active);
        return (
          <VenueCardRow
            venue={vc}
            actionActive={voted}
            count={m.vote ? m.vote.count : null}
            tables={m.tables || null}
            tableParty={tableParty}
            /* The card has no BASE_URL, so it is handed the path resolver and the placeholder. */
            resolvePhoto={resolveVenuePhoto}
            placeholder={VENUE_PHOTO_PLACEHOLDER}
            onOpen={vc.place_id
              ? () => openVenueDetail(vc.place_id, { name: vc.name, formatted_address: vc.addr || vc.formatted_address, place_id: vc.place_id, rating: vc.stars || vc.rating, ...planDayOf(flock.eventTime) })
              : undefined}
            /* No Vote on a plan that has ended; the count stays as the record.
               The card draws its action only when it is handed one. */
            onAction={m.vote && m.vote.closed ? undefined : () => {
              const current = flock.votes || [];
              const mine = current.find(v => v.venue === vc.name);
              // Already yours: the tap takes the vote back, the way the vote
              // panel's row does.
              if (mine && (mine.voters || []).includes('You')) {
                updateFlockVotes(selectedFlockId, withoutMyVote(current));
                return;
              }
              updateFlockVotes(selectedFlockId, withMyVoteOn(current, vc));
            }}
          />
        );
      }
      return null;
    };

    const lastThreadRow = (flock.messages || [])[(flock.messages || []).length - 1];
    const receiptRowId = lastThreadRow && lastThreadRow.sender === 'You'
      && !lastThreadRow.pending && !lastThreadRow.failed
      ? lastThreadRow.id
      : null;

    const renderStatus = (m) => {
      if (!m || m.sender !== 'You') return null;
      if (m.failed) {
        return (
          <StatusLine
            status="failed"
            onRetry={() => retryFailedMessage(flock.id, originalRow(m))}
            onRemove={() => discardFailedMessage(flock.id, originalRow(m))}
          />
        );
      }
      /* Every row still on the wire says so, not just the last one. */
      /* An unsend this reader tapped, still on the wire: the row is faded (MessageRow)
         and says so until the server answers (App.js handleUnsendFlockMessage). */
      if (m.unsending) return <StatusLine status="unsending" />;
      if (m.pending) return <StatusLine status="sending" />;
      if (m.id !== receiptRowId) return null;
      const { status, openedBy } = flockReceipt(m, flock.readers);
      if (!status) return null;
      return <StatusLine status={status} openedBy={openedBy} />;
    };

    /* Children render after this line, so they call this render's copy. */
    renderCardRef.current = renderCard;
    renderStatusRef.current = renderStatus;

    const scrollbackExhausted = messagesLoading || !!flockAtTop[flock.id] || flock.messages.length < DM_PAGE_SIZE;
    const loadOlderHere = () => loadOlderFlockMessages(flock.id, oldestServerId(flock.messages));

    // The two empty states, and neither can be drawn over a fetch: MessageList
    // takes a loading node and an empty node, and the loading one wins.
    const emptyState = searchActive ? (
      <div style={{ textAlign: 'center', padding: '40px 20px' }}>
        {!flockAtTop[flock.id] && flock.messages.length >= DM_PAGE_SIZE && (
          <div style={{ marginBottom: '14px' }}>
            <button
              className="hit44"
              disabled={olderLoading}
              onClick={loadOlderHere}
              style={{ padding: '8px 14px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: olderLoading ? 'default' : 'pointer', opacity: olderLoading ? 0.6 : 1 }}
            >
              {olderLoading ? 'Loading' : 'Load earlier messages'}
            </button>
          </div>
        )}
        <BirdieStill bird={WARM_BIRD} size={72} style={{ margin: '0 auto 8px' }} />
        {/* "No messages match" is a claim about the whole flock and this only
            read the rows that are loaded. Say which. */}
        <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-tertiary)', fontWeight: '500' }}>
          {(flockAtTop[flock.id] || flock.messages.length < DM_PAGE_SIZE)
            ? `No messages match "${chatSearch}"`
            : `Nothing loaded so far matches "${chatSearch}"`}
        </p>
        {!flockAtTop[flock.id] && flock.messages.length >= DM_PAGE_SIZE && (
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '6px 0 0' }}>
            Load earlier messages above to search further back.
          </p>
        )}
      </div>
    ) : (!messagesLoading && messagesError && flock.messages.length === 0 ? (
      <div role="alert" style={{ textAlign: 'center', padding: '40px 24px 48px' }}>
        <BirdieStill bird={WARM_BIRD} size={96} style={{ margin: '0 auto 10px' }} />
        <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: '0 0 16px' }}>This conversation did not load</p>
        <button className="hit44 glass-btn glass-navy" onClick={reloadFlockMessages} style={{ padding: '10px 16px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
      </div>
    ) : (!messagesLoading && flock.messages.length === 0 ? (
      <div style={{ textAlign: 'center', padding: '40px 24px 48px' }}>
        <BirdieStill bird={WARM_BIRD} size={96} style={{ margin: '0 auto 10px' }} />
        <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>Nothing here yet</p>
        <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: planClosed ? 0 : '0 0 16px', lineHeight: '1.5' }}>
          {planClosed
            ? `${wasCalledOff(flock.status, flock.eventTime) ? 'This plan was called off.' : flock.status === 'cancelled' ? 'This plan is over.' : 'This plan is done.'} You can still send messages here.`
            : <>This is where {flock.name} gets sorted out. Say hi, or put a place on the table for everyone to vote on.</>}
        </p>
        {!planClosed && (
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}>
          <button className="hit44 glass-btn glass-navy" onClick={() => { setShowFlockInviteModal(true); setCopiedInviteUrl(''); setFlockInviteSelected([]); setFlockInviteSearch(''); }} style={{ padding: '10px 16px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
            {Icons.userPlus('white', 14)} Invite friends
          </button>
          <button className="hit44 glass-btn glass-secondary" onClick={() => { setShowVotePanel(true); loadPopularVenues(); }} style={{ padding: '10px 16px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
            {Icons.mapPin(colors.navy, 14)} Suggest a place
          </button>
        </div>
        )}
      </div>
    ) : null));

    const openMessageActions = (m, detail) => {
      setActionsRect(detail && detail.rect ? detail.rect : null);
      setShowReactionPicker(showReactionPicker === m.id ? null : m.id);
    };
    const closeMessageActions = () => { setShowReactionPicker(null); setActionsRect(null); };
    const actionsMessage = showReactionPicker != null
      ? (sourceRowById.get(showReactionPicker) || null)
      : null;
    const actionsAnchor = actionsRect
      ? {
        top: `${Math.max(8, actionsRect.top - 54)}px`,
        left: `${Math.max(8, Math.min(actionsRect.left, (typeof window !== 'undefined' ? window.innerWidth : 390) - 268))}px`,
      }
      : { bottom: 'calc(96px + var(--safe-bottom))', left: '12px' };

    const confirmCancelPlan = async () => {
      if (cancelPlanStep === 'working') return;
      setCancelPlanStep('working');
      let done = false;
      try { done = (await cancelFlockPlan(flock.id)) === true; } catch { done = false; }
      // Closed only once the server has agreed.
      setCancelPlanStep(done ? null : 'confirm');
    };
    /* The route lets only the creator replace the link, and only on an open plan. */
    const makeNewInviteLink = async () => {
      if (newLinkStep === 'working') return;
      setNewLinkStep('working');
      let url = null;
      try {
        url = (await createFlockInviteLink(selectedFlockId, true))?.url || null;
      } catch (err) {
        setNewLinkStep('confirm');
        if (!err?.sessionExpired) showToast(userMessage(err, "Couldn't make a new link. Try again."), 'error');
        return;
      }
      if (!url) {
        setNewLinkStep('confirm');
        showToast("Couldn't make a new link. Try again.", 'error');
        return;
      }
      setNewLinkStep(null);
      // The link Share sends from now on, so the next tap shares the new one.
      inviteLinkRef.current = { flockId: selectedFlockId, url };
      setInviteLinkCopied(false);
      setReplacedLinkUrl(url);
      setCopiedInviteUrl(url);
      showToast('New link made. The old one no longer works.');
    };

    return (
      /* The keyboard's height is spent once, here. */
      <div key="chat-detail-screen-container" ref={edgeBack} className="screen-enter" style={{ display: 'flex', flexDirection: 'column', height: '100%', boxSizing: 'border-box', paddingBottom: keyboard.bottomInset, backgroundColor: 'var(--bg-card-solid)' }}>
        <div style={{ padding: '6px 10px 5px 4px', background: colors.navyBg, flexShrink: 0, boxShadow: '0 2px 10px rgba(0,0,0,0.1)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <button aria-label="Back" className="hit44" onClick={leaveToList} style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', background: 'none', border: 'none', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft('white', 20)}</button>
            <button
              type="button"
              className="hit44"
              aria-label="Open the plan"
              aria-describedby="chat-header-name chat-header-plan-state"
              onClick={() => { leaveChatScreen(); setCurrentScreen('detail'); }}
              style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start', padding: '0 2px', border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left' }}
            >
                <span id="chat-header-name" style={{ maxWidth: '100%', fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontWeight: '600', color: 'white', fontSize: 'var(--t-title)', lineHeight: '1.2', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{flock.name}</span>
                <span id="chat-header-plan-state" style={{ maxWidth: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: '5px', height: '17px', lineHeight: '17px', marginTop: '2px', overflow: 'hidden' }}>
                  {/* Reads the live socket, not a literal. One line high: what does not fit wraps out of
                      sight whole, so a lost connection is said first and "online" last. */}
                  {!isTyping && connectionState !== 'online' && <span style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.55)', fontWeight: '500', whiteSpace: 'nowrap' }}>{connectionState === 'offline' ? 'offline' : 'reconnecting...'}<span aria-hidden="true"> ·</span></span>}
                  {isTyping ? <span style={{ fontSize: 'var(--t-meta)', color: '#86EFAC', fontWeight: '500', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{typingUser} is typing...</span> : <><span style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.55)', fontWeight: '500', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{flock.time && flock.time !== 'TBD' ? flock.time : 'Time still open'} · {flock.status === 'confirmed' ? 'Locked in' : flock.status === 'completed' ? 'Done' : flock.status === 'cancelled' ? (wasCalledOff(flock.status, flock.eventTime) ? 'Called off' : 'Over') : noPlaceYet ? 'No place yet' : 'Still voting'}</span>{connectionState === 'online' && <span style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.55)', fontWeight: '500', display: 'flex', gap: '5px', whiteSpace: 'nowrap' }}><span aria-hidden="true">·</span><span>online</span></span>}</>}
                </span>
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
              {/* billing.js sends null for a money figure it withholds. */}
              {billSplit && (
                <button
                  type="button"
                  className="hit44"
                  aria-label="Open bill split details"
                  /* aria-label hides the figure inside, so it is described separately. */
                  aria-describedby="chat-bill-pill"
                  onClick={() => setShowChatPool(true)}
                  style={{ height: '24px', padding: '0 10px', borderRadius: 'var(--r-pill)', border: '1px solid rgba(255,255,255,0.18)', backgroundColor: billBar.all ? 'rgba(34,197,94,0.22)' : 'rgba(255,255,255,0.12)', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', whiteSpace: 'nowrap', flexShrink: 0 }}
                >
                  <span id="chat-bill-pill">{billPillLabel}</span>
                </button>
              )}

            </div>
            {menuHasSomething && <div style={{ position: 'relative', flexShrink: 0 }}>
              <button aria-label="More options" className="hit44" onClick={() => setShowFlockMenu(!showFlockMenu)} ref={flockMenuButtonRef} aria-expanded={showFlockMenu} style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(255,255,255,0.15)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.moreVertical('white', 16)}</button>
              {showFlockMenu && (
                <div ref={flockMenuRef} style={{ position: 'absolute', top: '38px', right: 0, backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', minWidth: '180px', zIndex: 60, overflow: 'hidden', border: '1px solid var(--border-subtle)' }}>
                  {isCreator && !planClosed && (
                    <button type="button" className="hit44 glass-btn" onClick={() => { setShowFlockMenu(false); setCancelPlanStep('confirm'); }} style={{ width: '100%', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: '10px', border: 'none', boxShadow: 'inset 0 -1px 0 var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--accent-red-text)', textAlign: 'left' }}>
                      {Icons.ban('var(--accent-red-text)', 16)} Cancel plan
                    </button>
                  )}
                  <button className="hit44 glass-btn glass-danger" onClick={() => { setShowFlockMenu(false); setShowLeaveConfirm(true); }} style={{ width: '100%', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: '10px', border: 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)', fontWeight: '600', color: '#EF4444' }}>
                    {Icons.doorOpen('currentColor', 16)} Leave flock
                  </button>
                </div>
              )}
            </div>}
          </div>
        </div>

        {stillInAsked(flock) && (
          <div style={{ padding: '8px 14px', background: colors.navyBg, borderTop: '1px solid rgba(255,255,255,0.12)', flexShrink: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 10px' }}>
            <p style={{ flex: '1 1 auto', minWidth: 0, margin: 0, fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', lineHeight: '1.3' }}>
              {flock.reconfirm.me ? (
                <>
                  <span style={{ display: 'inline-block', whiteSpace: 'nowrap' }}>You're in.</span>
                  {' '}
                  <span style={{ display: 'inline-block', whiteSpace: 'nowrap', color: 'rgba(255,255,255,0.7)' }}>{Number(flock.reconfirm.count) || 0} of {Number(flock.reconfirm.total) || 0} still in.</span>
                </>
              ) : (
                <>
                  <span style={{ display: 'inline-block', whiteSpace: 'nowrap' }}>Still in? {Number(flock.reconfirm.count) || 0} of {Number(flock.reconfirm.total) || 0} have said so.</span>
                  {reconfirmDeadlineLabel(flock.reconfirm.deadline) && (
                    <>
                      {' '}
                      <span style={{ display: 'inline-block', whiteSpace: 'nowrap', color: 'rgba(255,255,255,0.7)' }}>Answer by {reconfirmDeadlineLabel(flock.reconfirm.deadline)}.</span>
                    </>
                  )}
                </>
              )}
            </p>
            {!flock.reconfirm.me && (
              <button type="button" className="hit44" aria-label="I'm still in" disabled={reconfirmPending} aria-disabled={reconfirmPending} onClick={answerStillIn} style={{ marginLeft: 'auto', flexShrink: 0, padding: '4px 10px', borderRadius: 'var(--r-sm)', border: '1px solid rgba(255,255,255,0.3)', background: 'rgba(255,255,255,0.15)', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: reconfirmPending ? 'default' : 'pointer', opacity: reconfirmPending ? 0.6 : 1 }}>I'm still in</button>
            )}
          </div>
        )}

        {menuHasSomething && showFlockMenu && (
          <div onClick={() => setShowFlockMenu(false)} style={{ position: 'absolute', inset: 0, zIndex: 55 }} />
        )}

        {showChatSearch && (
          <div style={{ padding: '8px 14px', backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-default)', flexShrink: 0, animation: 'fadeIn 0.2s ease-out' }}>
            <div style={{ position: 'relative' }}>
              <SearchInputLocal aria-label="Search messages in this flock"
                inputRef={chatSearchRef}
                type="text"
                initialValue={chatSearch}
                onCommit={setChatSearch}
                placeholder="Search this chat"
                style={{ width: '100%', padding: '10px 36px 10px 36px', borderRadius: 'var(--r-xl)', border: `2px solid ${chatSearch ? colors.navy : colors.borderDefault}`, fontSize: 'var(--t-label)', outline: 'none', boxSizing: 'border-box', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)', fontWeight: '500', transition: 'border-color 0.2s' }}
                autoComplete="off"
              />
              <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}>{Icons.search(chatSearch ? colors.navy : colors.textTertiary, 14)}</span>
              <button aria-label="Close search" className="hit44" onClick={() => { setShowChatSearch(false); setChatSearch(''); }} style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>{Icons.x(colors.textTertiary, 16)}</button>
            </div>
            {chatSearch.trim() && (
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '6px 0 0 4px', fontWeight: '500' }}>
                {visibleMessages.length} {visibleMessages.length === 1 ? 'message' : 'messages'} found
              </p>
            )}
          </div>
        )}

        {/* The strip draws nothing without a venue or a vote. */}
        <PinStrip
          model={pinModel}
          onOpen={openPinStrip}
          onChangePlace={pinModel && pinModel.kind === 'venue' && isCreator && !planClosed ? changePinnedPlace : undefined}
        />

        {/* Waits while the keys are up, which leave a short phone room for the messages. */}
        {((flock.memberCount || 1) > 1 || (isCreator && !planClosed)) && notifStatus !== 'granted' && notifStatus !== 'denied'
          && notifStatus !== 'unsupported' && !notifAskDismissed && keyboard.bottomInset === 0 && (
          <NotifyAsk
            line={isCreator && (flock.memberCount || 1) <= 1
              ? "Flock can tell you when someone says they're in."
              : 'Flock can tell you when someone replies here, or this plan changes.'}
            colors={colors}
            onContinue={(e) => {
              confirmClick(e);
              dismissNotifAsk();
              turnOnNotifications('chat_banner', { setNotifStatus, showToast });
            }}
          />
        )}

        <PhotoViewer photo={photo} DialogBehavior={DialogBehavior} />

        {locBannerAsk && (
          /* Same band style as the venue and budget bands. */
          <div style={{ padding: '10px 14px', backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '10px', animation: 'fadeIn 0.3s ease-out' }}>
            <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              {Icons.mapPin(colors.steel, 18)}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.navy, margin: 0 }}>Share your location with the group?</p>
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '1px 0 0' }}>Members can see where everyone is on the map</p>
            </div>
            <button className="hit44 glass-btn glass-primary" onClick={(e) => { confirmClick(e); startSharingLocation(flock.id); }} style={{ padding: '6px 12px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', flexShrink: 0, position: 'relative', overflow: 'hidden' }}>Share</button>
            <button aria-label="Dismiss" className="hit44" onClick={() => { setLocationBannerDismissed(prev => { const next = { ...prev, [flock.id]: flock.eventTime || true }; lsSet('flock_loc_dismissed', JSON.stringify(next)); return next; }); }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px', flexShrink: 0 }}>{Icons.x(colors.textSecondary, 14)}</button>
          </div>
        )}

        {sharingLocationForFlock === flock.id && (
          <div style={{ padding: '8px 14px', backgroundColor: 'var(--nest-hero-bg)', flexShrink: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', margin: 0, flex: 1 }}>Sharing location with {flock.name}</p>
              {sharingHere > 0 && (
                <span style={{ fontSize: 'var(--t-meta)', color: 'var(--nest-hero-meta)', fontWeight: '500' }}>{sharingHere} sharing</span>
              )}
              <button className="hit44" onClick={stopLocationSharing} style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', border: '1px solid rgba(255,255,255,0.3)', background: 'rgba(255,255,255,0.15)', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Stop</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px', marginTop: '6px', minWidth: 0 }}>
              {!myTravel?.intent && (
                <button className="hit44" onClick={() => updateTravel({ intent: 'omw' })} style={travelChipStyle(false)}>On my way</button>
              )}
              {myTravel?.intent === 'omw' && (
                <>
                  {TRAVEL_MODE_CHIPS.map(({ mode, label }) => (
                    <button key={mode} className="hit44" aria-pressed={myTravel.mode === mode} onClick={() => { if (myTravel.mode !== mode) hapticSelection(); updateTravel({ ...myTravel, mode }); }} style={travelChipStyle(myTravel.mode === mode)}>{label}</button>
                  ))}
                  {myTravel.mode === 'drive' && (
                    <span style={{ display: 'flex', alignItems: 'center', gap: '4px', marginLeft: 'auto', flexShrink: 0 }}>
                      <button aria-label="One seat fewer" className="hit44" disabled={mySeats <= 0} onClick={() => updateTravel({ ...myTravel, mode: 'drive', seats: Math.max(0, mySeats - 1) })} style={{ ...travelChipStyle(false), opacity: mySeats <= 0 ? 0.45 : 1 }}>-</button>
                      <span style={{ fontSize: 'var(--t-meta)', color: 'white', fontWeight: '600', whiteSpace: 'nowrap' }}>{mySeats} {mySeats === 1 ? 'seat' : 'seats'}</span>
                      <button aria-label="One seat more" className="hit44" disabled={mySeats >= MAX_SEATS} onClick={() => updateTravel({ ...myTravel, mode: 'drive', seats: Math.min(MAX_SEATS, mySeats + 1) })} style={{ ...travelChipStyle(false), opacity: mySeats >= MAX_SEATS ? 0.45 : 1 }}>+</button>
                    </span>
                  )}
                </>
              )}
              {myTravel?.intent === 'need_ride' && (
                <>
                  <span style={{ fontSize: 'var(--t-meta)', color: 'white', fontWeight: '500', flex: 1, minWidth: 0 }}>Looking for a ride</span>
                  <button className="hit44" onClick={() => updateTravel({ ...myTravel, intent: 'omw' })} style={travelChipStyle(false)}>I'm on my way instead</button>
                </>
              )}
            </div>
          </div>
        )}

        {/* Budget status bar */}
        {flock.budgetEnabled && budgetStatus && (
          <div role="button" tabIndex={0} aria-label="Open group cash pool" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setShowChatPool(true); } }} onClick={() => setShowChatPool(true)} style={{ padding: '8px 14px', backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              {Icons.dollar(colors.steel, 13)}
              {budgetStatus.ceiling ? (
                /* A ceiling only exists here once the budget is settled, so
                   there is no "up to, for now" state left to describe. */
                <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, margin: 0 }}>
                  Group budget: up to
                  <span style={{ color: colors.steel, fontWeight: '700' }}> ${budgetStatus.ceiling}</span>
                  <span style={{ color: 'var(--text-secondary)', fontWeight: '500' }}> per person</span>
                </p>
              ) : (
                /* Three amounts is the floor. */
                <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', margin: 0 }}>
                  {budgetStatus.budgetLocked || planClosed
                    /* A plan that has ended is closed to answers too (/submit refuses
                       it), even with its budget still open. */
                    ? 'Budget closed · no group number to show'
                    : budgetCrowdSize(budgetStatus) > 0 && budgetCrowdSize(budgetStatus) < 3
                      ? (budgetStatus.userSubmitted ? 'You answered · a group number needs three in the chat' : 'A group number needs three in the chat')
                      : budgetShortOfAmounts(budgetStatus) ? 'Everyone answered · a group number needs three amounts from the chat'
                      : `Waiting on amounts · ${budgetStatus.submissionCount || 0} of ${budgetStatus.totalMembers || '?'} answered`}
                </p>
              )}
            </div>
            <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{Icons.chevronRight(colors.textTertiary, 12)}</span>
          </div>
        )}

        {/* The rows and their states are built above and passed in. */}
        {pinnedForBar.length > 0 && (
          <PinnedMessageBar
            pins={pinnedForBar}
            activeIndex={Math.min(pinIndex, pinnedForBar.length - 1)}
            onActiveIndexChange={setPinIndex}
            onJump={(pin) => jumpToMessage(pin.id)}
            onUnpin={(pin) => unpinMessage(flock.id, pin.id)}
          />
        )}

        <MessageList
          /* Stable, so the ref is not detached on every keystroke. */
          registerScroller={keyboard.registerList}
          /* A downward drag at the end of the thread puts the keyboard away. */
          onTouch={keyboard.dismissOnDrag}
          rows={streamRows}
          syntheticIds={SYNTHETIC_ROW_IDS}
          threadKey={`${flock.id}:${tapSeq || 0}`}
          myId={authUser?.id}
          colourFor={stableColourFor}
          renderCard={stableRenderCard}
          renderStatus={stableRenderStatus}
          onLoadOlder={stableLoadOlder}
          atTop={scrollbackExhausted}
          olderLoading={olderLoading}
          onLongPress={stableLongPress}
          onSwipeReply={stableSwipeReply}
          onOpenImage={stableOpenImage}
          onReactionTap={stableReactionTap}
          loadingState={messagesLoading && flock.messages.length === 0
            ? <ChatSkeleton label={`Loading messages in ${flock.name}`} />
            : null}
          emptyState={emptyState}
        />

        {actionsMessage && (
          <>
            <div aria-hidden="true" onClick={closeMessageActions} style={{ position: 'fixed', inset: 0, zIndex: 70 }} />
            <div
              role="group"
              aria-label="Message actions"
              style={{
                position: 'fixed',
                ...actionsAnchor,
                zIndex: 71,
                display: 'flex',
                gap: '4px',
                padding: '6px 10px',
                backgroundColor: 'var(--bg-card-solid)',
                borderRadius: 'var(--r-pill)',
                boxShadow: '0 2px 8px rgba(0,0,0,0.10)',
                animation: 'reactionPop 0.25s ease-out',
              }}
            >
              {reactions.map(r => (
                <button aria-label={`React with ${r}`} className="hit44"
                  key={r}
                  onClick={() => { closeMessageActions(); addReactionToMessage(flock.id, actionsMessage.id, r); }}
                  style={{ background: 'none', border: 'none', fontSize: 'var(--t-title)', cursor: 'pointer', padding: '6px', borderRadius: 'var(--r-sm)', transition: 'transform 0.15s ease, background-color 0.15s ease' }}
                >{r}</button>
              ))}
              {canQuote(actionsMessage) && (
                <button aria-label="Reply" className="hit44" onClick={() => { closeMessageActions(); setFlockReplyingTo(originalRow(actionsMessage)); }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center', borderRadius: 'var(--r-sm)' }} title="Reply">{Icons.reply(colors.navy, 15)}</button>
              )}
              {/* PIN, and only on a row the server has stored, which is the one with an id. */}
              {typeof actionsMessage.id === 'number' && actionsMessage.id <= 2147483647 && (() => {
                const alreadyPinned = (flock.pins || []).some((p) => String(p.id) === String(actionsMessage.id));
                return (
                  <button
                    aria-label={alreadyPinned ? 'Unpin message' : 'Pin message'}
                    className="hit44"
                    onClick={() => {
                      closeMessageActions();
                      if (alreadyPinned) unpinMessage(flock.id, actionsMessage.id);
                      else pinMessage(flock.id, actionsMessage.id);
                    }}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center', borderRadius: 'var(--r-sm)', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '600' }}
                    title={alreadyPinned ? 'Unpin' : 'Pin'}
                  >{alreadyPinned ? 'Unpin' : 'Pin'}</button>
                );
              })()}
              {(actionsMessage.image || actionsMessage.thumb) && (
                <button aria-label="View photo full size" className="hit44" onClick={() => { closeMessageActions(); photo.open(actionsMessage); }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center', borderRadius: 'var(--r-sm)' }} title="View photo">{Icons.eye(colors.textSecondary, 15)}</button>
              )}
              {actionsMessage.sender === 'You' && typeof actionsMessage.id === 'number' && actionsMessage.id <= 2147483647 && !actionsMessage.unsending && (
                <button aria-label="Unsend message" className="hit44" onClick={() => { closeMessageActions(); handleUnsendFlockMessage(flock.id, actionsMessage.id); }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center', borderRadius: 'var(--r-sm)', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '600' }} title="Unsend">Unsend</button>
              )}
              {actionsMessage.sender !== 'You' && (
                <button aria-label="Report" className="hit44" onClick={() => { closeMessageActions(); setModerationTarget({ userId: actionsMessage.senderId, userName: actionsMessage.sender, contentType: 'flock_message', contentId: actionsMessage.id }); }} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center', borderRadius: 'var(--r-sm)', fontSize: 'var(--t-body)', color: 'var(--accent-red-text)' }} title="Report">{Icons.flag('var(--accent-red-text)', 15)}</button>
              )}
            </div>
          </>
        )}



        {/* Image preview bar */}

        <TypingRow name={isTyping && typingUser} />

        <ChatInputBar
          variant="flock"
          /* The server's own limit; see the DM composer. */
          maxLength={MESSAGE_MAX_CHARS}
          /* Without a name the flock branch of the placeholder can never fire,
             and the field announces itself as the bare word "Message". */
          threadName={flock.name}
          registerBar={keyboard.registerBar}
          registerInput={keyboard.registerInput}
          replyTo={flockReplyingTo && { ...flockReplyingTo, preview: messagePreview({ ...flockReplyingTo, hadContent: true }) }}
          onCancelReply={() => setFlockReplyingTo(null)}
          draftStore={draftStoreRef.current}
          onChange={(next) => {
            writeDraft(next);
            setComposerHasRealText(next.trim().length > 0);
            /* App.js's handler is written against a change event. */
            handleChatInputChange({ target: { value: next } });
          }}
          onSend={() => {
            if (showImagePreview && pendingImage) { shareImageToChat(selectedFlockId); return; }
            if (canSendComposerText) sendChatMessage();
          }}
          onCamera={() => openCameraViewfinder('flock')}
          onLibrary={() => chatGalleryInputRef.current?.click()}
          onPlus={() => setPlusOpen(true)}
          pendingImage={showImagePreview ? pendingImage : null}
          onRemoveImage={() => { setPendingImage(null); setShowImagePreview(false); }}
          sharingLocation={sharingLocationForFlock === flock.id}
          onStopSharingLocation={stopLocationSharing}
        />
        <input ref={chatGalleryInputRef} type="file" accept="image/*" onChange={handleChatImageSelect} style={{ display: 'none' }} />

        {/* Check in has no handler on this screen, so its tile is absent. */}
        <ComposerPlusSheet
          open={plusOpen}
          onClose={() => setPlusOpen(false)}
          chatName={flock.name}
          DialogBehavior={DialogBehavior}
          onPickPhoto={() => { setPlusOpen(false); chatGalleryInputRef.current?.click(); }}
          onTakePhoto={() => { setPlusOpen(false); openCameraViewfinder('flock'); }}
          onShareLocation={sharingLocationForFlock === flock.id ? undefined : () => {
            if (!readyToShare()) return;
            startSharingLocation(flock.id);
          }}
          onOnMyWay={sharingLocationForFlock === flock.id ? undefined : () => {
            if (!readyToShare()) return;
            startSharingLocation(flock.id, { intent: 'omw' });
          }}
          onNeedRide={sharingLocationForFlock === flock.id ? undefined : () => {
            if (!readyToShare()) return;
            startSharingLocation(flock.id, { intent: 'need_ride' });
          }}
          onOpenVote={voteClosed ? undefined : () => { setPlusOpen(false); setShowVotePanel(true); loadPopularVenues(); }}
          onSplitBill={() => { setPlusOpen(false); setShowChatPool(true); setShowCreateBill(billFormOffered); }}
          onAskBirdie={() => { setPlusOpen(false); openBirdie(); }}
          /* The budget opens on the budget, never on a bill form left up. */
          onCashPool={flock.budgetEnabled ? () => { setPlusOpen(false); setShowCreateBill(false); setShowChatPool(true); } : undefined}
          onInviteFriends={planClosed ? undefined : () => {
            setPlusOpen(false);
            setShowFlockInviteModal(true);
            setCopiedInviteUrl('');
            setFlockInviteSelected([]);
            setFlockInviteSearch('');
          }}
          onSearchMessages={() => { setPlusOpen(false); setShowChatSearch(!showChatSearch); }}
        />



        {showChatPool && (() => {
          const isCreator = flock.creatorId && String(flock.creatorId) === String(authUser?.id);
          const hasBudget = flock.budgetEnabled;
          const ctx = budgetStatus?.budgetContext || flock.budgetContext || 'dinner';
          const presets = ctx?.includes('movie') || ctx?.includes('film') ? [15, 25, 35, 50]
            : ctx?.includes('drink') || ctx?.includes('bar') ? [15, 30, 50, 75]
            : ctx?.includes('bowling') || ctx?.includes('activity') || ctx?.includes('arcade') ? [10, 20, 30, 50]
            : ctx?.includes('concert') ? [30, 50, 75, 100]
            : [20, 40, 60, 80];
          const userSubmitted = budgetStatus?.userSubmitted;

          /* `kb-lift` because the money fields have Submit under them. */
          return (
            <div className="modal-backdrop kb-lift" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 50 }}>
            <DialogBehavior onClose={() => { setShowChatPool(false); setShowCreateBill(false); }} label={showCreateBill || !hasBudget ? 'Split the bill' : 'Group budget'} />
              <div ref={poolSheetDrag.sheetRef} className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '85%', overflowY: 'auto' }}>
                <div className="sheet-grab" {...poolSheetDrag.handleProps} style={{ margin: '-20px -20px 0', padding: '12px 20px 0' }}>
                <div aria-hidden="true" style={{ width: '40px', height: '4px', backgroundColor: 'var(--pill-bg)', borderRadius: '2px', margin: '0 auto 12px' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                  {/* An open form wins the title. */}
                  <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>{showCreateBill || !hasBudget ? 'Split the bill' : 'Group budget'}</h2>
                  <button aria-label="Close" className="hit44" onClick={() => { setShowChatPool(false); setShowCreateBill(false); }} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 18)}</button>
                </div>
                </div>

                {hasBudget && !budgetStatus?.budgetLocked && !userSubmitted && !showCreateBill && !planClosed && (
                  <div>
                    <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>{budgetQuestionFor(flock.eventTime) || "What's your budget tonight?"}</p>
                    {ctx && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 14px' }}>For {ctx}</p>}
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
                      {presets.map(p => (
                        <button key={p} className="hit44 glass-btn glass-secondary" aria-pressed={budgetAmount === p} onClick={() => { setBudgetAmount(p); setBudgetCustom(''); }}
                          style={{ flex: 1, padding: '12px 4px', borderRadius: 'var(--r-md)', border: budgetAmount === p ? `2px solid ${colors.steel}` : '1.5px solid var(--border-color)', backgroundColor: budgetAmount === p ? `${colors.steel}12` : 'var(--bg-card-solid)', fontSize: 'var(--t-body)', fontWeight: '600', color: budgetAmount === p ? colors.steel : colors.navy, cursor: 'pointer' }}>
                          ${p}{p === presets[presets.length - 1] ? '+' : ''}
                        </button>
                      ))}
                    </div>
                    <div data-kb-keep="">
                    <div style={{ marginBottom: '14px' }}>
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 6px' }}>Or enter a custom amount</p>
                      <div style={{ position: 'relative' }}>
                        <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy }}>$</span>
                        {/* inputMode decimal: iOS gives a keypad instead of the full
                            keyboard's number row. */}
                        <SearchInputLocal aria-label="Amount" type="number" inputMode="decimal" initialValue={budgetCustom} onCommit={(v) => { setBudgetCustom(v); setBudgetAmount(null); }} placeholder="0" style={{ ...styles.input, paddingLeft: '28px', fontSize: 'var(--t-body)', fontWeight: '600' }} />
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', marginBottom: '16px' }}>
                      <span style={{ flexShrink: 0, display: 'flex', paddingTop: '2px' }}>{Icons.lock(colors.textTertiary, 12)}</span>
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: 0, lineHeight: 1.5 }}>
                        This is anonymous. No one sees your answer. One group number appears after everyone has answered, and only if at least three people in the group chat shared an amount. Guest answers from the link go into the number but do not count toward the three. It is rounded down to a range, and it does not change after that.
                      </p>
                    </div>
                    <button className="hit44 glass-btn glass-primary" disabled={budgetSubmitting || !!budgetBusy} onClick={async () => {
                      const amt = budgetCustom ? parseFloat(budgetCustom) : budgetAmount;
                      if (!amt || amt <= 0) { showToast('Select or enter an amount', 'error'); return; }
                      const hold = takeHold(budgetPendingRef, setBudgetPending, 'submit');
                      if (!hold) return;
                      setBudgetSubmitting(true);
                      try {
                        const data = await submitBudget(selectedFlockId, { amount: amt, skipped: false });
                        if (chatStillOn(selectedFlockId)) {
                          setBudgetStatus(prev => ({ ...mergeBudgetUpdate(prev, data), userSubmitted: true, userAmount: amt, userSkipped: false }));
                          setShowChatPool(false);
                        }
                        // Answered, so the Nest stops asking (lib/nestAsks.js),
                        // now rather than on the next list read.
                        setFlocks(prev => prev.map(f => f.id === selectedFlockId ? { ...f, iBudgetOpen: false, ...(data.ceiling ? { budgetCeiling: data.ceiling } : {}) } : f));
                        hapticSuccess();
                        showToast('Budget submitted');
                      } catch (err) {
                        showToast(userMessage(err, 'Could not submit your budget. Try again.'), 'error');
                      } finally {
                        setBudgetSubmitting(false);
                        dropHold(budgetPendingRef, setBudgetPending, hold);
                      }
                    }} style={{ ...styles.gradientButton, padding: '14px', opacity: budgetSubmitting || budgetBusy ? 0.5 : 1 }}>
                      {budgetBusy === 'submit' ? 'Submitting...' : 'Submit'}
                    </button>
                    <button disabled={budgetSubmitting || !!budgetBusy} onClick={async () => {
                      const hold = takeHold(budgetPendingRef, setBudgetPending, 'skip');
                      if (!hold) return;
                      setBudgetSubmitting(true);
                      try {
                        const data = await submitBudget(selectedFlockId, { amount: 0, skipped: true });
                        if (chatStillOn(selectedFlockId)) {
                          setBudgetStatus(prev => ({ ...mergeBudgetUpdate(prev, data), userSubmitted: true, userSkipped: true, userAmount: null }));
                          setShowChatPool(false);
                        }
                        // A skip is an answer, so the Nest stops asking too.
                        setFlocks(prev => prev.map(f => f.id === selectedFlockId ? { ...f, iBudgetOpen: false } : f));
                        showToast('Skipped. You will not count toward the group number.');
                      } catch (err) {
                        showToast(userMessage(err, 'Could not skip. Try again.'), 'error');
                      } finally {
                        setBudgetSubmitting(false);
                        dropHold(budgetPendingRef, setBudgetPending, hold);
                      }
                    }} className="hit44 glass-btn glass-secondary" style={{ width: '100%', padding: '12px', marginTop: '8px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: budgetSubmitting || budgetBusy ? 'default' : 'pointer', opacity: budgetSubmitting || budgetBusy ? 0.6 : 1 }}>
                      {budgetBusy === 'skip' ? 'Skipping...' : 'Skip, any budget works'}
                    </button>
                    </div>
                  </div>
                )}

                {/* Budget Status */}
                {hasBudget && (userSubmitted || budgetStatus?.budgetLocked || planClosed) && !showCreateBill && (
                  <div>
                    {budgetStatus?.ceiling ? (
                      <div style={{ padding: '14px', borderRadius: 'var(--r-md)', backgroundColor: `${colors.steel}10`, border: `1px solid ${colors.steel}30`, marginBottom: '14px' }}>
                        <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.steel, margin: 0 }}>
                          Group budget: up to ${budgetStatus.ceiling} per person
                        </p>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '4px 0 0' }}>{budgetStatus.submissionCount} of {budgetStatus.totalMembers} answered</p>
                      </div>
                    ) : budgetStatus?.budgetLocked ? (
                      /* Say what is true rather than leave a screen reading "waiting"
                         when answers are closed. */
                      <div style={{ padding: '14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-primary)', marginBottom: '14px' }}>
                        <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>The group number is not being shown</p>
                      </div>
                    ) : planClosed ? (
                      <div style={{ padding: '14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-primary)', marginBottom: '14px' }}>
                        <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>Budget answers are closed</p>
                      </div>
                    ) : (
                      <div style={{ padding: '14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-primary)', marginBottom: '14px' }}>
                        {budgetCrowdSize(budgetStatus) > 0 && budgetCrowdSize(budgetStatus) < 3 ? (
                          <>
                            <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>No group number yet</p>
                            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '4px 0 0', lineHeight: 1.5 }}>
                              It takes three amounts from people in the group chat before Flock can show one, because with fewer than that the number would give away what somebody answered. There {budgetCrowdSize(budgetStatus) === 1 ? 'is' : 'are'} {budgetCrowdSize(budgetStatus)} of you in the chat.{(Number(budgetStatus?.totalMembers) || 0) > budgetCrowdSize(budgetStatus) ? ' Guest answers from the link do not count toward the three.' : ''} {budgetCrowdSize(budgetStatus) === 1 ? 'Invite two more people to join' : 'Invite one more person to join'}, or just talk about it.
                            </p>
                          </>
                        ) : budgetShortOfAmounts(budgetStatus) ? (
                          <>
                            <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>No group number yet</p>
                            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '4px 0 0', lineHeight: 1.5 }}>
                              Everyone has answered, but it takes three amounts from people in the chat. Anyone who skipped can still set one.
                            </p>
                          </>
                        ) : (
                          <>
                            <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>Waiting on more answers</p>
                            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '4px 0 0' }}>
                              {budgetStatus?.submissionCount || 0} of {budgetStatus?.totalMembers || '?'} have answered
                            </p>
                          </>
                        )}
                      </div>
                    )}
                    {!planClosed && !budgetStatus?.budgetLocked && budgetStatus?.userAmount != null && (
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', marginBottom: '12px' }}>Your budget: ${budgetStatus.userAmount} · <button className="hit44" onClick={() => { setBudgetAmount(budgetStatus.userAmount); setBudgetCustom(''); setBudgetStatus(prev => ({ ...prev, userSubmitted: false })); }} style={{ background: 'none', border: 'none', color: colors.steel, fontWeight: '600', cursor: 'pointer', padding: 0, fontSize: 'var(--t-meta)' }}>Change</button></p>
                    )}
                    {!planClosed && !budgetStatus?.budgetLocked && budgetStatus?.userAmount == null && budgetStatus?.userSubmitted && (
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', marginBottom: '12px' }}>You skipped, so any budget works for you. · <button className="hit44" onClick={() => { setBudgetAmount(null); setBudgetCustom(''); setBudgetStatus(prev => ({ ...prev, userSubmitted: false })); }} style={{ background: 'none', border: 'none', color: colors.steel, fontWeight: '600', cursor: 'pointer', padding: 0, fontSize: 'var(--t-meta)' }}>Set an amount</button></p>
                    )}
                    {isCreator && !budgetStatus?.budgetLocked && (budgetStatus?.isReady || !planClosed) && (
                      <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
                        {budgetStatus?.isReady && (
                          <button className="hit44 glass-btn glass-primary" disabled={!!budgetBusy} onClick={async () => {
                            const hold = takeHold(budgetPendingRef, setBudgetPending, 'lock');
                            if (!hold) return;
                            try {
                              const d = await lockBudget(selectedFlockId);
                              if (chatStillOn(selectedFlockId)) setBudgetStatus(prev => ({ ...prev, budgetLocked: true, ceiling: d?.ceiling ?? prev?.ceiling }));
                              showToast('Budget locked');
                            } catch (err) {
                              showToast(userMessage(err, 'Could not lock the budget. Try again.'), 'error');
                            } finally {
                              dropHold(budgetPendingRef, setBudgetPending, hold);
                            }
                          }} style={{ flex: 1, padding: '10px', borderRadius: 'var(--r-sm)', border: `1.5px solid ${colors.navy}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: budgetBusy ? 'default' : 'pointer', opacity: budgetBusy ? 0.6 : 1 }}>{budgetBusy === 'lock' ? 'Locking...' : 'Lock budget'}</button>
                        )}
                        {!planClosed && (
                          <button className="hit44 glass-btn glass-secondary" disabled={!!budgetBusy} onClick={async () => {
                            const hold = takeHold(budgetPendingRef, setBudgetPending, 'remind');
                            if (!hold) return;
                            try {
                              const d = await sendBudgetReminder(selectedFlockId);
                              showToast(d.reminded > 0 ? `Reminded ${d.reminded} member${d.reminded !== 1 ? 's' : ''}` : 'Nobody left to remind');
                            } catch (err) {
                              if (err?.status === 429) showToast(userMessage(err, 'A reminder already went out a few minutes ago.'));
                              else showToast(userMessage(err, 'Could not send the reminder. Try again.'), 'error');
                            } finally {
                              dropHold(budgetPendingRef, setBudgetPending, hold);
                            }
                          }} style={{ flex: 1, padding: '10px', borderRadius: 'var(--r-sm)', border: `1.5px solid var(--border-color)`, backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: budgetBusy ? 'default' : 'pointer', opacity: budgetBusy ? 0.6 : 1 }}>{budgetBusy === 'remind' ? 'Sending...' : 'Send reminder'}</button>
                        )}
                      </div>
                    )}
                    {/* The creator can start over: every answer goes and the next number
                        is a first publication (routes/budget.js POST /reset). */}
                    {isCreator && budgetStatus?.budgetLocked && !showCreateBill && !planClosed && (
                      <div style={{ marginBottom: '12px' }}>
                        <button
                          className="hit44"
                          onClick={async () => {
                            if (!budgetResetArmed) { setBudgetResetArmed(true); return; }
                            setBudgetResetArmed(false);
                            try {
                              await resetBudget(selectedFlockId);
                              if (chatStillOn(selectedFlockId)) setBudgetStatus(prev => ({ ...prev, budgetLocked: false, ceiling: null, submissionCount: 0, isReady: false, skipCount: null, userSubmitted: false, userAmount: null, userSkipped: false }));
                              showToast('Budget cleared. Everyone can answer again.');
                            } catch (err) { showToast(userMessage(err, "The budget didn't clear. Try again."), 'error'); }
                          }}
                          style={{ background: 'none', border: 'none', padding: 0, color: budgetResetArmed ? 'var(--accent-red-text)' : 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', textDecoration: 'underline' }}
                        >
                          {budgetResetArmed ? 'Tap again to clear every answer' : 'Start the budget over'}
                        </button>
                        {budgetResetArmed && (
                          <button
                            className="hit44"
                            onClick={() => setBudgetResetArmed(false)}
                            style={{ background: 'none', border: 'none', padding: '0 0 0 14px', color: 'var(--text-tertiary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}
                          >
                            Keep it
                          </button>
                        )}
                      </div>
                    )}
                    {/* The same rule as the composer tile (billFormOffered), so the two
                        ways into the form cannot disagree. */}
                    {billFormOffered && (
                      /* A payerless bill is drawn right under the button; with none it ends the sheet. */
                      <button className="hit44 glass-btn glass-primary" onClick={() => setShowCreateBill(true)} style={{ ...styles.gradientButton, padding: '14px', marginBottom: billSplit ? '14px' : 0 }}>Split the bill</button>
                    )}
                  </div>
                )}

                {moneyError && !showCreateBill && (
                  <div role="alert" style={{ padding: '16px', textAlign: 'center', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)' }}>
                    <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 12px', fontWeight: '500' }}>{moneyError}</p>
                    <button className="hit44 glass-btn glass-navy" onClick={reloadMoneyState} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
                  </div>
                )}
                {!moneyError && !hasBudget && !showCreateBill && (!billSplit || billSplitIsShell) && (
                  <div>
                    <button className="hit44 glass-btn glass-primary" onClick={() => setShowCreateBill(true)} style={{ ...styles.gradientButton, padding: '14px', marginBottom: billSplit ? '14px' : 0 }}>Split the bill</button>
                  </div>
                )}

                {billFormOpen && (
                  <div>
                    <div style={{ marginBottom: '14px' }}>
                      <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px' }}>Who paid?</label>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        {[...(billChanging && !iPaidBill ? [{ id: billSplit.paidBy.id, name: billSplit.paidBy.name || 'A member' }] : [{ id: authUser?.id, name: 'Me' }]), ...(/* A bill nobody has paid can name somebody else as the payer only when the plan's creator posts it; for anybody else the server refuses, so they are offered themselves. */ canNamePayer ? (flock.members || []) : []).filter(m => typeof m === 'object' && m.id && String(m.id) !== String(authUser?.id) && (!m.status || m.status === 'accepted')).map(m => ({ id: m.id, name: m.name || m }))].map(m => (
                          <button key={m.id || m.name} className="hit44 glass-btn glass-secondary" aria-pressed={(billPaidBy || authUser?.id) === m.id} onClick={() => setBillPaidBy(m.id || authUser?.id)}
                            style={{ padding: '8px 14px', borderRadius: 'var(--r-pill)', border: (billPaidBy || authUser?.id) === m.id ? `2px solid ${colors.steel}` : '1.5px solid var(--border-color)', backgroundColor: (billPaidBy || authUser?.id) === m.id ? `${colors.steel}12` : 'var(--bg-card-solid)', fontSize: 'var(--t-meta)', fontWeight: '600', color: (billPaidBy || authUser?.id) === m.id ? colors.steel : colors.navy, cursor: 'pointer' }}>
                            {m.name}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div style={{ marginBottom: '14px' }}>
                      <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px' }}>What was the bill before tip?</label>
                      <div style={{ position: 'relative' }}>
                        <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy }}>$</span>
                        <SearchInputLocal aria-label="Bill before tip" type="number" inputMode="decimal" initialValue={billTotal} onCommit={setBillTotal} placeholder="0.00" style={{ ...styles.input, paddingLeft: '28px', fontSize: 'var(--t-body)', fontWeight: '600' }} />
                      </div>
                    </div>
                    <div style={{ marginBottom: '14px' }}>
                      <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px' }}>Add tip?</label>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        {[0, 15, 18, 20, 25].map(t => (
                          <button key={t} className="hit44 glass-btn glass-secondary" aria-pressed={billTip === t} onClick={() => setBillTip(t)}
                            style={{ flex: 1, padding: '8px 2px', borderRadius: 'var(--r-sm)', border: billTip === t ? `2px solid ${colors.steel}` : '1.5px solid var(--border-color)', backgroundColor: billTip === t ? `${colors.steel}12` : 'var(--bg-card-solid)', fontSize: 'var(--t-meta)', fontWeight: '600', color: billTip === t ? colors.steel : colors.navy, cursor: 'pointer' }}>
                            {t === 0 ? 'None' : `${t}%`}
                          </button>
                        ))}
                      </div>
                    </div>
                    {billTotal && parseFloat(billTotal) > 0 && (
                      <div style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-primary)', marginBottom: '14px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>Subtotal</span>
                          <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>${parseFloat(billTotal).toFixed(2)}</span>
                        </div>
                        {billTip > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>Tip ({billTip}%)</span>
                          <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>${(parseFloat(billTotal) * billTip / 100).toFixed(2)}</span>
                        </div>}
                        <div style={{ height: '1px', backgroundColor: 'var(--divider)', margin: '6px 0' }} />
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>Total</span>
                          <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.steel }}>${(parseFloat(billTotal) * (1 + billTip / 100)).toFixed(2)}</span>
                        </div>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '6px 0 0', textAlign: 'center' }}>{!guestsGoing ? 'Equal split' : billPeople === 1 ? 'You are the only one in the app' : `Split between the ${billPeople} people in the app`} · ~${(parseFloat(billTotal) * (1 + billTip / 100) / billPeople).toFixed(2)} {guestsGoing && billPeople === 1 ? 'for you' : 'each'}</p>
                      </div>
                    )}
                    <button className="hit44 glass-btn glass-primary" disabled={billCreating || !billTotal || parseFloat(billTotal) <= 0} onClick={async () => {
                      if (billCreatingRef.current === selectedFlockId) return;
                      billCreatingRef.current = selectedFlockId;
                      setBillCreatingFor(selectedFlockId);
                      try {
                        const data = await createBillSplit(selectedFlockId, {
                          totalAmount: parseFloat(billTotal),
                          tipPercent: billTip,
                          splitType: 'equal',
                          paidBy: billPaidBy || authUser?.id,
                        });
                        if (chatStillOn(selectedFlockId)) {
                          setBillSplit(data.bill);
                          setShowCreateBill(false);
                          // The form is done with: the next bill starts empty.
                          setBillTotal('');
                          setBillPaidBy(null);
                          setBillTip(18);
                        }
                        showToast(billChanging ? 'Bill changed' : 'Bill split created');
                      } catch (err) {
                        if (err?.status === 403) {
                          try {
                            const fresh = await getBillSplit(selectedFlockId);
                            if (fresh?.bill && chatStillOn(selectedFlockId)) { setBillSplit(fresh.bill); if (fresh.bill.hasPayer !== false) setShowCreateBill(false); }
                          } catch { /* the toast below still says what the server said */ }
                        }
                        showToast(userMessage(err, "That bill didn't save. Try again."), 'error');
                      } finally {
                        if (billCreatingRef.current === selectedFlockId) {
                          billCreatingRef.current = null;
                          setBillCreatingFor(null);
                        }
                      }
                    }} style={{ ...styles.gradientButton, padding: '14px', opacity: (billCreating || !billTotal || parseFloat(billTotal) <= 0) ? 0.4 : 1 }}>
                      {billChanging ? (billCreating ? 'Saving...' : 'Save the bill') : (billCreating ? 'Creating...' : 'Create split')}
                    </button>
                  </div>
                )}

                {/* Not while the form above is open over the same shell, or
                    the sheet shows an estimate and the real total at once. */}
                {billSplit && !billFormOpen && (
                  <div>
                    <div style={{ padding: '14px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-primary)', marginBottom: '14px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                        {/* A real bill's total can be withheld from a viewer with a share
                            hidden from them, and says so in its own words. */}
                        <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>{billSplitIsEstimate
                          ? (shellFigure != null ? `Estimated share: $${shellFigure.toFixed(2)} each` : `Estimated share · ${HIDDEN_FIGURE}`)
                          : (typeof billSplit.totalWithTip === 'number' ? `Total: $${billSplit.totalWithTip.toFixed(2)}` : `Total · ${HIDDEN_TOTAL}`)}</span>
                        {billSplit.tipPercent > 0 && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{typeof billSplit.totalAmount === 'number' ? `$${billSplit.totalAmount.toFixed(2)} + ${billSplit.tipPercent}% tip` : `includes ${billSplit.tipPercent}% tip`}</span>}
                      </div>
                      {/* A posted bill whose payer has left is not an estimate, and a
                          quarantined one already reads "not shown". */}
                      {!billSplitQuarantined && (
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 10px' }}>
                          {billSplitIsEstimate
                            ? 'Nobody has paid yet'
                            : (billSplit.hasPayer === false
                              ? `Paid by someone who has deleted their account${billSplit.lockedByPayments ? '. Somebody has already paid them back, so nobody else can take this bill over.' : ''}`
                              : `Paid by ${billSplit.paidBy?.name || 'a member'}`)}
                        </p>
                      )}
                      <div style={{ borderTop: '1px solid var(--divider)', paddingTop: '8px' }}>
                        {(billSplit.shares || []).map(s => (
                          <div key={s.userId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>{s.name}</span>
                              {/* The night-of answer, beside the name, while the window
                                  is open. */}
                              {stillInAsked(flock) && (flock.members || []).some((mm) => mm && String(mm.id) === String(s.userId) && mm.reconfirmed) && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)' }}>{Icons.check('currentColor', 12)} still in</span>
                              )}
                              {s.committed && !s.settled && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.amberText, backgroundColor: `${colors.amber}20`, padding: '1px 6px', borderRadius: '4px' }}>Promised</span>}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>{shareFigure(s, billSplitIsEstimate ? HIDDEN_FIGURE : HIDDEN_TOTAL)}</span>
                              {s.settled ? (
                                <span style={{ color: 'var(--accent-green-text)', fontSize: 'var(--t-body)' }}>{Icons.check('var(--accent-green-text)', 16)}<span className="sr-only">Paid</span></span>
                              ) : (
                                /* A posted bill whose payer has gone keeps its figures
                                   but has nobody here to owe either. */
                                billSplit.hasPayer !== false && typeof s.amount === 'number' && !(Number(s.paidAmount) > 0) && (
                                  <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>Owes</span>
                                )
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    {!billSplitQuarantined && billSplit.hasPayer !== false
                      && String(billSplit.paidBy?.id ?? '') === String(authUser?.id ?? '')
                      && billBar.total - billBar.settled > 0 && (() => {
                      const waiting = billBar.total - billBar.settled;
                      const one = waiting === 1 ? owingFirstName(billSplit) : '';
                      const remindState = billRemind[selectedFlockId];
                      if (remindState === 'sent') {
                        return (
                          <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', textAlign: 'center', margin: '0 0 8px' }}>
                            Reminder sent. You can send one an hour.
                          </p>
                        );
                      }
                      return (
                        <button className="hit44 glass-btn glass-secondary" disabled={remindState === 'working'} onClick={remindUnpaid} style={{ width: '100%', padding: '12px', marginBottom: '8px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: remindState === 'working' ? 'wait' : 'pointer', opacity: remindState === 'working' ? 0.6 : 1 }}>
                          {remindState === 'working'
                            ? 'Sending the reminder…'
                            : (waiting === 1 ? (one ? `Remind ${one}` : "Remind the one who hasn't paid") : `Remind the ${waiting} who haven't paid`)}
                        </button>
                      );
                    })()}
                    {!billSplitQuarantined && billSplit.hasPayer !== false && billSplit.shares?.find(s => String(s.userId) === String(authUser?.id) && !s.settled) && (
                      /* The same call the bill card in the stream makes. */
                      <button className="hit44 glass-btn glass-primary" disabled={!!billBusy} onClick={startSettleUp} style={{ ...styles.gradientButton, padding: '14px', marginBottom: '8px', opacity: billBusy ? 0.6 : 1 }}>
                        Settle Up{settleUpFigure(billSplit, authUser?.id)}
                      </button>
                    )}
                    {!billSplitQuarantined && billSplit.hasPayer !== false && billSplit.shares?.find(s => String(s.userId) === String(authUser?.id) && !s.settled) && (
                      <button className="hit44 glass-btn glass-secondary" disabled={!!billBusy} onClick={async () => {
                        const hold = takeHold(billPendingRef, setBillPending, 'paid');
                        if (!hold) return;
                        const before = myShareNow();
                        const paid = { settled: true, outstanding: 0 };
                        setMyShare(paid);
                        try {
                          const settled = await settleShare(selectedFlockId);
                          setMyShare(paid, tallyOf(settled));
                          // Paid, so the Nest stops saying you owe.
                          setFlocks(prev => prev.map(f => f.id === selectedFlockId ? { ...f, iOwe: false } : f));
                          showToast('Marked as settled');
                        } catch (err) {
                          setMyShare(before);
                          showToast(userMessage(err, 'Could not mark your share paid. Try again.'), 'error');
                        } finally {
                          dropHold(billPendingRef, setBillPending, hold);
                        }
                      }} style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', opacity: billBusy ? 0.6 : 1 }}>
                        Mark as Paid (cash or other)
                      </button>
                    )}
                    {billSplit.shares?.find(s => String(s.userId) === String(authUser?.id) && s.settled && !coveredByCredit(s))
                      && String(billSplit.paidBy?.id ?? '') !== String(authUser?.id ?? '') && billSplit.hasPayer !== false && (
                      <button className="hit44 glass-btn glass-secondary" disabled={!!billBusy} onClick={undoMySettle} style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: 'transparent', color: 'var(--text-tertiary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', opacity: billBusy ? 0.6 : 1 }}>
                        That was a mistake, I have not paid
                      </button>
                    )}
                    {billCanChange && (
                      <button className="hit44 glass-btn glass-secondary" onClick={changeBill} style={{ width: '100%', padding: '10px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                        Change the bill
                      </button>
                    )}
                    {billBar.all && (
                      <div style={{ textAlign: 'center', padding: '12px' }}>
                        <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--accent-green-text)', margin: 0 }}>All settled up</p>
                      </div>
                    )}
                  </div>
                )}
                <div ref={poolRoomRef} aria-hidden="true" />
              </div>
            </div>
          );
        })()}

        {/* Vote Panel */}
        {showVotePanel && (() => {
          const flockVotes = flockVotesAll;
          const myVote = flockVotes.find(v => v.voters.includes('You'))?.venue || null;
          // Guests vote from the invite link and stay anonymous, so they add to
          // the totals without adding a name.
          const totalVoters = new Set(flockVotes.flatMap(v => v.voters)).size
            + flockVotes.reduce((sum, v) => sum + (v.guestCount || 0), 0);
          const isCreator = flock.creatorId && String(flock.creatorId) === String(authUser?.id);
          const planLocked = flock.status === 'confirmed' || flock.status === 'completed';

          // The plan's own place is on the list whether or not anyone has voted for it.
          const assignedVenue = flock.venue && flock.venue !== 'TBD' ? flock.venue : null;
          const votesWithAssigned = withPlansPlace(flockVotes, flock.venue, flock.venueId, { alone: true });
          const isPlansPlace = (v) => samePlace(v.venue, assignedVenue, v.place_id, flock.venueId);

          const sortedVotes = [...votesWithAssigned].sort((a, b) => {
            if (isPlansPlace(a) && !isPlansPlace(b)) return -1;
            if (isPlansPlace(b) && !isPlansPlace(a)) return 1;
            return voteTotal(b) - voteTotal(a);
          });

          const budgetMaxPrice = budgetStatus?.isReady && budgetStatus?.ceiling ? getMaxPriceLevel(budgetStatus.ceiling) : 4;
          const suggestedVenues = planLocked ? [] : popularVenues.filter(v => !votesWithAssigned.some(fv => samePlace(fv.venue, v.name, fv.place_id, v.place_id))).filter(v => !v.price_level || v.price_level <= budgetMaxPrice).slice(0, 8);

          return (
            <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 50 }}>
            <DialogBehavior onClose={() => setShowVotePanel(false)} label="Vote on a venue" />
              {/* SAFE-AREA rule 1: the last venue row sat in the home
                  indicator strip under a flat 20px. */}
              <div ref={voteSheetDrag.sheetRef} className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '80%', overflowY: 'auto' }}>
                <div className="sheet-grab" {...voteSheetDrag.handleProps} style={{ margin: '-20px -20px 0', padding: '12px 20px 0' }}>
                <div aria-hidden="true" style={{ width: '40px', height: '4px', backgroundColor: 'var(--pill-bg)', borderRadius: '2px', margin: '0 auto 12px' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                  <div>
                    <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>{Icons.vote(colors.navy, 20)} {planLocked ? 'The vote' : 'Vote for a venue'}</h2>
                    {/* An unread tally would count "0 votes cast" over votes that exist. */}
                    {votesLoading && flockVotes.length === 0 ? (
                      <SkeletonBar width={120} height={11} style={{ margin: '5px 0 2px' }} />
                    ) : (
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>{planLocked && flock.venue ? `Locked in at ${flock.venue}` : <>{totalVoters} vote{totalVoters !== 1 ? 's' : ''} cast{myVote ? ` · You voted for ${myVote}` : ''}</>}</p>
                    )}
                  </div>
                  <button aria-label="Close" className="hit44" onClick={() => setShowVotePanel(false)} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 18)}</button>
                </div>
                </div>

                {sortedVotes.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
                    {sortedVotes.map((v, idx) => {
                      const isAssigned = isPlansPlace(v);
                      const isMyVote = v.voters.includes('You');
                      const count = voteTotal(v);
                      const tableLine = v.place_id && tableSummaries[v.place_id] ? tableCompactText(tableSummaries[v.place_id], tableParty) : null;
                      // The deal, said in the row's name as well as drawn inside it.
                      const deal = dealsShown && v.deal ? v.deal : null;
                      const dealSaid = deal ? dealSpokenText(deal) : '';
                      const votePercent = totalVoters > 0 ? Math.round((count / totalVoters) * 100) : 0;
                      // Two venues at the same count are not "Leading" and a flame;
                      // the host reads that as the group's pick.
                      const topCount = sortedVotes.length ? voteTotal(sortedVotes[0]) : 0;
                      const isTiedTop = !isAssigned && count > 0 && count === topCount && sortedVotes.filter(x => voteTotal(x) === topCount).length > 1;
                      const isLeading = !isAssigned && idx === 0 && count > 0 && !isTiedTop;
                      const iconBg = isAssigned
                        ? colors.navyBg
                        : isLeading ? colors.steel : `${colors.navy}1F`;
                      /* Not role="button": Confirm is a button inside this row, and VoiceOver
                         cannot land on a control nested inside another one. */
                      return (
                        <div key={v.venue} className="glass-btn glass-secondary" style={{ width: '100%', textAlign: 'left', padding: '12px 14px', borderRadius: 'var(--r-md)', border: isAssigned ? `2px solid ${colors.navy}` : isMyVote ? `2px solid ${colors.navy}` : `1.5px solid var(--border-default)`, backgroundColor: isAssigned ? `${colors.navy}05` : isMyVote ? `${colors.navy}06` : 'var(--bg-card-solid)', position: 'relative', overflow: 'hidden', transition: 'opacity 0.2s' }}>
                          <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${votePercent}%`, backgroundColor: isMyVote ? `${colors.navy}10` : 'var(--bg-tertiary)', transition: 'width 0.4s ease', borderRadius: 'var(--r-md)' }} />
                          {/* Wraps under 360px so the count does not squeeze the name. */}
                          <div style={{ position: 'relative', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px' }}>
                            <button type="button" aria-pressed={isMyVote} aria-label={`${v.venue}, ${count} vote${count === 1 ? '' : 's'}${tableLine ? `, ${tableLine}` : ''}${dealSaid ? `, ${dealSaid}` : ''}`} className="hit44" disabled={voteClosed} onClick={(e) => { confirmClick(e); isMyVote ? handleUnvote() : handleQuickVote(v.venue, v.type, v.place_id); }} style={{ flex: '1 1 180px', minWidth: 0, display: 'flex', alignItems: 'center', gap: '10px', padding: 0, border: 'none', background: 'none', textAlign: 'left', cursor: 'pointer', color: 'inherit', font: 'inherit' }}>
                            <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', background: iconBg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                              {isAssigned ? Icons.mapPin('white', 16) : isLeading ? Icons.flame('#fff', 18) : Icons.mapPin(colors.navy, 16)}
                            </div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 6px' }}>
                                <h4 style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, minWidth: 0, wordBreak: 'break-word', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{v.venue}</h4>
                                {isAssigned && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', backgroundColor: colors.navyBg, padding: '1px 6px', borderRadius: 'var(--r-xs)', flexShrink: 0 }}>Pinned</span>}
                                {(isLeading || isTiedTop) && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel, backgroundColor: `${colors.steel}15`, padding: '1px 6px', borderRadius: 'var(--r-xs)', flexShrink: 0 }}>{isLeading ? 'Leading' : 'Tied'}</span>}
                              </div>
                              {v.place_id && tableSummaries[v.place_id] && (
                                <TableAvailability summary={tableSummaries[v.place_id]} party={tableParty} compact style={{ marginTop: '1px' }} />
                              )}
                              {deal && <VenueDealLine deal={deal} iconColor={colors.steel} style={{ marginTop: '2px' }} />}
                              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '1px 0 0' }}>{(() => {
                                const guests = v.guestCount || 0;
                                const names = v.voters.join(', ');
                                const guestLabel = guests > 0 ? `${guests} guest${guests !== 1 ? 's' : ''}` : '';
                                if (names && guestLabel) return `${names} and ${guestLabel}`;
                                if (names || guestLabel) return names || guestLabel;
                                return 'No votes yet';
                              })()}</p>
                            </div>
                            </button>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0, marginLeft: 'auto' }}>
                              {count > 0 && <span aria-hidden="true" style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: isMyVote ? colors.navy : colors.textTertiary }}>{count}</span>}
                              {isMyVote && <div style={{ width: '20px', height: '20px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyBg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.check('white', 12)}</div>}
                              {isCreator && !planLocked && (
                                <button type="button" aria-label={`Lock in ${v.venue}`} className="hit44 glass-btn glass-primary" onClick={(e) => { confirmClick(e); handleConfirmVenue(v); }} style={{ padding: '4px 8px', borderRadius: 'var(--r-sm)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', position: 'relative', overflow: 'hidden', whiteSpace: 'nowrap' }}>Lock it in</button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : votesLoading ? (
                  <SkeletonStatus label="Loading the votes" style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
                    {['58%', '44%', '66%'].map((w) => (
                      <div key={w} aria-hidden="true" style={{ padding: '12px 14px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <SkeletonBar width={36} height={36} radius="var(--r-sm)" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <SkeletonBar width={w} height={15} style={{ margin: '2px 0 3px' }} />
                          <SkeletonBar width="34%" height={11} style={{ margin: '4px 0 2px' }} />
                        </div>
                        <SkeletonBar width={14} height={18} />
                      </div>
                    ))}
                  </SkeletonStatus>
                ) : votesError ? (
                  <div role="alert" style={{ padding: '20px', textAlign: 'center', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', marginBottom: '16px' }}>
                    <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 8px' }} />
                    <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 12px', fontWeight: '500' }}>{votesError}</p>
                    <button className="hit44 glass-btn glass-navy" onClick={() => loadFlockVotes(selectedFlockId)} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
                  </div>
                ) : planLocked ? (
                  <div style={{ padding: '20px', textAlign: 'center', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', marginBottom: '16px' }}>
                    <BirdieStill size={64} style={{ margin: '0 auto 8px' }} />
                    <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: 0, fontWeight: '500' }}>No votes were cast.</p>
                  </div>
                ) : (
                  <div style={{ padding: '20px', textAlign: 'center', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', marginBottom: '16px' }}>
                    {suggestedVenues.length > 0 || (popularVenues || []).length > 0 ? (
                      <>
                        <BirdieStill size={64} style={{ margin: '0 auto 8px' }} />
                        <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: 0, fontWeight: '500' }}>{suggestedVenues.length > 0
                          ? 'No votes yet. Vote for a place below, or share one of your own.'
                          : 'No votes yet. Put the first place up.'}</p>
                      </>
                    ) : (
                      <>
                        <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 8px' }} />
                        <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: 0, fontWeight: '500' }}>{voteClosed ? 'No votes were cast.' : 'No votes yet, and no places to suggest just now. Search for one instead.'}</p>
                      </>
                    )}
                  </div>
                )}

                <SuggestedVenues
                  venues={suggestedVenues}
                  fromLabel={venuesFromLabel}
                  onVote={(e, venue) => { confirmClick(e); handleQuickVote(venue.name, venue.type || venue.category || 'Venue', venue.place_id); }}
                  onOpen={openListVenue}
                  colors={colors}
                  getCategoryColor={getCategoryColor}
                  onVenuePhotoError={onVenuePhotoError}
                />

                {!voteClosed && (
                  <button className="hit44 glass-btn glass-secondary" onClick={() => { leaveChatScreen(); setShowVotePanel(false); setPickingVenueForCreate(true); setPickingVenueForFlockId(flock.id, { suggests: true }); setCurrentTab('explore'); setCurrentScreen('main'); }} style={{ width: '100%', padding: '10px 18px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', marginTop: suggestedVenues.length > 0 ? '12px' : 0 }}>Search for a place</button>
                )}

                <button className="hit44 glass-btn glass-secondary" onClick={() => { setShowVotePanel(false); setShowVenueShareModal(true); }} style={{ width: '100%', padding: '12px', borderRadius: 'var(--r-md)', border: `2px dashed ${colors.creamDark}`, backgroundColor: 'transparent', color: 'var(--text-tertiary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', marginTop: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                  {Icons.plus(colors.textTertiary, 14)} Share a venue to chat
                </button>
              </div>
            </div>
          );
        })()}

        {showVenueShareModal && (
          <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 50 }}>
            <DialogBehavior onClose={() => setShowVenueShareModal(false)} label="Share a venue" />
            <div className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '70%', overflowY: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>{Icons.mapPin(colors.navy, 20)} Share a venue</h2>
                <button aria-label="Close" className="hit44" onClick={() => setShowVenueShareModal(false)} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 18)}</button>
              </div>

              {flock.venue && flock.venue !== 'TBD' ? (
                <div style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--accent-purple-bg)', border: `2px solid ${colors.steel}40`, marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ width: '40px', height: '40px', borderRadius: 'var(--r-sm)', background: colors.steel, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    {Icons.mapPin('white', 18)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: colors.steel, margin: '0 0 2px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Current venue</p>
                    <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{flock.venue}</p>
                    {flock.venueAddress && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{flock.venueAddress}</p>}
                    {/* Name and address are Google Maps data, so the block credits Google. */}
                    {flock.venueId && <GoogleMapsMark style={{ display: 'block', marginTop: '2px' }} />}
                  </div>
                  <button className="hit44 glass-btn glass-primary" onClick={(e) => { confirmClick(e); shareVenueToChat(selectedFlockId, { name: flock.venue, addr: flock.venueAddress, place_id: flock.venueId, stars: flock.venueRating, photo_url: flock.venuePhoto, price_level: flock.venuePriceLevel || null, price: flock.venuePriceLevel ? '$'.repeat(flock.venuePriceLevel) : null, crowd: (typeof crowdPredictions[flock.venueId]?.score === 'number' ? crowdPredictions[flock.venueId].score : null) }); }} style={{ padding: '8px 12px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.steel, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap', position: 'relative', overflow: 'hidden' }}>Share this</button>
                </div>
              ) : (
                <div style={{ padding: '10px 12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', marginBottom: '16px' }}>
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, fontStyle: 'italic' }}>No venue selected. Pick one below:</p>
                </div>
              )}

              <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '12px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Or select a different venue:</p>
              <ShareVenueList
                venues={budgetFilteredVenues}
                empty={(
                  /* With venue search down there is nothing to list, so this says why and offers
                     the venue map. No "Try again", because nothing here can reload the nearby list. */
                  <div style={{ padding: '16px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', textAlign: 'center' }}>
                    <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 8px' }} />
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px', lineHeight: '1.5' }}>{userLocation
                      ? 'No venues to show here. Venue search is unavailable right now, so there is nothing to pick from yet.'
                      /* Say the true reason and the fix. */
                      : "No places to list yet, because Flock doesn't have your location. Search for one instead."}</p>
                    {userLocation ? (
                      <button className="hit44 glass-btn glass-secondary" onClick={() => setShowVenueShareModal(false)} style={{ padding: '10px 20px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
                    ) : (
                      <button className="hit44 glass-btn glass-secondary" onClick={() => { leaveChatScreen(); setShowVenueShareModal(false); setPickingVenueForCreate(true); setPickingVenueForFlockId(flock.id, { suggests: true }); setCurrentTab('explore'); setCurrentScreen('main'); }} style={{ padding: '10px 20px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Search for a place</button>
                    )}
                  </div>
                )}
                crowdOf={(venue) => {
                  /* The plan's own hour first. */
                  const ev = eventCrowd ? eventCrowd[venue.place_id] : undefined;
                  if (typeof ev === 'number') return { score: ev, label: eventCrowdLabel };
                  return { score: typeof venue.crowd === 'number' ? venue.crowd : null };
                }}
                onShare={(e, venue) => { confirmClick(e); shareVenueToChat(selectedFlockId, venue); }}
                onOpen={openListVenue}
                colors={colors}
                getCategoryColor={getCategoryColor}
                onVenuePhotoError={onVenuePhotoError}
                resolveVenuePhoto={resolveVenuePhoto}
              />
            </div>
          </div>
        )}

        {/* Invite Friends Modal */}
        {showFlockInviteModal && (
          /* `kb-lift` for the Search friends field. */
          <div className="modal-backdrop kb-lift" onClick={(e) => { if (e.target === e.currentTarget) setShowFlockInviteModal(false); }} style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 50 }}>
            <DialogBehavior onClose={() => setShowFlockInviteModal(false)} label="Invite friends" />
            <div ref={inviteSheetDrag.sheetRef} className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '70%', overflowY: 'auto' }}>
              <div className="sheet-grab" {...inviteSheetDrag.handleProps} style={{ margin: '-20px -20px 0', padding: '20px 20px 0' }}>
              <div aria-hidden="true" style={{ width: '40px', height: '4px', backgroundColor: 'var(--pill-bg)', borderRadius: '2px', margin: '0 auto 16px' }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>Invite friends</h3>
                <button aria-label="Close" className="hit44" onClick={() => setShowFlockInviteModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>{Icons.x(colors.textTertiary, 20)}</button>
              </div>
              </div>

              {/* Anyone with the link can answer and vote, no account. */}
              <button className="hit44"
                onClick={async () => {
                  const held = inviteLinkRef.current;
                  const url = held && held.flockId === selectedFlockId ? held.url : null;
                  if (!url) {
                    // Fetched on THIS tap and shared on the NEXT, because after this
                    // await the share sheet and the clipboard would both be refused.
                    let fresh;
                    try {
                      fresh = (await createFlockInviteLink(selectedFlockId))?.url || null;
                    } catch (err) {
                      showToast(userMessage(err, "Couldn't make an invite link. Try again."), 'error');
                      return;
                    }
                    if (!fresh) {
                      showToast("Couldn't make an invite link. Try again.", 'error');
                      return;
                    }
                    inviteLinkRef.current = { flockId: selectedFlockId, url: fresh };
                    setReplacedLinkUrl('');
                    setInviteLinkCopied(false);
                    setCopiedInviteUrl(fresh);
                    showToast('Link ready. Tap Share invite link again.');
                    return;
                  }
                  const deliver = async () => {
                    // Web Share works in mobile Safari and Chrome on Android,
                    // which is exactly where a texted invite gets shared from.
                    if (typeof navigator.share === 'function') {
                      const asked = Date.now();
                      try {
                        const when = flock.time && flock.time !== 'TBD' ? flock.time : '';
                        await navigator.share({ title: 'Join my flock', text: `${flock.name}${when ? `, ${when}` : ''}. Say if you're in, no app needed.`, url });
                        return;
                      } catch (e) {
                        if (e?.name === 'AbortError' && Date.now() - asked >= SHARE_SHEET_SEEN_MS) return; // user backed out of the share sheet
                      }
                    }
                    // Copying can fail on an insecure origin or a denied permission.
                    let copied = false;
                    try { await copyText(url); copied = true; } catch { copied = false; }
                    showToast(copied ? 'Invite link copied' : 'Link ready. Copy it below');
                    // On show because of this tap, not because it was just
                    // replaced, so the panel goes back to an ordinary sentence.
                    setReplacedLinkUrl('');
                    setInviteLinkCopied(copied);
                    setCopiedInviteUrl(url);
                  };
                  const delivered = deliver();
                  // Asked again behind the share, never in front of it.
                  const recheck = refreshHeldInviteLink(inviteLinkRef, selectedFlockId, { quiet: false });
                  await delivered;
                  const swap = await recheck;
                  if (!swap || swap.from !== url) return;
                  // Said once the share sheet has closed, with the new link on
                  // show and held, so the next tap sends the one that works.
                  setInviteLinkCopied(false);
                  setReplacedLinkUrl(swap.to);
                  setCopiedInviteUrl(swap.to);
                  showToast('That link was just replaced and no longer works. Tap Share invite link to send the new one.', 'error');
                }}
                style={{ width: '100%', marginBottom: copiedInviteUrl ? '8px' : '14px', padding: '12px 14px', borderRadius: 'var(--r-md)', border: `1.5px dashed ${colors.steel}`, backgroundColor: 'transparent', color: colors.steel, fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
              >
                {Icons.share ? Icons.share(colors.steel, 15) : null}
                Share invite link (no account needed)
              </button>
              {copiedInviteUrl && (
                <div role="status" style={{ marginBottom: '14px', padding: '10px 12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--accent-green-bg)', border: '1px solid var(--border-subtle)' }}>
                  {/* Whole sentences, so the grant and the expiry read the same every way. */}
                  <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--accent-green-text)', margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {Icons.check('var(--accent-green-text)', 13)} {copiedInviteUrl === replacedLinkUrl
                      ? 'New link made. The old one no longer works. Anyone with this link can see the plan, answer, vote, and join this flock. It stops working two weeks from now or a week after the plan, whichever is later.'
                      : inviteLinkCopied
                        ? 'Copied. Anyone with this link can see the plan, answer, vote, and join this flock. It stops working two weeks from now or a week after the plan, whichever is later.'
                        : 'Here is the link. Anyone with it can see the plan, answer, vote, and join this flock. It stops working two weeks from now or a week after the plan, whichever is later.'}
                  </p>
                  <p className="selectable" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, wordBreak: 'break-all', fontFamily: 'monospace' }}>{copiedInviteUrl}</p>
                </div>
              )}
              {/* The route lets only the creator replace it and only on an open plan, so
                  that is who sees this. */}
              {isCreator && !planClosed && (
                <button type="button" className="hit44" onClick={() => setNewLinkStep('confirm')} style={{ display: 'flex', alignItems: 'center', gap: '6px', minHeight: '44px', margin: '-8px 0 6px', padding: '0 2px', border: 'none', background: 'none', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                  {Icons.repeat('var(--text-secondary)', 14)} Make a new link
                </button>
              )}

              {flockInviteSelected.length > 0 && (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
                  {flockInviteSelected.map(f => (
                    <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 8px 4px 4px', borderRadius: 'var(--r-xl)', backgroundColor: colors.navyBg, color: 'white' }}>
                      <div style={{ width: '22px', height: '22px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-meta)', fontWeight: '500', overflow: 'hidden' }}>
                        {f.profile_image_url ? <img src={f.profile_image_url} alt="" style={{ width: '22px', height: '22px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(f.name)}
                      </div>
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500' }}>{f.name.split(' ')[0]}</span>
                      <button aria-label="Remove" className="hit44" onClick={() => setFlockInviteSelected(prev => prev.filter(x => x.id !== f.id))} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px', display: 'flex', alignItems: 'center' }}>{Icons.x('rgba(255,255,255,0.7)', 12)}</button>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ position: 'relative', marginBottom: '12px' }}>
                <input aria-label="Search friends"
                  type="text"
                  value={flockInviteSearch}
                  onChange={(e) => handleFlockInviteSearch(e.target.value)}
                  placeholder="Search friends..."
                  style={{ width: '100%', padding: '10px 14px 10px 36px', borderRadius: 'var(--r-md)', border: `2px solid ${flockInviteSearch ? colors.navy : colors.borderDefault}`, fontSize: 'var(--t-label)', outline: 'none', boxSizing: 'border-box', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)', fontWeight: '500', transition: 'border-color 0.2s' }}
                  autoComplete="off"
                />
                <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}>{Icons.search(colors.textTertiary, 14)}</span>
                {flockInviteSearch && (
                  <button aria-label="Clear search" className="hit44" onClick={() => setFlockInviteSearch('')} style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>{Icons.x(colors.textTertiary, 14)}</button>
                )}
              </div>

              {flockInviteFriendsLoading && !flockInviteAllFriends && (
                <ListSkeleton count={3} thumb={36} thumbRadius="var(--r-pill)" label="Loading your friends" />
              )}

              {!flockInviteFriendsLoading && flockInviteFriendsError && (
                <BirdNote
                  layout="row"
                  size={48}
                  bird={WARM_BIRD}
                  role="alert"
                  title={flockInviteFriendsError}
                  body="The share link above still works while this is down."
                  action={<button className="hit44 glass-btn glass-navy" onClick={loadFlockInviteFriends} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>Try again</button>}
                  style={{ padding: '8px 0' }}
                />
              )}

              {/* Typing */}
              {!flockInviteFriendsError && flockInviteAllFriends && flockInviteSearch.trim().length > 0 && (
                flockInviteResults.length > 0 ? (
                  <div style={{ maxHeight: '240px', overflowY: 'auto', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)' }}>
                    {flockInviteResults.map(renderFlockInviteRow)}
                  </div>
                ) : (
                  <BirdNote
                    layout="row"
                    size={48}
                    title="No friends by that name"
                    body="Try a shorter piece of the name."
                    style={{ padding: '8px 0' }}
                  />
                )
              )}

              {!flockInviteFriendsError && flockInviteAllFriends && flockInviteSearch.trim().length === 0 && (
                <>
                  {flockInvitePulses.length > 0 && (
                    <div style={{ marginTop: '4px' }}>
                      <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-secondary)', margin: '0 0 8px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Available tonight</p>
                      <div style={{ maxHeight: '240px', overflowY: 'auto', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)' }}>
                        {flockInvitePulses.map(renderFlockInviteRow)}
                      </div>
                    </div>
                  )}

                  {(flockInviteRest.length > 0 || (flockInviteOnPlan || []).length > 0) && (
                    <div style={{ marginTop: flockInvitePulses.length > 0 ? '14px' : '4px' }}>
                      <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-secondary)', margin: '0 0 8px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Your friends</p>
                      <div style={{ maxHeight: '260px', overflowY: 'auto', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)' }}>
                        {[...flockInviteRest, ...(flockInviteOnPlan || [])].map(renderFlockInviteRow)}
                      </div>
                    </div>
                  )}

                  {/* Point at the button directly above instead, which is the thing that
                      actually helps them. */}
                  {flockInviteAllFriends.length === 0 && (
                    <BirdNote
                      layout="row"
                      size={48}
                      bird={WARM_BIRD}
                      title="No friends on Flock yet"
                      body="Use the share link above. Anyone who opens it can RSVP and vote without making an account."
                      style={{ padding: '8px 0' }}
                    />
                  )}

                  {flockInviteAllFriends.length > 0 && flockInviteCandidates.length === 0 && (
                    <BirdNote
                      layout="row"
                      size={48}
                      title="Everyone is already here"
                      body="Every friend on your list is in this flock. The share link above reaches anyone who is not."
                      style={{ padding: '8px 0' }}
                    />
                  )}
                </>
              )}

              {flockInviteSelected.length > 0 && (
                <button
                  onClick={handleSendFlockInvites}
                  disabled={flockInviteSending}
                  className="hit44 glass-btn glass-navy" style={{ width: '100%', padding: '14px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer', marginTop: '12px', opacity: flockInviteSending ? 0.7 : 1 }}
                >
                  {flockInviteSending ? 'Sending...' : `Invite ${flockInviteSelected.length} Friend${flockInviteSelected.length > 1 ? 's' : ''}`}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Leave Flock Confirmation Modal */}
        {showLeaveConfirm && (
          <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
            <DialogBehavior onClose={() => setShowLeaveConfirm(false)} label="Leave flock" />
            <div className="modal-content" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '300px' }}>
              <div style={{ textAlign: 'center', marginBottom: '16px' }}>
                <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--accent-red-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>{Icons.doorOpen('#EF4444', 24)}</div>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>Leave flock?</h3>
                <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: 0, lineHeight: '1.4' }}>
                  {flock.creatorId && String(flock.creatorId) === String(authUser?.id)
                    ? `You're the creator. Leaving will delete "${flock.name}" for everyone.`
                    : `Are you sure you want to leave "${flock.name}"?`}
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button className="hit44 glass-btn glass-secondary" onClick={() => setShowLeaveConfirm(false)} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: `2px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Cancel</button>
                <button disabled={isLoading} onClick={async () => {
                  try {
                    setIsLoading(true);
                    const flockId = flock.id;
                    await apiLeaveFlock(flockId);
                    if (sharingLocationRef.current === flockId) stopLocationSharing();
                    setFlocks(prev => prev.filter(f => f.id !== flockId));
                    // A notification can have opened another chat meanwhile.
                    if (chatStillOn(flockId)) {
                      leaveChatScreen();
                      setCurrentScreen('main');
                      setCurrentTab('home');
                    }
                    leaveFlock(flockId);
                  } catch (err) {
                    showToast(userMessage(err, "Couldn't leave this flock. Try again."), 'error');
                    // A 409 is the server's settled answer (the plan finished,
                    // or a bill still binds it), so asking again cannot work.
                    if (err?.status === 409) setShowLeaveConfirm(false);
                  } finally {
                    setIsLoading(false);
                  }
                }} className="hit44 glass-btn glass-danger" style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#EF4444', color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>
                  {isLoading ? 'Leaving...' : 'Leave'}
                </button>
              </div>
            </div>
          </div>
        )}

        {cancelPlanStep && (
          <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, padding: '16px' }}>
            <DialogBehavior onClose={() => { if (cancelPlanStep !== 'working') setCancelPlanStep(null); }} label="Cancel this plan" />
            <div className="modal-content" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '300px' }}>
              <div style={{ textAlign: 'center', marginBottom: '16px' }}>
                <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--accent-red-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>{Icons.ban('var(--accent-red-text)', 24)}</div>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>Cancel this plan?</h3>
                <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: 0, lineHeight: '1.4' }}>
                  {`Cancelling tells everyone in "${flock.name}" that it's off. The chat stays open, but the plan can't be reopened.`}
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" className="hit44 glass-btn glass-secondary" disabled={cancelPlanStep === 'working'} onClick={() => setCancelPlanStep(null)} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: `2px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Keep plan</button>
                <button type="button" className="hit44 glass-btn glass-danger" disabled={cancelPlanStep === 'working'} onClick={confirmCancelPlan} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#EF4444', color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>
                  {cancelPlanStep === 'working' ? 'Cancelling...' : 'Cancel plan'}
                </button>
              </div>
            </div>
          </div>
        )}

        {newLinkStep && (
          <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60, padding: '16px' }}>
            <DialogBehavior onClose={() => { if (newLinkStep !== 'working') setNewLinkStep(null); }} label="Make a new invite link" />
            <div className="modal-content" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '300px', textAlign: 'center' }}>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>Make a new link?</h3>
              <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: '1.4' }}>
                The current link stops working right away, for everyone who has it. People who already joined with it stay in the plan.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <button type="button" className="hit44 glass-btn glass-danger" disabled={newLinkStep === 'working'} onClick={makeNewInviteLink} style={{ padding: '12px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#EF4444', color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>
                  {newLinkStep === 'working' ? 'Making a new link...' : 'Make a new link'}
                </button>
                <button type="button" className="hit44 glass-btn glass-secondary" disabled={newLinkStep === 'working'} onClick={() => setNewLinkStep(null)} style={{ padding: '12px', borderRadius: 'var(--r-md)', border: `2px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Keep this link</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
}
