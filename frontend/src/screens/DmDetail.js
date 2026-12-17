/**
 * FLOCK DIRECT MESSAGE SCREEN
 *
 * The one-to-one DM thread. It was 746 lines of `App.js`, declared as an arrow
 * function inside `FlockAppInner` and called rather than mounted. It moved out
 * for the same reason the venue owner dashboard, the flock chat detail and Add
 * Friends did, which is that a single file holding every screen in the product
 * is a file nobody can review. It is the fourth screen of that sweep, and the
 * one the flock chat extraction named when it deferred this move. That file's
 * header documents the deferral and the shared shape: this screen and the flock
 * chat share about half their behaviour, so moving both in one commit would
 * have made either verbatim diff unreadable, and that diff is the only thing
 * proving nothing changed on the way across.
 *
 * WHY THIS ONE IS A STATIC IMPORT
 *
 * The same call the flock chat and Add Friends made, for the same reason. The
 * venue dashboard is the paid product, gated behind a role and reachable by no
 * consumer, so its own chunk costs its audience nothing. A DM thread is the far
 * end of that scale: every user opens it, most open it more than once in a
 * session, and they do it on a bar network. React.lazy would move this screen
 * off the boot chunk and charge a round trip, plus an empty Suspense fallback
 * on a congested network, in front of a screen the person opened deliberately.
 * The flock chat header priced that exact trade with three production builds
 * and it came out negative for a screen users open immediately. This screen is
 * opened the same way, so it is imported normally and stays in the app chunk.
 * It was not re-measured in bytes here, because the reasoning, not a fresh
 * number, is what decides it, and inventing a number would be worse than
 * citing the sibling that measured one.
 *
 * WHY EVERYTHING ARRIVES AS A PROP
 *
 * The old arrow function closed over 101 names: 83 declared in `FlockAppInner`,
 * which is its state, setters, handlers and a couple of local constants, and
 * ten module-level helpers, constants and components that `App.js` shares with
 * screens other than this one. Those 93 are the parameters below. The remaining
 * eight are module imports `App.js` already pulls in from `../services/api`,
 * `../services/socket`, `../components/ui/Icons` and this screen's own sibling
 * `./ChatDetail`, so this file imports them straight from the source rather than
 * taking them as props. A context would have had to enumerate the same 93 names
 * into a provider value, so it buys nothing and hides the dependency surface
 * behind a hook. As parameters, the whole dependency surface of this file is its
 * parameter list plus its imports, and a name this component reads and does not
 * receive is an undefined identifier that `no-undef` fails the build on, rather
 * than a prop that is silently `undefined` at runtime and renders as nothing.
 *
 * The names were not read off the page. They came from a Babel scope walk of the
 * block, every `ReferencedIdentifier` whose binding resolves outside it, and the
 * parameter list below and the props object at the call site were both generated
 * from that one array, so they cannot drift apart.
 *
 * The state and the effects behind these props deliberately did NOT move. They
 * live in `FlockAppInner`, which does not unmount when the user leaves this
 * screen, so the DM socket wiring, the scrollback cursor, the message cache and
 * a half-typed message survive a trip elsewhere exactly as they did before.
 *
 * SHARED EXPLANATIONS. The flock chat header said this file holds the two
 * standing explanations it has no copy of: the one for a pair with no connection
 * yet and the one for a blocked pair. Both are here, in the body, where they
 * always were. Everywhere the two screens share a fix, the comment names
 * `screens/ChatDetail.js` and does not restate it: the collapsed feature rail,
 * the typing indicator's visibility toggle, the composer's flex rules and the
 * reaction grouping. Those cross-references moved across verbatim with the rest
 * of the body.
 *
 * The body below is the old block verbatim, including its original four-space
 * indentation, so it can be diffed against the deleted lines character for
 * character. Nothing was renamed, reformatted or improved on the way across, and
 * unlike the flock chat extraction no defect was fixed in transit: this is a
 * move. Anything found while moving it was logged to tools/e2e/FINDINGS.md as a
 * new row rather than changed here.
 */
import React from 'react';
import { sendFriendRequest, trackDmVenueVote, trackNotificationPermission, getDmMessageImage, isOffline as isDeviceOffline, addDmReaction, removeDmReaction, userMessage } from '../services/api';
import { getNotificationStatus, pushSetupStatus, requestNotificationPermission } from '../services/firebase';
import { dmStopSharingLocation, dmVoteVenue, getSocket } from '../services/socket';
/* NOT from './ChatDetail' any more. Importing these two from the group-chat
   screen put its 146 KB chunk in this route's chunk group, so opening a DM
   waited on the screen the reader had not opened. Both helpers now come from
   the shared chat module they belong in; groupReactions is the same function
   MessageRow draws the pills with. */
import { groupReactions } from '../components/chat/MessageRow';
import { useStableFn } from '../components/chat/useStableFn';
import { MessageList, StatusLine, TypingRow, VenueCardRow, ChatInputBar, ComposerPlusSheet, PinStrip, canQuote, DM_FRIEND_COLOUR } from '../components/chat';
import { VENUE_PHOTO_PLACEHOLDER } from '../lib/venuePhoto';
import { createDraftStore } from '../lib/draftStore';
import { hasWaiting } from '../lib/firstMessage';
import { MESSAGE_MAX_CHARS } from '../lib/messageLimits';
// "Your vote" in the DM tally, by account id, by name only for an old server.
import { votedFor, moveMyVote, takeBackMyVote, votersCounted } from '../lib/dmVoteMine';
/* The keyboard lane, the same hook the flock thread calls. See the block at
   its call below, and the longer version of the reasoning in ChatDetail.js. */
import useKeyboardComposer from '../hooks/useKeyboardComposer';
import { holdStatusBarOverDark } from '../services/systemBars';
import useEdgeSwipeBack from '../hooks/useEdgeSwipeBack';
import useSheetDrag from '../hooks/useSheetDrag';
import Icons from '../components/ui/Icons';
/* A venue's deal on its vote option, as this reader's venue page leads with
   it; the server sends it per person on each row of the DM's tally. */
import VenueDealLine, { dealOf } from '../components/venue/VenueDealLine';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
// The photo viewer's wait, the same one ChatDetail's viewer draws.
import { SkeletonBlock } from '../components/ui/Skeleton';
// Google's attribution for the venue lists and the pinned venue, and the
// button that takes a list row's photo to the venue sheet that credits it.
import { GoogleMapsMark, ThumbToSheet } from '../components/ui/GoogleCredit';

/* THE STREAM IS THE CHAT MODULE'S NOW, and this is the first screen wired to
   it. `components/chat` is imported as one door, never file by file, so the
   module's surface stays its index and this screen has one import line to
   read.

   WHAT LEFT THIS FILE with the swap, and it is worth being blunt about the
   first one because it was a real defect and not a tidy-up:

     - The scroll handler on the old list container. It blurred whatever input
       held focus on EVERY scroll event, which is why the keyboard shut itself
       the moment a message arrived and moved the list. It is not carried over
       in any form. MessageList's own comment says the same thing from the
       other side.
     - The day separator helpers (dayKeyOf, dayLabelOf, daySeparatorFor) and
       the backward scan every row made through them. groupRows inside the
       module decides where a day opens now, with the same vocabulary and the
       same "a row with no sentAt inherits the previous day" rule, so dividers
       land where they always did.
     - "Jump to latest", its 200/600px hysteresis state and the end-ref it
       scrolled to, plus the writes into the near-bottom flag that App.js's
       tail-follow effect read. Scroll position lives in one place now, and
       that place is the scroller.
     - The fixed 50px typing slot at the bottom of the stream. TypingRow above
       the composer replaces it and costs nothing when nobody is typing.

   Nothing else went. Search, scrollback, the skeleton, the empty and blocked
   states, every message shape, the failed row, reactions, the actions and the
   swipe-to-reply are all still here; several of them are further down this
   file rather than gone. */

// Same cadence the flock header samples at (ChatDetail SOCKET_SAMPLE_MS).
const DM_SOCKET_SAMPLE_MS = 2000;

/* One shared empty array, so a render before the thread's rows exist does not
   hand the list a fresh reference and reset its anchor. */
const NO_DM_ROWS = [];

/**
 * A search match, highlighted where it sits.
 *
 * The old text bubble did this inline. The row belongs to the module now and
 * MessageRow prints whatever `message.text` holds, so the highlight is built
 * here and handed over as that row's text: an array of strings and <mark>s
 * draws exactly what the one string drew. The regex escape and the
 * case-insensitive compare are the ones the bubble used, character for
 * character, so a query with a bracket in it still cannot throw.
 */
const highlightMatches = (text, query) => (
  String(text)
    .split(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'))
    .map((part, pi) => (
      part.toLowerCase() === query.toLowerCase()
        ? <mark key={pi} style={{ background: 'var(--search-highlight)', color: 'inherit', borderRadius: '2px', padding: '0 1px' }}>{part}</mark>
        : part
    ))
);

/* FOUR PROPS BELOW ARE NO LONGER READ, and they are still in this list on
   purpose. `__tests__/extractionEquivalence.test.js` pins the parameter list
   against the object App.js spreads in, in BOTH directions, so dropping a name
   here without dropping it there is a red test rather than a tidy diff. They
   are marked "unused" where they sit, and each marker says what took over:

     colorsLight    bubble fill, and there are no bubbles
     isDark         the same bubble fill's dark variant
     profilePic     the 32px own-avatar beside every own message
     getRelativeTime  the per-message time stamp; the stream carries none

   `dmChatEndRef` and `dmNearBottomRef` were on that list and are gone from it,
   in both files at once. With no sentinel left to scroll to, the tail-follow
   effect in App.js could only ever call scrollIntoView on null, so the effect
   and the two refs it read went with it. */
export default function DmDetail({
  // Module-level helpers, constants and components that live in App.js and
  // are shared with screens other than this one, so they stay declared there
  // and arrive here.
  ChatSkeleton,
  DM_PAGE_SIZE,
  DialogBehavior,
  SearchInputLocal,
  colorsLight, // unused: the text bubble it tinted is gone
  messagePreview,
  oldestServerId,
  onVenuePhotoError,
  resolveVenuePhoto,
  // Everything else is declared in FlockAppInner and stays declared there.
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
  // True when the two are known not to be friends: the first message goes with
  // a friend request, and the empty thread says so before it is typed.
  dmFirstMessageAsks,
  dmPendingImage,
  dmPinnedVenue,
  unpinDmVenueNow,
  dmReactions,
  dmReplyingTo,
  dmRequestSending,
  dmSharingLocation,
  dmTypingUser,
  dmVenueVotes,
  dmVenueVotesError,
  getCategoryColor,
  getRelativeTime, // unused: no per-message time stamp in the new stream
  handleDmImageSelect,
  handleDmInputChange,
  isDark, // unused: the bubble fill it switched is gone
  loadDmVenueVotes,
  loadOlderDms,
  loadPopularVenues,
  olderLoading,
  openCameraViewfinder,
  openUserProfile,
  openVenueDetail,
  popularVenues,
  venuesFromLabel,
  profilePic, // unused: runs carry a name and a coloured bar, not avatars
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
  // Added after the extraction, not part of the original 93. Both empty states
  // below have to tell a missing coordinate apart from a broken venue search,
  // and without this prop this screen structurally could not.
  userLocation,
  handleUnsendDm,
  // The notifications row under the header: the same four the flock chat
  // and Add Friends are handed.
  dismissNotifAsk,
  notifAskDismissed,
  notifStatus,
  setNotifStatus,
}) {
  // LEAVING THIS SCREEN, WRITTEN ONCE. The composer ref and its armed flag
  // are shared with the flock side (App.js chatInputRef), so a draft left
  // behind here rides into the NEXT thread anybody opens: the input remounts
  // visually empty, the Send button is still armed, and one tap sends the
  // abandoned draft, written for one person, to another. c7563c6 shut exactly
  // this class on the flock side with leaveChatScreen() and an AST guard that
  // counts every navigation against a call to the clear; this is the DM half,
  // which that commit never touched, pinned the same way by
  // __tests__/dmComposerLeave.test.js. Location sharing ends here too: the
  // back arrow used to be the only exit that stopped it, so leaving through
  // Map or a venue card kept the GPS emit loop running with no indicator
  // anywhere else in the app.
  const leaveDmScreen = () => {
    setChatInput('');
    /* THE PHOTO GOES WITH THE DRAFT, and for exactly the reason in this
       function's own header: `dmPendingImage` is App-level state that nothing
       in App.js ever clears, so a photo picked and then abandoned rode into
       the NEXT conversation opened. It armed send on its own, and the first
       thing typed in that thread went out as ITS caption, which means one
       person's photo delivered to another person entirely.

       It was unreachable until 2026-09-05 because the full-screen confirm
       covered the whole screen including the back arrow: the only ways out
       were Cancel and Send, and Send passed `text: ''` so the composer's draft
       could never become the caption. Moving the preview into the composer's
       own row removed both of those accidental guards at once, so the clear
       has to be explicit and it has to live here. */
    setShowDmImagePreview(false);
    setDmPendingImage(null);
    setShowDmMenu(false);
    setShowDeleteDmConfirm(false);
    setShowDmChatSearch(false);
    setDmChatSearch('');
    setShowDmVotePanel(false);
    setShowDmVenueSearch(false);
    setDmReplyingTo(null);
    setDmNavOpen(false);
    // The actions menu is a full screen overlay now rather than a picker
    // pinned inside one row, so an exit that left it open would put a backdrop
    // over the next thread the moment it opened.
    setShowDmReactionPicker(null);
    if (dmSharingLocation) { dmStopSharingLocation(dmSharingLocation); setDmSharingLocation(null); }
  };

  /* THE TWO THINGS THE PINNED-VENUE BANNER DID, LIFTED OUT AS NAMED FUNCTIONS.
     The banner is a 36pt strip now (see PinStrip below) and a strip hands its
     menu one callback per item, so these had to leave the JSX either way. They
     are named rather than inlined into the props for a second reason:
     __tests__/dmComposerLeave.test.js walks this file for every function that
     calls setCurrentScreen or setCurrentTab and fails the build if one of them
     does not also call leaveDmScreen(). Two anonymous arrows buried in a prop
     object are two more places to forget that call, and forgetting it is the
     defect the walk exists for. The composer's text and its armed flag are
     App-level state shared with every other thread, so a half-written message
     abandoned here is offered to the next person you open, over a box that
     looks empty. Leaving also ends a live location share, which for a long
     time only the back arrow did. */

  // The strip's tap: the pinned venue's sheet, opened the way a venue card in
  // this thread opens it. Hand the Discover tab a return address, go there,
  // then open the sheet with panMap, which pans onto the place once the
  // details answer. It used to hand the map the pin alone, with no
  // coordinates, so unless the place was already a marker on the map the tap
  // opened nothing, and the strip's thumbnail never reached the sheet that
  // credits the photo (components/ui/GoogleCredit.js). The seed carries no
  // photo: a pin keeps no credit, so the sheet draws its map until the
  // details answer with credited photos. The wait is the cards' wait, for
  // Discover to mount.
  const openPinnedVenueOnMap = () => {
    leaveDmScreen();
    setVenueDetailReturnTo({ tab: 'chat', screen: 'dmDetail', dmId: selectedDmId });
    setCurrentTab('explore');
    setCurrentScreen('main');
    const pinned = dmPinnedVenue;
    if (pinned?.place_id) {
      setTimeout(() => {
        openVenueDetail(pinned.place_id, { name: pinned.name, formatted_address: pinned.addr, place_id: pinned.place_id, rating: pinned.rating }, { panMap: true });
      }, 500);
    }
  };

  // A photo in the vote panel or the share list. Those rows vote or share
  // when tapped, so the photo is a button of its own (ThumbToSheet in
  // components/ui/GoogleCredit.js) and lands here: the same trip as a card in
  // this thread, to the venue's sheet, which credits the photo in full. The
  // seed hands the sheet the row's photo with its own credit.
  const openListVenue = (venue) => {
    leaveDmScreen();
    setShowDmVotePanel(false);
    setShowDmVenueSearch(false);
    setVenueDetailReturnTo({ tab: 'chat', screen: 'dmDetail', dmId: selectedDmId });
    setCurrentTab('explore');
    setCurrentScreen('main');
    setTimeout(() => {
      openVenueDetail(venue.place_id, { name: venue.name, formatted_address: venue.addr || venue.formatted_address, place_id: venue.place_id, rating: venue.stars ?? venue.rating ?? null, photo_url: resolveVenuePhoto(venue.photo_url), photo_attribution: venue.photo_attribution || null, lat: venue.location?.latitude, lng: venue.location?.longitude }, { panMap: true });
    }, 500);
  };

  // "Change place" on the strip's menu, and the only door to a FIRST pin now
  // that the 61pt "Add a Venue" card under the header is gone. Both flags are
  // load bearing and they are not the same flag: pickingVenueForCreate is what
  // puts a pick control on the Discover screen at all, and pickingVenueForDm is
  // what makes the chosen place pin back to THIS conversation instead of to a
  // flock. App.js reads both at its two pick sites and writes the pin over the
  // socket, falling back to PUT /api/dm/:userId/pinned-venue when the socket is
  // down, so the pin survives the next load either way.
  const pickAPlaceForThisDm = () => {
    leaveDmScreen();
    setPickingVenueForDm(true);
    setPickingVenueForCreate(true);
    setCurrentTab('explore');
    setCurrentScreen('main');
  };

  // THE VOTE, WRITTEN ONCE. This screen has three vote buttons (the panel's
  // nearby list, the panel's un-vote, and Vote on a venue card in the thread)
  // and all three used to do the same thing: rewrite the tally optimistically,
  // then call dmVoteVenue and walk away.
  //
  // dmVoteVenue is a guarded emit. Over a dead socket it sent nothing, and it
  // returned nothing either, so the tile flipped, the count went up, the user's
  // own name landed in the voter list, and the server had no vote. The next
  // loadDmVenueVotes wiped it with no explanation, which is verbatim the "tile
  // quietly reverted on the next load" of silentWriteFailures incident 1, in a
  // direct message instead of a flock. The comment above the panel said it was
  // "identical to flock with optimistic local updates"; it stopped being
  // identical the day that incident was fixed on the flock side.
  //
  // A tunnel, a lock screen, or the second after a resume before the socket is
  // back are all ordinary. previousVotes is captured by the CALLER, before its
  // optimistic write, for the same reason updateFlockVotes captures its own.
  const commitDmVote = (venueName, venueId, previousVotes, lead) => {
    if (dmVoteVenue(selectedDmId, venueName, venueId)) return true;
    setDmVenueVotes(previousVotes);
    showToast(`${lead} You're not connected right now.`, 'error');
    return false;
  };

  // Three states, not two, with the same sampling and the same words as the
  // flock header. 9d87b73 fixed the hardcoded "online" in ChatDetail only;
  // this screen was extracted with the old literal frozen in, so a dead
  // socket kept a green dot and the word online over it. Offline is api.js
  // isOffline(), as it is there, so a stuck navigator.onLine that the offline
  // gate has already disproved does not keep this header saying offline.
  const readConnection = () => {
    if (getSocket()?.connected) return 'online';
    if (isDeviceOffline()) return 'offline';
    return 'reconnecting';
  };
  // Full-size photo viewer, the same shape ChatDetail carries: history rows
  // hold only the thumbnail, the original is one gated fetch away.
  //
  // "Jump to latest" and its 200/600px hysteresis used to live here. They are
  // MessageList's "N new messages" affordance now, which is the same idea told
  // honestly: it counts what arrived while you were reading rather than
  // offering a ride to a bottom that may not have moved.
  const [imageViewer, setImageViewer] = React.useState(null);
  // Light glyphs over the viewer's near-black scrim, as in ChatDetail.
  const imageViewerOpen = !!imageViewer;
  React.useEffect(() => (imageViewerOpen ? holdStatusBarOverDark() : undefined), [imageViewerOpen]);
  const openImageViewer = (m) => {
    if (m.image_url) { setImageViewer({ src: m.image_url }); return; }
    // Only this message's answer replaces this message's loading state: see
    // the same viewer in ChatDetail.js. The row's thumbnail rides along, for
    // the viewer to show until the original lands.
    setImageViewer({ loading: true, id: m.id, thumb: m.thumb_url || m.thumb || null });
    getDmMessageImage(m.id)
      .then((d) => setImageViewer((prev) => (prev && prev.loading && prev.id === m.id ? { src: d.image } : prev)))
      .catch(() => setImageViewer((prev) => (prev && prev.loading && prev.id === m.id ? { error: "Couldn't load the full photo. Try again." } : prev)));
  };

  const [connectionState, setConnectionState] = React.useState(readConnection);
  React.useEffect(() => {
    const sample = () => setConnectionState(readConnection());
    sample();
    const id = setInterval(sample, DM_SOCKET_SAMPLE_MS);
    window.addEventListener('online', sample);
    window.addEventListener('offline', sample);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', sample);
      window.removeEventListener('offline', sample);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── The rows the stream draws ───────────────────────────────────────────
     Two arrays, and the distinction between them is load bearing.

     `dmSourceRows` is what the app shell owns. Every handler that hands a
     message back to the shell (retry, remove, unsend, reply, report, the photo
     viewer) takes one of these, because a display copy's `text` can be an
     array of highlight nodes and `retryFailedDm` would put that array back on
     the wire as the message body.

     `dmRows` is the same list dressed for the stream: filtered by the search
     query, its quotes resolved through messagePreview so a quoted photo still
     says Photo and a quoted venue card still says Venue, and its matches
     wrapped in <mark>. Memoised because MessageList's scroll rules key off the
     identity of this array: a fresh one on every socket event would re-run the
     layout effect several times a second.

     Hooks sit above the `selectedDm` guard in the return below, so the source
     is read with optional chaining. A thread that is not there yet is an empty
     stream, not a crash. */
  const dmSearchQuery = showDmChatSearch && dmChatSearch.trim() ? dmChatSearch : '';
  const dmSourceRows = selectedDm?.messages || NO_DM_ROWS;
  // Whether this person has said anything here yet. A thread they have only
  // read holds nothing they are waiting on.
  const dmSentOne = React.useMemo(() => dmSourceRows.some(m => m.sender === 'You'), [dmSourceRows]);
  // The first message to somebody who is not a friend yet, held on the friend
  // request until they accept (lib/firstMessage.js). One per request, so there
  // is nothing more to write until then.
  const dmWaiting = React.useMemo(() => hasWaiting(dmSourceRows), [dmSourceRows]);
  const myDmId = authUser?.id;
  /* Who the viewer is in a DM tally: the account id each option's voter_ids
     lists, and the name, which an answer from an older server lists alone
     (lib/dmVoteMine.js). The row dressing below reads both and lists them as
     deps. */
  const myDmName = authUser?.name;
  /* Your own runs, in one place, because MessageList is handed it twice: once
     as ownColour and once from colourFor, and two copies of a colour drift. */
  const DM_OWN_COLOUR = 'var(--chat-accent, var(--accent-purple-text))';

  const dmRowsById = React.useMemo(() => {
    const byId = new Map();
    for (const m of dmSourceRows) byId.set(m.id, m);
    return byId;
  }, [dmSourceRows]);

  const originalDmRow = (m) => (m && dmRowsById.get(m.id)) || m;

  const dmRows = React.useMemo(() => {
    const q = dmSearchQuery.toLowerCase();
    const base = q
      ? dmSourceRows.filter(m => m.text?.toLowerCase().includes(q) || m.sender?.toLowerCase().includes(q))
      : dmSourceRows;
    /* THE VOTE ON A SHARED PLACE, AND IT HAS TO TRAVEL ON THE ROW.

       A venue card is drawn by renderDmCard, which MessageRow calls while it
       renders, and MessageRow is React.memo over the row it is handed. The
       tally lives in `dmVenueVotes`, not on the message, so a tap that
       changed nothing on the row left every one of that component's props
       identical, the memo rejected the re-render, and the card was never
       asked again: it kept the count and the pressed state it had before the
       tap, and a thread opened before its votes loaded kept drawing zero
       after they had. This array was also remembered on the messages alone,
       so a vote change did not even reach the memo boundary.

       Same answer as the flock stream's voteOnCard: the vote is stamped on
       the row here, the tally is a dep of this memo, so the row changes when
       the vote changes and the memo lets the redraw through. The count is
       the parsed tally or zero, which is what the card was handed before. */
    const voteOnDmCard = (vd) => {
      const tally = dmVenueVotes.find(v => v.venue_name === vd.name);
      return {
        active: votedFor(tally, { id: myDmId, name: myDmName }),
        count: tally ? parseInt(tally.vote_count || 0) : 0,
      };
    };
    return base.map((m) => {
      const quoted = m.reply_to
        ? { ...m, reply_to: { ...m.reply_to, text: messagePreview({ ...m.reply_to, hadContent: true }) } }
        : m;
      /* A venue card message carries a generated caption ("Check out Kome!")
         that the old stream never drew, because the card branch replaced the
         text branch outright. MessageRow draws a card AND its text, so the
         caption is dropped from the DISPLAY row rather than repeated under a
         card whose first line is the venue's name. The shell's own copy still
         has it, which is what the conversation list previews. */
      const isCard = quoted.message_type === 'venue_card' && quoted.venue_data;
      /* See voteOnDmCard above for why the vote rides on the row. */
      const carded = isCard ? { ...quoted, text: '', vote: voteOnDmCard(quoted.venue_data) } : quoted;
      /* AND ON THE SEARCH PATH TOO. The highlight below rebuilds `text` from
         the shell's own copy, so a query the caption matched ("check out")
         put that caption straight back under the card the line above had
         just cleared, which is the duplicate the blanking exists to stop. A
         card is a card whether or not a search is running. */
      if (isCard || !q || typeof m.text !== 'string' || !m.text.toLowerCase().includes(q)) return carded;
      return { ...carded, text: highlightMatches(m.text, dmSearchQuery) };
    });
  }, [dmSourceRows, dmSearchQuery, messagePreview, dmVenueVotes, myDmId, myDmName]);

  // The count line above the stream. Only drawn on a live query, and only when
  // something matched, exactly as it was.
  const dmMatchCount = dmSearchQuery ? dmRows.length : 0;

  /* Scrollback, condition unchanged: only offered when the thread is showing a
     full page, which is the only case where there can be anything behind it,
     and it retires itself the moment the server hands back a short page. A
     search is a filtered view of what is already loaded, so paging behind it
     would be paging into a list the reader cannot see. */
  const dmCanLoadOlder = !dmMessagesLoading && !(showDmChatSearch && dmChatSearch.trim()) && !dmAtTop[selectedDmId] && dmSourceRows.length >= DM_PAGE_SIZE;

  /* THE STATUS LINE, AND WHAT THIS SCREEN IS ENTITLED TO SAY.

     This block used to end "there is no delivered and no opened on the wire
     yet, so the ladder stops at Sending". Migration 065 and commit 2bcdc55
     put both on the wire: `direct_messages` carries `delivered_at` and
     `opened_at`, GET /api/dm/:userId puts the resulting word on the viewer's
     OWN rows as `status`, and `dm_delivered` / `dm_opened` move it while the
     thread is open. Nothing on the client asked for any of it, so for a while
     the feature existed on both sides of the wire and on no screen.

     THE TWO CLIENT-OWNED STATES STAY PER ROW, unchanged. Both are asked of
     every row, not just the last one, and neither is a receipt. Send while
     offline so it fails, reconnect, send again, and both are yours on the same
     day, so they are one run with the failed row in the middle; asking only
     about the last row would leave that one dimmed with no Retry and no
     Remove. Sending is the same fact about a different row: two messages can
     be in flight at once, and each is the one that has not landed. Pinning it
     to "the last own row" also attached it to the wrong message during a
     search, because the row it found was the last own row that MATCHED the
     query rather than the one still on the wire. MessageGroup draws a non-last
     row's status under that row for exactly this.

     THE THREE SERVER STATES ARE NOT PER ROW. They belong to the conversation
     and appear once, under your last own message, which is what StatusLine's
     header describes: the word goes when the other person's next message
     arrives, because there is now a newer thing on the screen than your
     receipt.

     NO `openedBy` HERE, and that is not an omission. A DM has one recipient,
     so "Opened" is the whole of what there is to say and the server sends no
     name list on this route. The flock twin's roster arithmetic has nothing to
     do on a thread with one counterparty. */
  const lastDmThreadRow = dmSourceRows[dmSourceRows.length - 1];
  /* Off the thread, not off the rows being drawn: a search filters the stream
     and must not move a receipt. */
  const dmReceiptRowId = lastDmThreadRow && lastDmThreadRow.sender === 'You'
    && !lastDmThreadRow.pending && !lastDmThreadRow.failed && !lastDmThreadRow.waiting
    ? lastDmThreadRow.id
    : null;

  const renderDmStatus = (m) => {
    if (!m) return null;
    if (m.failed) {
      return (
        <StatusLine
          status="failed"
          onRetry={() => retryFailedDm(selectedDmId, originalDmRow(m))}
          onRemove={() => discardFailedDm(selectedDmId, originalDmRow(m))}
        />
      );
    }
    // An unsend this reader tapped, still on the wire (App.js handleUnsendDm).
    if (m.unsending) return <StatusLine status="unsending" />;
    if (m.pending) return <StatusLine status="sending" />;
    if (m.waiting) return <StatusLine status="waiting" />;
    if (m.id !== dmReceiptRowId) return null;
    /* Straight off the row, with no derivation and no default. The server sets
       `status` on the viewer's own rows only, so an incoming message has none
       and could never grow one here; a row stored before 065 has none either,
       because that migration backfills nothing on purpose. Both draw the empty
       live region StatusLine keeps mounted rather than a word. */
    if (!m.status) return null;
    return <StatusLine status={m.status} />;
  };

  /* A shared venue, as a message. The module owns the card; this decides what
     the card's one action does, and here that is the vote it has always been.
     VenueCardRow's `surface` picks the WORD on that action, Vote in a flock
     and Pin in a DM, and the plan's DM pin is not reachable from this screen:
     no pin handler is among its props. Naming the button Pin while it writes a
     vote would be the lie, so the default stands and the button says Vote. The
     whole card opens the place, which is what View Details did. */
  const renderDmCard = (m) => {
    if (!(m.message_type === 'venue_card' && m.venue_data)) return null;
    const vd = m.venue_data;
    /* THE ROW, NOT THE SCREEN. MessageRow is React.memo over the row, so a
       vote read off `dmVenueVotes` here never reached a card whose row had
       not moved. voteOnDmCard, where the rows are dressed, has the whole
       account; the tap handler below still reads the live tally, because it
       runs at event time and writes the next one. */
    const iVoted = !!(m.vote && m.vote.active);
    const tallyCount = m.vote ? m.vote.count : 0;
    /* A long press fires at 350ms and the browser still dispatches a click on
       release, so a press held over this card would open the venue, or cast a
       vote, underneath the menu the press just asked for. MessageRow spends
       that click for the controls it owns (the photo, the quote, the reaction
       pills); the card is the parent's, so the parent spends it, and the test
       is simply whether this row's menu is the one now open. */
    const pressOpenedTheMenu = () => showDmReactionPicker === m.id;
    return (
      <VenueCardRow
        venue={vd}
        actionActive={iVoted}
        count={tallyCount}
        /* The card is presentational and has no BASE_URL, so the path resolver
           is handed in, the same way the flock side hands it in. A venue_data
           photo is routinely a relative /api/ path, and an unresolved one is a
           broken image rather than a picture. The placeholder goes with it, so
           a photo that dies lands on the app's own bird rather than the card's
           map pin. */
        resolvePhoto={resolveVenuePhoto}
        placeholder={VENUE_PHOTO_PLACEHOLDER}
        /* NOTHING TO OPEN MEANS NO CONTROL. This used to be given every time
           and check inside, so a card with no place_id announced itself as a
           button and answered the tap with nothing. */
        onOpen={vd.place_id ? () => {
          if (pressOpenedTheMenu()) return;
          leaveDmScreen();
          setVenueDetailReturnTo({ tab: 'chat', screen: 'dmDetail', dmId: selectedDmId });
          setCurrentTab('explore');
          setCurrentScreen('main');
          // No photo in the seed: a card keeps no credit for its photo, and
          // the sheet draws a Places photo with its credit or not at all, so
          // it shows its map until the details answer with credited photos.
          setTimeout(() => {
            openVenueDetail(vd.place_id, { name: vd.name, formatted_address: vd.addr, place_id: vd.place_id, rating: vd.stars || vd.rating }, { panMap: true });
          }, 500);
        } : undefined}
        onAction={() => {
          if (pressOpenedTheMenu()) return;
          const vName = vd.name;
          const vId = vd.place_id;
          const me = { id: authUser?.id, name: authUser?.name };
          // Same capture as the panel's own vote button: this card is the third
          // way into the same tally and it rolled back no further than the
          // other two did.
          const previousVotes = dmVenueVotes;
          const existing = dmVenueVotes.find(v => v.venue_name === vName);
          if (existing && votedFor(existing, me)) return;
          setDmVenueVotes(prev => moveMyVote(prev, vName, vId, me));
          if (commitDmVote(vName, vId, previousVotes, "Your vote didn't save.")) trackDmVenueVote();
        }}
      />
    );
  };

  /* MESSAGE ACTIONS. The trigger moved from a tap on the bubble to a long
     press, which MessageRow reports through onLongPress with the message and
     the row's own bounding rect. The open menu is still identified by the
     app shell's `showDmReactionPicker`, so leaving the screen and every other
     thing that already closed it still does; only the rect is local, because a
     screen coordinate is not app state and cannot be anything but stale by the
     time anyone else reads it. */
  const [dmActionRect, setDmActionRect] = React.useState(null);

  /* THE KEYBOARD DOCK, and the DM half of decision 4: the keyboard is up when
     the thread opens, the caret is in the field, the bar rides on top of the
     keys and nothing jumps. It was wired to neither screen until 2026-09-05,
     so `hooks/useKeyboardComposer.js` sat finished, documented and tested with
     no caller but its own test.

     THE THREE TRAPS, WRITTEN OUT IN FULL IN ChatDetail.js AND NAMED HERE.
     The committed inset is spent on this column and never on MessageList's
     own `bottomInset`, because that prop pads the inside of the scroller and
     leaves its box running on behind the keys, which hides messages from
     anyone who scrolls up; spending it in both places makes the two insets
     add. `boxSizing` travels with the padding because this app has no global
     box-sizing reset, and on a content box the padding would land outside the
     `height: 100%` and push the composer off the bottom of the phone. And
     every sheet on this screen stays a sibling of the bar, because a
     transformed element is the containing block for a fixed descendant.

     WHAT THIS SCREEN ANSWERS THAT THE FLOCK ONE DOES NOT. A blocked pair. The
     composer is not drawn at all down there, so there is no field to focus and
     no bar to lift, and the gate that already does that is the whole answer:
     nothing here withholds focus from a composer it has drawn. The pair with
     no connection yet is the opposite case and keeps a live field on purpose,
     per settled decision 5, because the first message is what carries the
     friend request, so it is focused like any other. */
  const keyboard = useKeyboardComposer();

  // Back to the list, shared by the header arrow and the swipe from the left
  // edge so the two cannot leave differently. Same order the arrow always
  // used: the screen changes, then the thread's shared state is cleared.
  const leaveToList = () => { setCurrentScreen('main'); leaveDmScreen(); };
  // From anywhere on the screen, not only the edge (the hook's decision 7).
  const edgeBack = useEdgeSwipeBack(leaveToList, { anywhere: true });
  // A pull down on the grabber or header of the vote sheet closes it, the
  // same close its X uses (hooks/useSheetDrag.js).
  const dmVoteSheetDrag = useSheetDrag(() => setShowDmVotePanel(false));

  /* THE COMPOSER'S OWN COPY OF THE DRAFT.
     App.js owns this field: `handleDmInputChange` writes the shared
     `chatInputRef`, emits typing and sets `chatInputHasText`, and the input
     that stood here was uncontrolled so it never had to hold a string.
     ChatInputBar is controlled, so the screen holds one and forwards every
     change on to App.js's handler in the shape that handler was written for.

     It is cleared on the FALLING EDGE of chatInputHasText, never on the value
     itself. A send, a photo going out and every exit on this screen all empty
     the box through App.js, and none of those is a change event this screen
     can see. Clearing on the value instead would rub out the space somebody
     typed before a venue name. */
  /* NOT STATE ON THIS SCREEN. The text sits in a store that only
     ChatInputBar listens to (lib/draftStore.js), so a keystroke re-renders the
     bar and not the thread. */
  const dmDraftStoreRef = React.useRef(null);
  if (!dmDraftStoreRef.current) dmDraftStoreRef.current = createDraftStore('');
  /* What the box holds right now, readable from the effect below and from the
     send. Every write to the draft goes through writeDmDraft so the two cannot
     drift. */
  const dmDraftRef = React.useRef('');
  const writeDmDraft = React.useCallback((next) => {
    dmDraftRef.current = next;
    dmDraftStoreRef.current.set(next);
  }, []);
  const dmHadTextRef = React.useRef(false);
  React.useEffect(() => {
    /* THE FALLING EDGE IS NOT ONLY App.js CLEARING THE BOX, which is what the
       comment above used to assume. It said chatInputHasText is `!!value`, so a
       box of spaces would stay truthy and produce no edge. That was wrong:
       App.js computes `!!e.target.value.trim()`, so typing "  hello" and
       backspacing down to two spaces ALSO drops the flag, and this effect then
       wiped the spaces the person had just typed. The exact case the comment
       claimed to protect was the one it broke.

       So the edge alone is not enough. Clear only when the local mirror still
       holds real text, which means the box was emptied by App.js on a send, a
       photo going out or an exit, none of which this screen sees as a change
       event. A mirror holding nothing but whitespace means the person typed
       that whitespace, and it is theirs to keep. */
    const mirrorHasRealText = dmDraftRef.current.trim().length > 0;
    if (dmHadTextRef.current && !chatInputHasText && mirrorHasRealText) writeDmDraft('');
    dmHadTextRef.current = chatInputHasText;
  }, [chatInputHasText, writeDmDraft]);

  /* chatInputHasText is `!!value` in App.js, so a boxful of spaces is truthy
     there. This is the other half of the AND: what the field actually holds.
     Both are needed, because only App.js sees a clear it performed itself and
     only this screen sees what was typed. */
  const [dmComposerHasRealText, setDmComposerHasRealText] = React.useState(false);
  const canSendDmText = chatInputHasText && dmComposerHasRealText;

  /* The "+" at the right of the bar. New UI with nothing behind it in App.js,
     so it is local: it opens the sheet holding the composer controls that have
     no slot of their own on the bar. */
  const [dmPlusOpen, setDmPlusOpen] = React.useState(false);
  const openDmActions = (m, detail) => {
    setDmActionRect(detail && detail.rect ? { top: detail.rect.top, bottom: detail.rect.bottom } : null);
    setShowDmReactionPicker(m.id);
  };
  const closeDmActions = () => {
    setShowDmReactionPicker(null);
    setDmActionRect(null);
  };
  const dmActionMessage = showDmReactionPicker == null ? null : (dmRowsById.get(showDmReactionPicker) || null);

  /* Below the row if the sheet fits under it, above it if not, and centred
     when a press arrived without a rect (the keyboard door reports one, a
     synthetic event in a test may not). Menu height is the 44 target plus its
     padding, so 56 is the box it needs to clear. */
  const dmActionTop = (() => {
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 640;
    if (!dmActionRect) return Math.max(12, Math.round(viewportH / 2) - 28);
    const below = dmActionRect.bottom + 8;
    if (below + 56 <= viewportH) return below;
    return Math.max(12, dmActionRect.top - 64);
  })();

  // Swipe right to reply, and the tap on Reply in the menu, are the same act.
  // The row handed back is the shell's own, never the display copy. Only a
  // row somebody can reply to (canQuote): a quote of a bubble still sending
  // or one that failed carries its 'temp-' id, which send_dm drops without a
  // word, so the reply failed after eight seconds and on every retry.
  const startDmReply = (m) => {
    const row = originalDmRow(m);
    if (canQuote(row)) setDmReplyingTo(row);
    closeDmActions();
  };

  /* A reaction, tapped: a pill under a message, or an emoji in the long-press
     menu. groupReactions, the same helper the flock side uses, so a DM
     reaction read back from history keeps the id of who left it and ownership
     is compared as a string: the REST history hands user_id back as a number
     while the live socket hands it back as a string, so strict equality
     answered false for your own reaction after a reload.

     ON THE TAP, AND PUT BACK IF THE SERVER SAYS NO: the flock toggle's
     contract (App.js addReactionToMessage). The pill used to move only when
     the server's echo came back, so on a slow network the tap did nothing
     visible, and over the socket a refusal (a block, a takedown) came back as
     nothing at all and the tap just vanished. The write goes over REST
     because REST answers: only a refusal undoes the tap, and the undo takes
     back this tap alone, so a reaction the other person left meanwhile stays.
     The server still echoes the change to every device on the account, and
     App.js's listener finds the pill already as drawn.

     One write per pill at a time (dmReactionBusyRef), so a second tap cannot
     cross the first on the wire. A row the server has not stored yet has no
     id a reaction can name, so that tap says so instead of drawing a pill the
     echo would drop. */
  const dmReactionBusyRef = React.useRef(new Set());
  const toggleDmReaction = (emoji, m) => {
    const otherUser = selectedDmId;
    const messageId = m && m.id;
    if (!(typeof messageId === 'number' && Number.isInteger(messageId) && messageId > 0 && messageId <= 2147483647)) {
      showToast('You can react once the message sends.', 'info');
      return;
    }
    const myId = authUser?.id;
    if (myId == null) return;
    const g = groupReactions(m.reactions).find((r) => r.emoji === emoji) || { emoji, userIds: [] };
    const busyKey = `${messageId}:${g.emoji}`;
    if (dmReactionBusyRef.current.has(busyKey)) return;
    const mine = g.userIds.some((id) => String(id) === String(authUser?.id));
    const isMyRow = (r) => !!r && r.emoji === g.emoji && String(r.user_id) === String(myId);
    const before = originalDmRow(m).reactions || [];
    const at = before.findIndex(isMyRow);
    const myRow = at === -1 ? { emoji: g.emoji, user_id: myId, user_name: authUser?.name || 'You' } : before[at];
    const take = (list) => list.filter((r) => !isMyRow(r));
    const put = (list) => (list.some(isMyRow) ? list
      : at === -1 ? [...list, myRow] : [...list.slice(0, at), myRow, ...list.slice(at)]);
    const editReactions = (edit) => setDirectMessages((prev) => prev.map((d) => (
      String(d.userId) === String(otherUser)
        ? { ...d, messages: (d.messages || []).map((x) => (x.id === messageId ? { ...x, reactions: edit(x.reactions || []) } : x)) }
        : d
    )));
    editReactions(mine ? take : put);
    dmReactionBusyRef.current.add(busyKey);
    (mine ? removeDmReaction(messageId, g.emoji) : addDmReaction(messageId, g.emoji))
      .catch((err) => {
        // The same account on another device got there first: an add
        // answered "Already reacted" means the reaction is on the server, and
        // a remove answered 404 means it is already gone. Both are what the
        // tap drew, so nothing goes back.
        const alreadyThere = !mine && err?.status === 400 && /already reacted/i.test(err?.message || '');
        const alreadyGone = mine && err?.status === 404;
        if (alreadyThere || alreadyGone) return;
        editReactions(mine ? put : take);
        if (err?.sessionExpired) return;
        showToast(userMessage(err, mine ? "Removing your reaction didn't save. Try again." : "Your reaction didn't save. Try again."), 'error');
      })
      .finally(() => { dmReactionBusyRef.current.delete(busyKey); });
  };

  /* THE SEVEN PROPS MessageList FORWARDS INTO A MEMOISED MessageRow.
     Each keeps a fixed identity so the memo can actually reject a re-render,
     while still running this render's closure. Declared here, after every body
     they call, so nothing is referenced before it exists, and unconditionally
     above the return so they are never called behind a branch.

     Without them the memo boundary was decorative: the draft was state in
     this component then, so every character typed re-ran this body, handed
     MessageRow seven new function identities, and reconciled the whole thread.
     The draft is in a store now (lib/draftStore.js) and a keystroke no longer
     re-runs this body, but anything else that does still meets the memo. */
  const stableDmColour = useStableFn((run) => (run.isMine ? DM_OWN_COLOUR : DM_FRIEND_COLOUR));
  /* THE TWO RENDERERS MessageRow CALLS WHILE IT RENDERS, and why they are
     the one pair here that does not go through useStableFn.

     That hook's own header names the gap it does not cover: it installs its
     ref in a layout effect, so a call made DURING RENDER reads the PREVIOUS
     commit's closure. The five wrappers around these fire on a touch or a
     tap, by which time the effect has run. These two are called by
     MessageGroup and MessageRow as they render, and so were always one
     commit behind, which the memoised row array turned from waste into a
     wrong answer: the render after, which used to redraw everything with a
     current closure, now redraws nothing.

     The receipt is where it showed. A send puts a pending row last, so that
     render's `dmReceiptRowId` is null. The echo replaces the row with the
     real one and re-renders it, and the status it drew came from the closure
     of the render BEFORE, where the receipt id was null, so Sent never
     appeared under a message the server had just acknowledged.

     So the identity is stable the same way a useStableFn wrapper is (an
     empty-dep useCallback, which is all React.memo compares), and the body
     is reached through a ref THIS render writes, a few lines down and before
     any child of this component renders. The flock screen does the same at
     its renderCardRef. */
  const renderCardRef = React.useRef(null);
  const renderStatusRef = React.useRef(null);
  const stableDmCard = React.useCallback((m) => (renderCardRef.current ? renderCardRef.current(m) : null), []);
  const stableDmStatus = React.useCallback((m) => (renderStatusRef.current ? renderStatusRef.current(m) : null), []);
  const stableDmLoadOlder = useStableFn(() => loadOlderDms(selectedDmId, oldestServerId(dmSourceRows)));
  const stableDmLongPress = useStableFn((m, detail) => openDmActions(m, detail));
  const stableDmSwipeReply = useStableFn((m) => startDmReply(m));
  const stableDmOpenImage = useStableFn((m) => openImageViewer(originalDmRow(m)));
  const stableDmReactionTap = useStableFn((emoji, m) => toggleDmReaction(emoji, m));

  /* THE TWO BODIES, INSTALLED DURING RENDER. The block above has the whole
     reason: a layout effect would hand the stream the closure from the commit
     before this one. Every child of this component renders after this line,
     so a row drawn in this render is drawn by this render. */
  renderCardRef.current = renderDmCard;
  renderStatusRef.current = renderDmStatus;

  return currentScreen === 'dmDetail' && selectedDm && (
    /* The keyboard's committed height, spent once, on this column. The padding
       is what puts the bar and the bottom of the stream above the keys; the
       border box is what keeps that padding inside the 100% rather than
       hanging it off the end of the phone. Both are `0px` and a no-op with the
       keyboard down. */
    <div key="dm-detail-screen" ref={edgeBack} className="screen-enter" style={{ display: 'flex', flexDirection: 'column', height: '100%', boxSizing: 'border-box', paddingBottom: keyboard.bottomInset, backgroundColor: 'var(--bg-card-solid)' }}>
      {/* Header */}
      <div style={{ padding: '6px 10px 5px 4px', background: colors.navyBg, flexShrink: 0, boxShadow: '0 2px 10px rgba(0,0,0,0.1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button aria-label="Back" className="hit44" onClick={leaveToList} style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', background: 'none', border: 'none', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft('white', 20)}</button>
          {/* The avatar opens the person card. The overflow menu already carries
              report/block for this thread, but the face is where people reach
              first, and it is the same control the roster now has.
              No overflow:hidden on the button: it would clip .hit44's pseudo
              hit box, and at 34px the 44pt target is the whole point of the
              class. The <img> already rounds itself. */}
          <button
            className="hit44"
            aria-label={`About ${selectedDm.name}`}
            onClick={() => openUserProfile({ id: selectedDmId, name: selectedDm.name, image: selectedDm.image })}
            style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)', border: 'none', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-label)', fontWeight: '600', color: 'white', flexShrink: 0, cursor: 'pointer' }}
          >
            {selectedDm.image ? <img src={selectedDm.image} alt="" style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : (selectedDm.name?.[0]?.toUpperCase() || '?')}
          </button>
          <h2 style={{ flex: 1, fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontWeight: '600', color: 'white', fontSize: 'var(--t-title)', margin: 0, lineHeight: '1.3', minWidth: 0 }}>{selectedDm.name}</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
            {/* THE RAIL AND ITS "Features" PILL STOOD HERE, and went the same
                way as the flock chat's on 2026-09-05. Snapchat's chat header
                is a name and three small glyphs; everything else is behind the
                plus, which is the control the thumb is already on.

                Venue voting and Search in chat are tiles in ComposerPlusSheet
                now. Neither was dropped, and leaving this rail here while the
                flock's went would have given the two threads different
                headers for no reason a person could work out. */}
          </div>
          <div style={{ position: 'relative', flexShrink: 0 }}>
            <button aria-label="More options" className="hit44" onClick={() => setShowDmMenu(!showDmMenu)} style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(255,255,255,0.15)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.moreVertical('white', 16)}</button>
            {showDmMenu && (
              <div style={{ position: 'absolute', top: '38px', right: 0, backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', minWidth: '200px', zIndex: 60, overflow: 'hidden', border: '1px solid var(--border-subtle)' }}>
                <button className="hit44 glass-btn" onClick={() => { setShowDmMenu(false); setModerationTarget({ userId: selectedDmId, userName: selectedDm.name, contentType: 'profile' }); }} style={{ width: '100%', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: '10px', border: 'none', borderBottom: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>
                  <span aria-hidden style={{ display: 'inline-flex' }}>{Icons.flag('currentColor', 15)}</span> Report or block {selectedDm.name}
                </button>
                <button className="hit44 glass-btn glass-danger" onClick={() => { setShowDmMenu(false); setShowDeleteDmConfirm(true); }} style={{ width: '100%', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: '10px', border: 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-body)', fontWeight: '600', color: '#EF4444' }}>
                  {Icons.x('#EF4444', 16)} Delete Conversation
                </button>
              </div>
            )}
          </div>
        </div>
        {/* SAID ONLY WHEN SOMETHING IS WRONG. It read "online" under the other
            person's name whenever THIS phone was connected, and there is one
            way to read that: they are here. It never knew. */}
        {connectionState !== 'online' && <div style={{ display: 'flex', alignItems: 'center', gap: '5px', paddingLeft: '80px', marginTop: '2px' }}>
          {/* THE HEADER SAYS ONE THING: that this phone is not connected.
              It used to say three, and the other two were already being said
              somewhere else at the same moment. Typing is drawn by TypingRow
              above the composer, which is where the eye is and where Snapchat
              puts it, so the header line was a second copy firing on the same
              socket event. A live location share is drawn by the chip
              ChatInputBar draws over the field, which also carries the Stop,
              so the header was a third copy of that one after the banner.
              Saying the same thing twice does not make it clearer, it makes a
              reader check whether they are two different things. */}
          <span style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.55)', fontWeight: '500' }}>{connectionState === 'offline' ? 'You are offline' : 'reconnecting...'}</span>
        </div>}
      </div>

      {/* Dismiss DM menu */}
      {showDmMenu && <div onClick={() => setShowDmMenu(false)} style={{ position: 'absolute', inset: 0, zIndex: 55 }} />}

      {/* Chat search bar */}
      {showDmChatSearch && (
        <div style={{ padding: '8px 14px', backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--divider)', display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
          <SearchInputLocal aria-label="Search messages" inputRef={dmChatSearchRef} type="text" initialValue={dmChatSearch} onCommit={setDmChatSearch} placeholder="Search messages..." style={{ flex: 1, padding: '8px 12px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)', border: 'none', fontSize: 'var(--t-label)', outline: 'none' }} />
          {dmChatSearch && <button aria-label="Clear search" className="hit44" onClick={() => setDmChatSearch('')} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>{Icons.x(colors.textSecondary, 14)}</button>}
        </div>
      )}

      {/* The match count. It used to be the first thing inside the scroller,
          which meant it scrolled away from the field that produced it; the
          stream is the module's now, so it sits under the search bar where it
          answers the query it belongs to. Same condition as before: a live
          query, and something to count. */}
      {showDmChatSearch && dmChatSearch.trim() && dmMatchCount > 0 && (
        <div style={{ textAlign: 'center', padding: '8px 12px 0', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0 }}>
          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-card)', padding: '4px 12px', borderRadius: 'var(--r-md)' }}>
            {dmMatchCount} matching messages
          </span>
        </div>
      )}

      {/* KNOW WHEN THEY ANSWER. The notifications row of a plan's chat
          (screens/ChatDetail.js) and of Add Friends, under the same rules: the
          phone has not answered, the row has not been tapped before on this
          device (one flag for all three, so the question is put once), and
          there is something to be told about. Here that is a message this
          person has sent, which is the first thing somebody who accepted a
          request, and so never sent one, is ever waiting on. Not drawn for a
          blocked pair or one that is not connected yet, where no reply can
          come. The system prompt is reached
          from the button and from nothing else. */}
      {dmSentOne && !dmBlocked[String(selectedDmId)] && !dmNotConnected[selectedDmId]
        && notifStatus !== 'granted' && notifStatus !== 'denied'
        && notifStatus !== 'unsupported' && !notifAskDismissed && (
        <div style={{ padding: '10px 14px', background: 'var(--bg-primary)', borderBottom: `1px solid ${colors.creamDark}`, flexShrink: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            {Icons.bell(colors.navy, 18)}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>Know when they answer</p>
            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '1px 0 0' }}>Flock can tell you when they reply here.</p>
          </div>
          <button
            type="button"
            className="hit44 glass-btn glass-navy"
            onClick={(e) => {
              confirmClick(e);
              dismissNotifAsk();
              requestNotificationPermission().then((token) => {
                trackNotificationPermission(token ? 'granted' : getNotificationStatus(), 'dm');
                if (token) { setNotifStatus('granted'); showToast('Notifications are on.'); }
                else {
                  // The status Settings draws too. A grant with no token
                  // (Brave fails every registration) is not on.
                  setNotifStatus(pushSetupStatus(getNotificationStatus()));
                  showToast("Notifications aren't on. Check your device settings.", 'error');
                }
              }).catch(() => showToast("Notifications aren't on. Check your device settings.", 'error'));
            }}
            style={{ padding: '8px 14px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', flexShrink: 0 }}
          >
            Continue
          </button>
        </div>
      )}

      {/* Location sharing indicator */}
      {dmSharingLocation && (
        <div style={{ padding: '8px 14px', backgroundColor: 'var(--nest-hero-bg)', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
          <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', margin: 0, flex: 1 }}>Sharing your location with {selectedDm.name}</p>
          {dmMemberLocation && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--nest-hero-meta)', fontWeight: '500' }}>{selectedDm.name} sharing too</span>}
          <button className="hit44" onClick={() => { dmStopSharingLocation(dmSharingLocation); setDmSharingLocation(null); }} style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', border: '1px solid rgba(255,255,255,0.3)', background: 'rgba(255,255,255,0.15)', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Stop</button>
        </div>
      )}

      {/* THE PINNED PLACE, IN ONE 36pt STRIP.
          What stood here was a two-branch block that always drew something. A
          pinned venue got a 73pt banner: a 52px photo with its own drop shadow,
          the name, a star rating, the address, and two buttons (Map, Change).
          No pinned venue got a 61pt dashed-tile card reading "Add a Venue" over
          "Pick a spot on the map". So a DM spent 61 to 73pt of the screen on
          the venue before a single message, whether or not there was a venue,
          and the thread you opened to read was pushed down by a card about
          something else. The reference app spends zero there. This is 36 when
          there is a place, and nothing at all when there is not.

          WHAT THE STRIP STOPPED DRAWING, and why that is not a loss. The
          rating, the address and the big photo are facts about the venue, and
          the venue has a page. The strip is a pointer to that page, not a copy
          of it: tapping it lands you on the place with all three. Repeating
          them here cost 37pt of every conversation to save one tap on a screen
          nobody opened to read an address.

          THERE IS AN UNPIN NOW, and the note that stood here is why there
          was not one. It read: "NO UNPIN, AND THAT IS DELIBERATE ... there is
          no unpin anywhere in this product: no handler among this screen's
          props, no setter to clear dmPinnedVenue from here, and no route or
          socket event behind it. A menu item that cannot unpin is the dead
          control DESIGN-STANDARD rule 5 bans, so it is not drawn."

          Every word of that was true and the conclusion was right: PinStrip
          draws only the items it is handed a callback for, so withholding the
          callback was the honest thing to do with a missing feature. What it
          described was not a design decision about pins, though. It was a
          one-way door. dm_pinned_venues UPSERTS on the pair, so a pin could be
          replaced forever and never cleared, and once a DM had one that 36pt
          strip was in the conversation for good. "Change place is how a wrong
          pin is corrected" only answers the case where you still want A pin.

          So the missing half was built rather than explained again: DELETE
          /api/dm/:userId/pinned-venue, the same event carrying a null name so
          both sides clear, and the handler above. Anyone in the pair may
          unpin, which is the rule the flock's message pins follow, because a
          shared strip only its author can clear is one somebody can fill and
          walk away from.

          THE PHOTO GOES THROUGH THE RESOLVER. Two of the four places that write
          dmPinnedVenue in App.js already resolve the URL and two hand over
          whatever the venue payload carried, which is routinely a relative
          /api/ path. The old banner used the raw value and showed a broken
          image for those two; resolving here is the same call VenueCardRow gets
          for the same reason. A missing or unresolvable photo falls through to
          the strip's own map-pin glyph rather than to a gap. */}
      <PinStrip
        model={dmPinnedVenue ? {
          kind: 'venue',
          name: dmPinnedVenue.name,
          // A Google photo only where the strip's tap reaches the venue's
          // sheet, which credits it; the place id is also what puts Google's
          // attribution beside "Pinned".
          thumbUrl: dmPinnedVenue.place_id ? resolveVenuePhoto(dmPinnedVenue.photo_url) : null,
          placeId: dmPinnedVenue.place_id || null,
        } : null}
        onOpen={openPinnedVenueOnMap}
        onChangePlace={pickAPlaceForThisDm}
        onUnpin={() => unpinDmVenueNow(selectedDmId)}
      />

      {/* Vote panel. It is NOT identical to the flock's, which is what the
          sentence that stood here for months claimed, and that claim is how the
          missing rollback below hid: the flock votes over REST and reconciles
          against the response, this votes over a socket emit and reconciles
          against whether the emit went out. See commitDmVote. */}
      {showDmVotePanel && (() => {
        /* Me by account, and by name for an older server's tally that lists
           names alone (lib/dmVoteMine.js). Two people may share a name, so
           the count is of accounts too. */
        const me = { id: authUser?.id, name: authUser?.name };
        const totalVoters = votersCounted(dmVenueVotes);
        const myVote = dmVenueVotes.find(v => votedFor(v, me))?.venue_name || null;
        const pinnedName = dmPinnedVenue?.name || null;

        const handleDmQuickVote = (venueName, venueId) => {
          // Captured before the optimistic rewrite below, so a send that never
          // left the device has something to put back. See commitDmVote.
          const previousVotes = dmVenueVotes;
          const existing = dmVenueVotes.find(v => v.venue_name === venueName);
          if (existing && votedFor(existing, me)) return; // already voted here
          // Mine moves: off the option that held it, onto this one (made new
          // if nobody had voted for it).
          setDmVenueVotes(moveMyVote(dmVenueVotes, venueName, venueId, me));
          if (commitDmVote(venueName, venueId, previousVotes, "Your vote didn't save.")) trackDmVenueVote();
        };

        const handleDmUnvote = () => {
          const previousVotes = dmVenueVotes;
          setDmVenueVotes(takeBackMyVote(dmVenueVotes, me));
          if (myVote) commitDmVote(myVote, dmVenueVotes.find(v => v.venue_name === myVote)?.venue_id, previousVotes, "Clearing your vote didn't save.");
        };

        const votesWithPinned = pinnedName && !dmVenueVotes.find(v => v.venue_name === pinnedName)
          ? [{ venue_name: pinnedName, venue_id: dmPinnedVenue?.place_id, vote_count: 0, voters: [], isPinned: true }, ...dmVenueVotes]
          : dmVenueVotes.map(v => ({ ...v, isPinned: v.venue_name === pinnedName }));
        const sortedVotes = [...votesWithPinned].sort((a, b) => {
          if (a.isPinned && !b.isPinned) return -1;
          if (b.isPinned && !a.isPinned) return 1;
          return parseInt(b.vote_count || 0) - parseInt(a.vote_count || 0);
        });
        const suggestedVenues = popularVenues.filter(v => !votesWithPinned.find(fv => fv.venue_name === v.name)).slice(0, 8);

        return (
          <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 50 }}>
            <DialogBehavior onClose={() => setShowDmVotePanel(false)} label="Vote on a venue" />
            {/* SAFE-AREA rule 1: the last row sat in the home indicator strip
                under a flat 20px. Same fix as the flock chat's vote sheet. */}
            <div ref={dmVoteSheetDrag.sheetRef} className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '80%', overflowY: 'auto' }}>
              {/* Header, and the handle: a grabber and the header row, run out
                  to the edges of the sheet, as on the vote sheet in the flock
                  chat. */}
              <div className="sheet-grab" {...dmVoteSheetDrag.handleProps} style={{ margin: '-20px -20px 0', padding: '12px 20px 0' }}>
              <div aria-hidden="true" style={{ width: '40px', height: '4px', backgroundColor: 'var(--pill-bg)', borderRadius: '2px', margin: '0 auto 12px' }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <div>
                  <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>{Icons.vote(colors.navy, 20)} Vote for a venue</h2>
                  {/* The tally is a count of other people, so it is only
                      printed when the read that produced it landed. */}
                  {!dmVenueVotesError && (
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>{totalVoters} vote{totalVoters !== 1 ? 's' : ''} cast{myVote ? ` · You voted for ${myVote}` : ''}</p>
                  )}
                </div>
                <button aria-label="Close" className="hit44" onClick={() => setShowDmVotePanel(false)} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 18)}</button>
              </div>
              </div>

              {/* A failed read is said once, above the list, because the list
                  can be non empty on a failure: the pinned venue is added to
                  it locally and would otherwise sit there under a tally of
                  zero that nobody measured. */}
              {dmVenueVotesError && (
                <BirdNote
                  layout="row"
                  size={48}
                  role="alert"
                  body={dmVenueVotesError}
                  style={{ padding: '14px', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', marginBottom: '12px' }}
                  action={<button className="hit44 glass-btn glass-navy" onClick={() => loadDmVenueVotes(selectedDmId)} style={{ padding: '8px 14px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Try again</button>}
                />
              )}

              {/* Current votes */}
              {sortedVotes.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
                  {sortedVotes.map((v, idx) => {
                    const isMyVote = votedFor(v, me);
                    const voteCount = parseInt(v.vote_count || 0);
                    const votePercent = totalVoters > 0 ? Math.round((voteCount / totalVoters) * 100) : 0;
                    const isLeading = !v.isPinned && idx === 0 && voteCount > 0;
                    const iconBg = v.isPinned
                      ? colors.navyBg
                      : isLeading ? colors.steel : `${colors.navy}1F`;
                    /* THE DEAL THIS READER'S VENUE PAGE LEADS WITH, when the
                       venue has one for them. The server decides it per person
                       (backend sockets/handlers.js dmVotesFor), so a drink deal
                       never arrives for a reader it may not reach, whatever the
                       other person is shown. This list is the server's rows as
                       sent, so the shape is checked here (dealOf), and a row
                       the server sent no deal with, the pinned place added
                       above included, draws none. The row's name is read off
                       its content, so the line drawn inside is said in it too,
                       as on the flock's poll card and plan screen. */
                    const deal = dealOf(v.deal);
                    return (
                      <button key={v.venue_name} className="hit44 glass-btn glass-secondary" onClick={(e) => { confirmClick(e); isMyVote ? handleDmUnvote() : handleDmQuickVote(v.venue_name, v.venue_id); }} style={{ width: '100%', textAlign: 'left', padding: '12px 14px', borderRadius: 'var(--r-md)', border: v.isPinned ? `2px solid ${colors.navy}` : isMyVote ? `2px solid ${colors.navy}` : '1.5px solid var(--border-default)', backgroundColor: v.isPinned ? `${colors.navy}05` : isMyVote ? `${colors.navy}06` : 'var(--bg-card-solid)', cursor: 'pointer', position: 'relative', overflow: 'hidden', transition: 'opacity 0.2s' }}>
                        {/* Progress bar background */}
                        <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${votePercent}%`, backgroundColor: isMyVote ? `${colors.navy}10` : 'var(--bg-tertiary)', transition: 'width 0.4s ease', borderRadius: 'var(--r-md)' }} />
                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', background: iconBg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            {v.isPinned ? Icons.mapPin('white', 16) : isLeading ? Icons.flame('#fff', 18) : Icons.mapPin(colors.navy, 16)}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <h4 style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.venue_name}</h4>
                              {v.isPinned && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', backgroundColor: colors.navyBg, padding: '1px 6px', borderRadius: 'var(--r-xs)', flexShrink: 0 }}>Pinned</span>}
                              {isLeading && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel, backgroundColor: `${colors.steel}15`, padding: '1px 6px', borderRadius: 'var(--r-xs)', flexShrink: 0 }}>Leading</span>}
                            </div>
                            {/* The venue's deal, in the venue page's deal style,
                                on one line that truncates: under the name and
                                above who voted, where the flock's vote sheet
                                draws it. */}
                            {deal && <VenueDealLine deal={deal} iconColor={colors.steel} style={{ marginTop: '2px' }} />}
                            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '1px 0 0' }}>{(v.voters || []).length > 0 ? (v.voters || []).join(', ') : 'No votes yet'}</p>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                            {voteCount > 0 && <span style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: isMyVote ? colors.navy : colors.textTertiary }}>{voteCount}</span>}
                            {isMyVote && <div style={{ width: '20px', height: '20px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyBg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.check('white', 12)}</div>}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : !dmVenueVotesError && (
                /* Somebody else may well have voted. Saying nobody has, on the
                   strength of a request that never came back, is the version
                   of this panel that changes what the user does next. */
                <div style={{ padding: '20px', textAlign: 'center', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', marginBottom: '16px' }}>
                  {userLocation ? (
                    <>
                      <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 8px' }} />
                      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: 0, fontWeight: '500' }}>{suggestedVenues.length > 0
                        ? 'No votes yet. Vote for a place below, or share one of your own.'
                        : 'No votes yet. Be the first to suggest a venue!'}</p>
                    </>
                  ) : (
                    /* The DM half of the fix ChatDetail already carries. With no
                       coordinate, suggestedVenues is location-fed and stays
                       empty, so this panel told a fresh account to "be the first
                       to suggest a venue" with nothing to suggest from, and the
                       only other door (Share a venue to chat) then claimed venue
                       search was down. Two screens in a row, both wrong about
                       the cause. Name the real one and open the door to it. */
                    <>
                      <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 8px' }} />
                      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: '0 0 12px', fontWeight: '500' }}>No votes yet. To see places to suggest, Flock needs your location.</p>
                      <button className="hit44 glass-btn glass-secondary" onClick={() => { leaveDmScreen(); setPickingVenueForDm(true); setPickingVenueForCreate(true); setCurrentTab('explore'); setCurrentScreen('main'); }} style={{ padding: '10px 18px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Browse venues on Discover</button>
                    </>
                  )}
                </div>
              )}

              {/* Popular chains nearby */}
              {suggestedVenues.length > 0 && (
                <>
                  {/* Same list, same rule as the flock panel: "nearby" is a
                      claim about distance, and it is only true when a real
                      coordinate produced the list. */}
                  <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-tertiary)', marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{venuesFromLabel ? `Popular in ${venuesFromLabel}` : 'Popular Chains Nearby'}</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {suggestedVenues.map(venue => {
                      /* The row's tap votes, so the photo has its own button
                         to the venue's sheet, laid over it (ThumbToSheet: 12
                         of padding and 1 of border in from the row's edge). A
                         venue with no place id has no sheet and shows the
                         tile instead of a Google photo. */
                      const showPhoto = !!(venue.photo_url && venue.place_id);
                      return (
                        <div key={venue.id || venue.name} style={{ position: 'relative', display: 'flex', flexDirection: 'column' }}>
                          <button className="hit44 glass-btn glass-secondary" onClick={(e) => { confirmClick(e); handleDmQuickVote(venue.name, venue.place_id); }} style={{ width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '10px', transition: 'opacity 0.2s', position: 'relative', overflow: 'hidden' }}>
                            {showPhoto ? (
                              <img src={venue.photo_url} alt="" style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', objectFit: 'cover', flexShrink: 0 }} onError={onVenuePhotoError} />
                            ) : (
                              <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: getCategoryColor(venue.category), display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                {Icons.mapPin('white', 14)}
                              </div>
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{venue.name}</p>
                              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '1px 0 0' }}>{venue.type || venue.category}{venue.stars ? <> · {venue.stars} {Icons.starFilled('currentColor', 12)}</> : ''}{venue.price ? ` • ${venue.price}` : ''}</p>
                            </div>
                            <div style={{ padding: '6px 12px', borderRadius: 'var(--r-sm)', backgroundColor: `${colors.navy}08`, color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', flexShrink: 0 }}>
                              {Icons.vote(colors.navy, 12)} Vote
                            </div>
                          </button>
                          {showPhoto && <ThumbToSheet label={`Open ${venue.name}`} onOpen={() => openListVenue(venue)} left="13px" size="36px" radius="var(--r-sm)" />}
                        </div>
                      );
                    })}
                  </div>
                  {/* Places data off a Google map, so the list ends on Google's
                      attribution (components/ui/GoogleCredit.js), as the
                      Explore list does: when a row came from Google, which its
                      place id says. */}
                  {suggestedVenues.some((v) => v.place_id) && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 2px 0' }}>
                      <GoogleMapsMark />
                    </div>
                  )}
                </>
              )}

              {/* Browse more button */}
              <button className="hit44 glass-btn glass-secondary" onClick={() => { setShowDmVotePanel(false); setShowDmVenueSearch(true); }} style={{ width: '100%', padding: '12px', borderRadius: 'var(--r-md)', border: `2px dashed ${colors.creamDark}`, backgroundColor: 'transparent', color: 'var(--text-tertiary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', marginTop: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                {Icons.plus(colors.textTertiary, 14)} Share a venue to chat
              </button>
            </div>
          </div>
        );
      })()}

      {/* Venue Share Modal — matches flock style exactly */}
      {showDmVenueSearch && (
        <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 50 }}>
            <DialogBehavior onClose={() => setShowDmVenueSearch(false)} label="Share a venue" />
          {/* SAFE-AREA rule 1, as on the vote sheet above. */}
          <div className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '70%', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>{Icons.mapPin(colors.navy, 20)} Share a venue</h2>
              <button aria-label="Close" className="hit44" onClick={() => setShowDmVenueSearch(false)} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 18)}</button>
            </div>

            {/* Current pinned venue display */}
            {dmPinnedVenue ? (
              <div style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--accent-purple-bg)', border: `2px solid ${colors.steel}40`, marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '40px', height: '40px', borderRadius: 'var(--r-sm)', background: colors.steel, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  {Icons.mapPin('white', 18)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: colors.steel, margin: '0 0 2px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Pinned venue</p>
                  <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dmPinnedVenue.name}</p>
                  {dmPinnedVenue.addr && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dmPinnedVenue.addr}</p>}
                  {/* A Google place's name and address are Google Maps data,
                      so the block carries Google's attribution
                      (components/ui/GoogleCredit.js). */}
                  {dmPinnedVenue.place_id && <GoogleMapsMark style={{ display: 'block', marginTop: '2px' }} />}
                </div>
                <button className="hit44 glass-btn glass-primary" onClick={(e) => { confirmClick(e); sendDmMessage({ text: `Check out ${dmPinnedVenue.name}!`, message_type: 'venue_card', venue_data: { name: dmPinnedVenue.name, addr: dmPinnedVenue.addr, stars: dmPinnedVenue.rating, rating: dmPinnedVenue.rating, photo_url: dmPinnedVenue.photo_url, place_id: dmPinnedVenue.place_id }, noReply: true }); setShowDmVenueSearch(false); }} style={{ padding: '8px 12px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.steel, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap', position: 'relative', overflow: 'hidden' }}>Share this</button>
              </div>
            ) : (
              /* WHERE THE FIRST PIN IS MADE NOW. The 61pt "Add a Venue" card
                 that used to sit under the header was the only door to the map
                 picker in a DM, and the rebuild's rule is that nothing stacks
                 between the header and the first message. This sheet is where
                 the door belongs: it is the place sheet, and the "+" opens it
                 under "Suggest a place". Nothing moved further away than one
                 control the thumb was already reaching for.

                 The sentence changed with it, because the old one was not true.
                 "No venue pinned. Pick one below:" pointed at a list that
                 SHARES a venue card into the thread and pins nothing, so the
                 one instruction on the screen did not do what it said. Pinning
                 and sharing are two acts and this now names both. */
              <div style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, flex: 1 }}>Nothing is pinned to this chat yet. Pick a place to pin it, or share one from the list below.</p>
                <button className="hit44 glass-btn glass-secondary" onClick={pickAPlaceForThisDm} style={{ padding: '8px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, background: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>Pick a place</button>
              </div>
            )}

            <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '12px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Or select a different venue:</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {allVenues.length === 0 ? (
                /* Venue search down = an empty list under "Or select a
                   different venue", the blank dead end B3 fixed on the flock
                   sheet (ChatDetail). Same honesty here: say why, offer the
                   one real exit. */
                <div style={{ padding: '16px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', textAlign: 'center' }}>
                  <BirdieStill size={64} style={{ margin: '0 auto 8px' }} />
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px', lineHeight: '1.5' }}>{userLocation
                    ? 'No venues to show here. Venue search is unavailable right now, so there is nothing to pick from yet.'
                    /* allVenues is only ever filled by loadVenuesAtLocation, so
                       with no coordinate it is empty because nothing was ever
                       asked, not because the ask failed. Blaming search told a
                       fresh account a working feature was broken, which is the
                       sentence ChatDetail's own comment says it fixed there. */
                    : "No venues to show yet, because Flock doesn't have your location. Turn it on from the Discover tab and this list fills in."}</p>
                  <button className="hit44 glass-btn glass-secondary" onClick={() => setShowDmVenueSearch(false)} style={{ padding: '10px 20px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
                </div>
              ) : allVenues.map(venue => {
                /* The row's tap shares, so the photo has its own button to the
                   venue's sheet, laid over it (ThumbToSheet: 12 of padding and
                   1 of border in from the row's edge). A venue with no place id
                   has no sheet and shows the tile instead of a Google photo. */
                const showPhoto = !!(venue.photo_url && venue.place_id);
                return (
                  <div key={venue.id} style={{ position: 'relative', display: 'flex', flexDirection: 'column' }}>
                    <button className="hit44"
                      onClick={(e) => {
                        confirmClick(e);
                        sendDmMessage({ text: `Check out ${venue.name}!`, message_type: 'venue_card', venue_data: { name: venue.name, addr: venue.addr, stars: venue.stars, rating: venue.rating || venue.stars, price: venue.price, price_level: venue.price_level, photo_url: venue.photo_url, place_id: venue.place_id, category: venue.category, type: venue.type, crowd: venue.crowd }, noReply: true });
                        setShowDmVenueSearch(false);
                      }}
                      style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'left', transition: 'opacity 0.2s ease' }}
                    >
                      {/* The row is about to SEND this venue's photo_url to the
                          other person, and it was drawing a category gradient
                          instead of showing it. The "Popular Chains Nearby" rows
                          thirty lines up already render a 36px photo, so the
                          gradient here was the outlier, not the standard. The icon
                          tile stays as the fallback for a venue Google has no photo
                          of, which is the only reason to show none. */}
                      {showPhoto ? (
                        <img
                          src={resolveVenuePhoto(venue.photo_url)}
                          alt=""
                          style={{ width: '44px', height: '44px', borderRadius: 'var(--r-md)', objectFit: 'cover', flexShrink: 0 }}
                          onError={(e) => { e.target.onerror = null; e.target.src = VENUE_PHOTO_PLACEHOLDER; }}
                        />
                      ) : (
                        <div style={{ width: '44px', height: '44px', borderRadius: 'var(--r-md)', backgroundColor: getCategoryColor(venue.category), display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          {venue.category === 'Food' ? Icons.pizza('white', 20) : venue.category === 'Nightlife' ? Icons.cocktail('white', 20) : venue.category === 'Live Music' ? Icons.music('white', 20) : Icons.sports('white', 20)}
                        </div>
                      )}
                      <div style={{ flex: 1 }}>
                        <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0 }}>{venue.name}</p>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{venue.type}{venue.price ? ` · ${venue.price}` : ''}</p>
                      </div>
                      {typeof venue.crowd === 'number' && <div style={{ padding: '4px 10px', borderRadius: 'var(--r-md)', backgroundColor: venue.crowd > 84 ? '#FEE2E2' : venue.crowd > 39 ? '#FEF3C7' : '#D1FAE5', color: venue.crowd > 84 ? colors.red : venue.crowd > 39 ? colors.amber : colors.steel, fontSize: 'var(--t-meta)', fontWeight: '500' }}>
                        {venue.crowd}%
                      </div>}
                    </button>
                    {showPhoto && <ThumbToSheet label={`Open ${venue.name}`} onOpen={() => openListVenue(venue)} left="13px" size="44px" radius="var(--r-md)" />}
                  </div>
                );
              })}
            </div>
            {/* Places data off a Google map, so the list ends on Google's
                attribution (components/ui/GoogleCredit.js), when a row came
                from Google, which its place id says. */}
            {allVenues.some((v) => v.place_id) && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 2px 0' }}>
                <GoogleMapsMark />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Delete DM Confirmation Modal */}
      {showDeleteDmConfirm && (
        <div style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60, padding: '16px' }}>
            <DialogBehavior onClose={() => setShowDeleteDmConfirm(false)} label="Delete conversation" />
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '300px' }}>
            <div style={{ textAlign: 'center', marginBottom: '16px' }}>
              <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--accent-red-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>{Icons.x('#EF4444', 24)}</div>
              <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>Delete conversation?</h3>
              <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: 0, lineHeight: '1.4' }}>Delete this conversation with {selectedDm.name}? Messages will be removed from your view.</p>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button className="hit44 glass-btn glass-secondary" onClick={() => setShowDeleteDmConfirm(false)} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: `2px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Cancel</button>
              <button className="hit44 glass-btn glass-danger" onClick={() => {
                const dmUserId = selectedDm.userId;
                setDirectMessages(prev => prev.filter(d => d.userId !== dmUserId));
                const updated = [...deletedDmUserIds, dmUserId];
                setDeletedDmUserIds(updated);
                try { localStorage.setItem('flock_deleted_dms', JSON.stringify(updated)); } catch {}
                leaveDmScreen();
                setCurrentScreen('main');
                             }} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#EF4444', color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer' }}>Delete</button>
            </div>
          </div>
        </div>
      )}

      {/* Image preview modal */}
      {/* THE FULL SCREEN PHOTO CONFIRM STOOD HERE.
          A black overlay with the picture centred and Cancel / Send under it,
          and it was the reason a DM photo could never carry a caption: it sent
          `text: ''` explicitly, with a comment saying the explicit empty string
          was there to stop the composer's half typed draft being swept in. That
          is the right call for a modal that has nothing to do with the
          composer, and the wrong shape for a chat.

          The flock side has never worked that way. It puts the photo in a row
          above the field and sends whatever is typed alongside it as the
          caption (App.js, shareImageToChat). Two chat surfaces in one app
          disagreeing about whether a photo can have words on it is not a
          feature, and the DM was the one that could not.

          It is ChatInputBar's pending-image row now, on both surfaces, which is
          also what the rebuild plan asks for: "Preview bar above the composer
          before send". */}

      {/* Messages area */}
      {imageViewer && (
        <div className="modal-backdrop" style={{ position: 'fixed', inset: 0, zIndex: 400, backgroundColor: 'rgba(6,16,31,0.92)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
        <DialogBehavior onClose={() => setImageViewer(null)} label="Photo" />
          <button aria-label="Close photo" className="hit44" onClick={() => setImageViewer(null)} style={{ position: 'absolute', top: 'calc(var(--safe-top) + 14px)', right: '14px', width: '40px', height: '40px', borderRadius: 'var(--r-pill)', border: 'none', background: 'rgba(255,255,255,0.16)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1 }}>{Icons.x('white', 18)}</button>
          {imageViewer.src ? (
            <img src={imageViewer.src} alt="Full size" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 'var(--r-sm)' }} />
          ) : imageViewer.error ? (
            <p role="status" style={{ color: 'white', fontSize: 'var(--t-body)', textAlign: 'center' }}>{imageViewer.error}</p>
          ) : (
            /* While the original is fetched, the row's own thumbnail, as in
               ChatDetail's viewer, which says why, with the sentence beside
               the busy picture as it is there. */
            <>
              <span className="sr-only" role="status">Loading the full photo</span>
              <div aria-busy="true" style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {imageViewer.thumb ? (
                  <img src={imageViewer.thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', borderRadius: 'var(--r-sm)', filter: 'blur(4px)' }} />
                ) : (
                  <SkeletonBlock dark width="min(80vw, 320px)" height="min(80vw, 320px)" radius="var(--r-sm)" />
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* THE STREAM. MessageList owns the scroll from here on: it lands on the
          newest message when the thread opens, follows the tail on your own
          send and never on somebody else's arrival, raises "N new messages"
          instead when one lands while you are reading back, and corrects the
          offset by the exact height that appeared when an older page goes in
          above you. The div that used to be here did none of that, and it
          blurred the focused field on every scroll event, which is why the
          keyboard shut itself whenever a message arrived and moved the list.
          That handler is not carried over in any form.

          Rows, not messages: dmRows is the search-filtered, quote-resolved,
          match-highlighted view of the thread. Everything a handler hands back
          to the app shell goes through originalDmRow first. */}
      <MessageList
        /* The scroller, handed to the dock. The hook measures how far this
           thread is from its own bottom before the layout changes and puts
           exactly that distance back after, and it needs the node to do it.
           Without this the conversation drops by the height of the keyboard on
           the frame the column re-lays-out, which is the jump the whole lane
           exists to remove.

           `bottomInset` is deliberately not passed: the keyboard's height is
           spent on the column above instead. */
        registerScroller={keyboard.registerList}
        /* A downward drag at the bottom of the thread puts the keyboard away.
           WebKit gives JavaScript no interactive dismissal, so the gesture is
           recognised rather than followed, and the hook reads the type off the
           event, so one function serves the whole sequence. */
        onTouch={keyboard.dismissOnDrag}
        rows={dmRows}
        /* The other person's id. App.js mounted this screen with no key, so a
           jump straight from one conversation into another reused the
           component and the second thread inherited the first one's scroll
           position and its unread count. It is keyed on the person now, which
           remounts it; this stays so the list's own reset never depends on
           how the screen above it happens to be mounted. */
        threadKey={selectedDmId}
        myId={myDmId}
        ownName="You"
        /* A member's colour is a fact about a conversation, so it arrives as a
           prop rather than out of a stylesheet. Two people here: the viewer
           takes the module's accent and the other person the neutral fallback
           MessageList already defaults to. Tokens, never literals, so both
           themes are answered. --chat-accent is defined by the module's own
           cards.css, which VenueCardRow below pulls in; the second value keeps
           the name legible if that ever stops being true. */
        ownColour={DM_OWN_COLOUR}
        /* THE OTHER PERSON HAS A COLOUR. Without this every run that was not
           yours fell through to --chat-name-fallback, which is
           --text-secondary, so the person you are talking to was drawn in the
           same grey as every other secondary word on the screen.

           `colourFor` rather than `colours`, because there is exactly one
           other person in this thread. A map keyed on senderId would be a
           one-entry object rebuilt on every render to answer a question with
           one possible answer. (An earlier version of this comment justified it
           by claiming these rows carry no senderId. That was simply false: all
           three DM row builders in App.js set one, dmRows spreads it through
           and groupRows copies it onto the run, so a map WOULD have resolved.
           It was wrong in the direction that teaches the next reader an
           id-keyed lookup cannot work here, which it can.) It also has to
           answer for YOUR runs, not just theirs, because
           MessageList consults colourFor FIRST and returns whatever it says,
           so a colourFor that returns nothing for your own messages takes your
           own colour away rather than deferring to ownColour. Both branches
           read the same two constants, which is why the own colour is hoisted
           rather than written inline twice.

           One fixed blue and not the group palette: a one to one thread has
           nobody to tell apart, and this is the colour the reference capture
           uses for whoever you are talking to. */
        colourFor={stableDmColour}
        renderCard={stableDmCard}
        renderStatus={stableDmStatus}
        /* Scrollback. The button and its Loading state are the module's; the
           condition behind atTop is this screen's, unchanged. */
        onLoadOlder={stableDmLoadOlder}
        atTop={!dmCanLoadOlder}
        olderLoading={olderLoading}
        onLongPress={stableDmLongPress}
        onSwipeReply={stableDmSwipeReply}
        onOpenImage={stableDmOpenImage}
        onReactionTap={stableDmReactionTap}
        loadingState={dmMessagesLoading && selectedDm.messages.length === 0 ? (
          <ChatSkeleton label={`Loading your messages with ${selectedDm.name}`} />
        ) : null}
        // NULL WHENEVER THERE ARE ROWS, which is nearly always, and that is
        // the whole point: MessageList is React.memo and draws this node only
        // when the list is empty, but a fresh element here is a fresh prop
        // identity on every render, so the memo never held on this screen. It
        // is state in this component that changes per keystroke, so every
        // character typed re-rendered the whole thread to throw it away.
        // ChatDetail's equivalent terminates in null and is the shape this
        // follows.
        emptyState={dmRows.length > 0 ? null : dmMessagesError && !dmSearchQuery ? (
          /* THE READ FAILED, and the branch below it says "Say hi to start the
             conversation" -- a claim about the reader's own history, made over
             a thread that exists and did not arrive. The blocked-pair notice
             further down already refuses to let that sentence stand for the
             same reason; this covers the other way a thread comes back empty. */
          <div role="alert" style={{ textAlign: 'center', padding: '40px 20px' }}>
            <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 12px' }} />
            <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 14px' }}>This conversation did not load</h3>
            <button className="hit44 glass-btn glass-navy" onClick={reloadDmMessages} style={{ padding: '10px 16px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
          </div>
        ) : dmSearchQuery ? (
          <div style={{ textAlign: 'center', padding: '40px 20px' }}>
            <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-tertiary)', fontWeight: '500' }}>No messages match "{dmChatSearch}"</p>
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: '40px 20px' }}>
            <div style={{ width: '60px', height: '60px', borderRadius: 'var(--r-pill)', background: colors.navyBg, margin: '0 auto 12px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-display)', fontWeight: '600', color: 'white', overflow: 'hidden' }}>
              {selectedDm.image ? <img src={selectedDm.image} alt="" style={{ width: '60px', height: '60px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : (selectedDm.name?.[0]?.toUpperCase() || '?')}
            </div>
            <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>{dmBlocked[String(selectedDmId)] ? selectedDm.name : `Chat with ${selectedDm.name}`}</h3>
            {/* A blocked pair is shown no messages at all, so this is where a
                conversation with months of history landed. It must not read as
                a fresh chat waiting for a hello. */}
            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{dmBlocked[String(selectedDmId)] ? 'These messages are not available.' : dmFirstMessageAsks ? 'Your first message goes with a friend request.' : 'Say hi to start the conversation.'}</p>
            <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '16px auto 0' }} />
          </div>
        )}
      />

      {/* The server refused this conversation. Standing, not a toast: retrying
          will be refused identically, so the screen has to say what is wrong
          and offer the one action that changes the answer. The wording covers
          both halves of the server's single refusal, since the account may not
          exist at all, without telling the sender which one it was, which
          whole reason that refusal is one sentence. */}
      {/* Blocked, either direction. The composer below is replaced rather than
          disabled: a greyed-out text field with no explanation is the state
          this is fixing. */}
      {dmBlocked[String(selectedDmId)] && (
        <div style={{ padding: '14px 16px calc(14px + var(--safe-bottom))', borderTop: '1px solid var(--divider)', backgroundColor: 'var(--bg-tertiary)', flexShrink: 0 }}>
          <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 4px' }}>You can no longer message {selectedDm.name}</p>
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
            This conversation is closed on both sides. Anyone you have blocked yourself can be unblocked in Settings, under Blocked accounts.
          </p>
        </div>
      )}

      {!dmBlocked[String(selectedDmId)] && dmNotConnected[selectedDmId] && !dmWaiting && (
        <div style={{ padding: '12px 14px', borderTop: '1px solid var(--divider)', backgroundColor: 'var(--bg-tertiary)', flexShrink: 0 }}>
          <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 4px' }}>You are not connected to {selectedDm.name} yet</p>
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 10px', lineHeight: 1.5 }}>
            Start with a written message and it goes with a friend request. Photos and places can follow once they accept.
          </p>
          <button
            className="hit44 glass-btn glass-secondary"
            disabled={dmRequestSending}
            onClick={async () => {
              setDmRequestSending(true);
              try {
                await sendFriendRequest(selectedDmId);
                showToast(`Friend request sent to ${selectedDm.name}.`);
              } catch (err) {
                showToast(err?.message || "That request didn't send. Try again.", 'error');
              } finally {
                setDmRequestSending(false);
              }
            }}
            style={{ padding: '10px 14px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: dmRequestSending ? 'default' : 'pointer', opacity: dmRequestSending ? 0.6 : 1 }}
          >
            {dmRequestSending ? 'Sending request' : 'Send a friend request'}
          </button>
        </div>
      )}

      {/* TYPING, IN ONE STRIP ABOVE THE COMPOSER. This replaces the fixed 50px
          slot that used to sit at the bottom of the stream and cost that height
          all the time to say something true for a few seconds an hour. The
          strip collapses to nothing when nobody is typing, and the list above
          is bottom anchored, so it slides the stream up under itself rather
          than pushing the composer down.

          MOUNTED UNCONDITIONALLY, and that is not an oversight. TypingRow keeps
          a clipped live region alive whether or not anybody is here, because a
          screen reader only announces text arriving in a region that was
          already in the tree. Rendering it conditionally would put the region
          back to being created together with its first sentence, which
          VoiceOver routinely says nothing about.

          NO PRESENCE CLAIM. `present` is false because this screen has no
          presence data: the socket says who is typing and nothing more. The
          header's own dot is a connection reading about the viewer, not about
          the other person, and it is not repeated here. */}
      <TypingRow
        members={[{
          id: selectedDmId,
          name: dmTypingUser || selectedDm.name,
          colour: 'var(--chat-name-fallback)',
          avatarUrl: selectedDm.image,
          present: false,
          typing: !!dmIsTyping,
        }]}
      />

      {/* THE REPLY QUOTE STOOD HERE, AND SO DID A SECOND COPY OF IT.
          This screen drew its own "Replying to <name>" bar AND passed
          `replyTo` to ChatInputBar, which draws the same thing, so starting a
          reply put two identical quote bars above the field, one on top of the
          other. The bar's is the one that stays: it sits inside the composer
          it belongs to, so it moves with the keyboard dock instead of being
          left behind above it.

          It also sat OUTSIDE the blocked-pair gate below, so a blocked thread,
          which deliberately draws no composer at all, could still show a reply
          bar for a reply that had nowhere to go.

          The preview goes with it. ChatInputBar reads `replyTo.preview` before
          `replyTo.text`, and a quoted photo or venue card has no text, so the
          preview is resolved here through App.js's messagePreview and handed
          over on the object. Without that a reply to a photo quoted an empty
          line. */}

      {/* Input bar — text + camera + venue search + send */}
      {/* DM composer. The DM conversation screen does not render the tab bar,
          so this row IS the bottom of the phone and carries the home-indicator
          inset itself (SAFE-AREA CONTRACT in index.css). It is not rendered at
          all for a blocked pair: the bar above has taken its place and its
          safe-area inset with it. */}
      {!dmBlocked[String(selectedDmId)] && (
      <>
        {/* THE BAR IS THE MODULE'S NOW.
            What stood here was a row of four round buttons and an uncontrolled
            input: camera, library, a location toggle, the field, and a Send
            button that was always drawn and merely dimmed when there was
            nothing to send. The wrapper went with them, because ChatInputBar
            draws its own hairline, its own ground and its own home-indicator
            inset, and keeping the old one would have doubled all three.

            Two controls do not move, they go. The location toggle becomes a
            tile in the "+" sheet plus the chip the bar draws over the field
            while a share is running, because one control meaning "start" or
            "stop" depending on state is two doors wearing one label. And the
            always-present Send goes with it: the bar holds ONE slot on the
            right, the plus until there is something to send and the send
            control after that, which is the shape this rebuild copies.

            THE HIDDEN FILE INPUT STAYS OUT HERE. It is the library button's
            target, `handleDmImageSelect` reads it, and App.js holds the ref,
            so it is not the bar's DOM node to own. */}
        <ChatInputBar
          variant="dm"
          /* The server's own limit. A longer paste used to leave the box,
             be refused, and sit as a bubble whose Retry could only be
             refused again, with the words gone from the box. */
          maxLength={MESSAGE_MAX_CHARS}
          disabled={dmWaiting}
          disabledReason={dmWaiting ? `You can write more once ${selectedDm.name} accepts your friend request.` : ''}
          threadName={selectedDm.name}
          ownColor="var(--chat-accent)"
          /* NO FOCUS ON ENTRY, for the reason written on the flock chat's
             composer: the keyboard rising before the thread drew covered the
             screen, and on device it could leave the bar under the keys. The
             keyboard comes up on a tap in the box. */
          /* The two nodes the dock moves: the bar rides the keyboard, and the
             field is what it watches, because a focusout is the earliest
             honest signal that the keyboard is going down. */
          registerBar={keyboard.registerBar}
          registerInput={keyboard.registerInput}
          draftStore={dmDraftStoreRef.current}
          onChange={(next) => {
            writeDmDraft(next);
            setDmComposerHasRealText(next.trim().length > 0);
            /* App.js's handler is written against a change event and owns the
               shared draft ref, the typing emit and chatInputHasText. The bar
               reports a string, so the event is rebuilt around it rather than
               the handler being reached around. */
            handleDmInputChange({ target: { value: next } });
          }}
          onSend={() => {
            /* A PHOTO WAITING TO GO WINS, and it takes the draft with it as its
               caption, which is exactly what the flock side does. The photo is
               the message; the words are about the photo. */
            if (showDmImagePreview && dmPendingImage) {
              const image = dmPendingImage;
              const caption = dmDraftRef.current.trim();
              setShowDmImagePreview(false);
              setDmPendingImage(null);
              writeDmDraft('');
              setDmComposerHasRealText(false);
              /* Cleared through App.js as well, because it owns the shared
                 draft ref and chatInputHasText, and the local mirror above is
                 only what the controlled field renders. */
              setChatInput('');
              /* The quote goes with it. This passed noReply, so a photo
                 picked while replying left loose and the bar stayed up for
                 whatever was typed next. */
              sendDmMessage({ text: caption, message_type: 'image', image_url: image });
              return;
            }
            if (canSendDmText) sendDmMessage();
          }}
          onCamera={() => openCameraViewfinder('dm')}
          onLibrary={() => dmGalleryInputRef.current?.click()}
          onPlus={() => setDmPlusOpen(true)}
          /* The photo waiting to go, in a row above the field. This is also
             what arms send with an empty box: a photo on its own is a message,
             so the bar offers send for it with nothing typed. */
          pendingImage={showDmImagePreview ? dmPendingImage : null}
          onRemoveImage={() => { setShowDmImagePreview(false); setDmPendingImage(null); }}
            replyTo={dmReplyingTo && { ...dmReplyingTo, preview: messagePreview(dmReplyingTo) }}
          onCancelReply={() => setDmReplyingTo(null)}
          sharingLocation={!!dmSharingLocation}
          locationLabel="Sharing your location"
          onStopSharingLocation={() => {
            dmStopSharingLocation(dmSharingLocation);
            setDmSharingLocation(null);
            setDmMemberLocation(null);
          }}
        />
        <input ref={dmGalleryInputRef} type="file" accept="image/*" onChange={handleDmImageSelect} style={{ display: 'none' }} />

        {/* The "+" sheet, four tiles, each a thing you SEND into this thread.
            Suggest a place rather than Vote on a venue, because two people do
            not need a poll and the second of two suggestions auto-pins.

            Request cash, Ask Birdie and Check in are absent: this screen holds
            no handler for any of them. A tile with no handler does not render,
            so none of them appears greyed out promising something unwired.

            SHARE LOCATION DISAPPEARS WHILE IT IS RUNNING, because the control
            for a share already on is the Stop beside the chip the bar draws
            over the field. */}
        <ComposerPlusSheet
          open={dmPlusOpen}
          onClose={() => setDmPlusOpen(false)}
          isDm
          chatName={selectedDm.name}
          DialogBehavior={DialogBehavior}
          onPickPhoto={() => { setDmPlusOpen(false); dmGalleryInputRef.current?.click(); }}
          onTakePhoto={() => { setDmPlusOpen(false); openCameraViewfinder('dm'); }}
          onSuggestPlace={() => { setDmPlusOpen(false); setShowDmVenueSearch(true); loadPopularVenues(); }}
          onShareLocation={dmSharingLocation ? undefined : () => {
            setDmPlusOpen(false);
            startDmLocationSharing(selectedDmId);
          }}
          /* The two the header rail used to hold. */
          onVenueVotes={() => { setDmPlusOpen(false); setShowDmVotePanel(true); loadPopularVenues(); }}
          onSearchMessages={() => { setDmPlusOpen(false); setShowDmChatSearch(!showDmChatSearch); }}
        />
      </>
      )}

      {/* MESSAGE ACTIONS, ON A LONG PRESS.
          Every action the tap-to-open picker carried is here and none of them
          changed: the quick emoji, View photo, Unsend, Reply, Report. Only the
          trigger moved. MessageRow reports a 350ms press through onLongPress
          with the message and the row's own rect and draws no menu itself, so
          the menu is the screen's, which is also why a card, a photo or a
          reaction pill inside the row keeps its own tap.

          Positioned against the row and centred across the phone: at 320px a
          menu anchored to the row's left edge runs off the screen the moment
          the row is a wide one. The backdrop is a real button rather than a
          div with an onClick, so dismissing it is reachable without a pointer,
          and DialogBehavior brings the same Escape and focus handling every
          other sheet on this screen already has. */}
      {dmActionMessage && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 300 }}>
          <DialogBehavior onClose={closeDmActions} label="Message actions" />
          <button
            aria-label="Close message actions"
            className="hit44"
            onClick={closeDmActions}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', background: 'transparent', border: 'none', padding: 0, cursor: 'default' }}
          />
          <div
            role="group"
            aria-label="Message actions"
            style={{ position: 'absolute', top: `${dmActionTop}px`, left: '50%', transform: 'translateX(-50%)', maxWidth: 'calc(100% - 24px)', display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: '4px', backgroundColor: 'var(--bg-card-solid)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--r-lg)', padding: '4px 8px', boxShadow: 'var(--card-shadow)' }}
          >
            {dmReactions.map(emoji => (
              <button aria-label={`React with ${emoji}`} className="hit44" key={emoji} onClick={(e) => { e.stopPropagation(); const m = dmActionMessage; setShowDmReactionPicker(null); toggleDmReaction(emoji, m); }} style={{ fontSize: 'var(--t-title)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px', borderRadius: 'var(--r-sm)', transition: 'transform 0.15s' }}
                onMouseEnter={(e) => { e.currentTarget.style.transform = 'scale(1.3)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.transform = 'scale(1)'; }}
              >{emoji}</button>
            ))}
            {/* Not on a row already being unsent: one request per message. */}
            {dmActionMessage.sender === 'You' && typeof dmActionMessage.id === 'number' && dmActionMessage.id <= 2147483647 && !dmActionMessage.unsending && (
              <button aria-label="Unsend message" className="hit44" onClick={(e) => { e.stopPropagation(); const id = dmActionMessage.id; closeDmActions(); handleUnsendDm(id); }} style={{ fontSize: 'var(--t-meta)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', borderRadius: 'var(--r-sm)', color: 'var(--text-secondary)', fontWeight: '600' }} title="Unsend">Unsend</button>
            )}
            {dmActionMessage.message_type === 'image' && (dmActionMessage.image_url || dmActionMessage.thumb_url) && (
              <button aria-label="View photo full size" className="hit44" onClick={(e) => { e.stopPropagation(); const m = dmActionMessage; closeDmActions(); openImageViewer(m); }} style={{ fontSize: 'var(--t-body)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', borderRadius: 'var(--r-sm)', color: colors.navy, fontWeight: '600' }} title="View photo">{Icons.eye(colors.navy, 14)}</button>
            )}
            {canQuote(dmActionMessage) && (
              <button aria-label="Reply" className="hit44" onClick={(e) => { e.stopPropagation(); startDmReply(dmActionMessage); }} style={{ fontSize: 'var(--t-body)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', borderRadius: 'var(--r-sm)', color: colors.navy, fontWeight: '600' }} title="Reply">{Icons.reply(colors.navy, 14)}</button>
            )}
            {dmActionMessage.sender !== 'You' && (
              <button aria-label="Report" className="hit44" onClick={(e) => { e.stopPropagation(); const id = dmActionMessage.id; closeDmActions(); setModerationTarget({ userId: selectedDmId, userName: selectedDm.name, contentType: 'dm', contentId: id }); }} style={{ fontSize: 'var(--t-body)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', borderRadius: 'var(--r-sm)', color: '#EF4444', fontWeight: '600' }} title="Report">{Icons.flag('#EF4444', 15)}</button>
            )}
          </div>
        </div>
      )}

    </div>
  );
}