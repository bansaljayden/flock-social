import React from 'react';
import { sendFriendRequest, FRIEND_REQUEST_REFUSED, trackDmVenueVote, getDmMessageImage, addDmReaction, removeDmReaction, userMessage } from '../services/api';
import NotifyAsk, { turnOnNotifications } from '../components/ui/NotifyAsk';
import { dmStopSharingLocation, dmVoteVenue } from '../services/socket';
import { groupReactions } from '../components/chat/MessageRow';
import { useStableFn } from '../components/chat/useStableFn';
import { ShareVenueList, SuggestedVenues } from '../components/chat/VenueLists';
import { highlightMatches, PhotoViewer, useConnectionState, usePhotoViewer } from '../components/chat/threadParts';
import { MessageList, StatusLine, TypingRow, VenueCardRow, ChatInputBar, ComposerPlusSheet, PinStrip, canQuote, DM_FRIEND_COLOUR } from '../components/chat';
import { VENUE_PHOTO_PLACEHOLDER } from '../lib/venuePhoto';
import { createDraftStore } from '../lib/draftStore';
import useMenuKeys from '../hooks/useMenuKeys';
import { hasWaiting } from '../lib/firstMessage';
import { MESSAGE_MAX_CHARS } from '../lib/messageLimits';
import { votedFor, moveMyVote, takeBackMyVote, votersCounted } from '../lib/dmVoteMine';
import useKeyboardComposer from '../hooks/useKeyboardComposer';
import useEdgeSwipeBack from '../hooks/useEdgeSwipeBack';
import useSheetDrag from '../hooks/useSheetDrag';
import Icons from '../components/ui/Icons';
import VenueDealLine, { dealOf } from '../components/venue/VenueDealLine';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import { GoogleMapsMark } from '../components/ui/GoogleCredit';
import { initialOf } from '../lib/initialOf';
import { noteDmHidden } from '../lib/hiddenDms';

/* Shared, so a render before the rows exist does not reset the list's anchor. */
const NO_DM_ROWS = [];

export default function DmDetail({
  ChatSkeleton,
  DM_PAGE_SIZE,
  DialogBehavior,
  SearchInputLocal,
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
  dmNotConnected,
  // Known not to be friends: the first message goes with a friend request.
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
  handleDmImageSelect,
  handleDmInputChange,
  loadDmVenueVotes,
  loadOlderDms,
  loadPopularVenues,
  olderLoading,
  openCameraViewfinder,
  openUserProfile,
  openVenueDetail,
  popularVenues,
  venuesFromLabel,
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
  showDeleteDmConfirm,
  showDmChatSearch,
  showDmImagePreview,
  showDmMenu,
  showDmReactionPicker,
  showDmVenueSearch,
  showDmVotePanel,
  tapSeq,
  showToast,
  userLocation,
  handleUnsendDm,
  dismissNotifAsk,
  notifAskDismissed,
  notifStatus,
  setNotifStatus,
}) {
  const leaveDmScreen = () => {
    setChatInput('');
    /* The preview sits in the composer's own row, so it has to be cleared here. */
    setShowDmImagePreview(false);
    setDmPendingImage(null);
    setShowDmMenu(false);
    setShowDeleteDmConfirm(false);
    setShowDmChatSearch(false);
    setDmChatSearch('');
    setShowDmVotePanel(false);
    setShowDmVenueSearch(false);
    setDmReplyingTo(null);
    setShowDmReactionPicker(null);
    if (dmSharingLocation) { dmStopSharingLocation(dmSharingLocation); setDmSharingLocation(null); }
  };


  const openPinnedVenue = () => {
    const pinned = dmPinnedVenue;
    if (pinned?.place_id) openVenueDetail(pinned.place_id, { name: pinned.name, formatted_address: pinned.addr, place_id: pinned.place_id, rating: pinned.rating });
  };

  // Rows vote or share on a tap, so the photo is its own button and opens the venue's sheet, which
  // credits it.
  const openListVenue = (venue) => {
    openVenueDetail(venue.place_id, { name: venue.name, formatted_address: venue.addr || venue.formatted_address, place_id: venue.place_id, rating: venue.stars ?? venue.rating ?? null, photo_url: resolveVenuePhoto(venue.photo_url), photo_attribution: venue.photo_attribution || null, lat: venue.location?.latitude, lng: venue.location?.longitude });
  };

  const pickAPlaceForThisDm = () => {
    leaveDmScreen();
    setPickingVenueForDm(true);
    setPickingVenueForCreate(true);
    setCurrentTab('explore');
    setCurrentScreen('main');
  };

  // dmVoteVenue is a guarded emit.
  const commitDmVote = (venueName, venueId, previousVotes, lead) => {
    if (dmVoteVenue(selectedDmId, venueName, venueId)) return true;
    setDmVenueVotes(previousVotes);
    showToast(`${lead} You're not connected right now.`, 'error');
    return false;
  };

  const photo = usePhotoViewer('image_url', getDmMessageImage, tapSeq);
  const connectionState = useConnectionState();

  /* Two arrays: the thread's rows, and the rows the stream draws. Do not send the second to a
     server. */
  const dmSearchQuery = showDmChatSearch && dmChatSearch.trim() ? dmChatSearch : '';
  const dmSourceRows = selectedDm?.messages || NO_DM_ROWS;
  // A thread this person has only read holds nothing they are waiting on.
  const dmSentOne = React.useMemo(() => dmSourceRows.some(m => m.sender === 'You'), [dmSourceRows]);
  // Held on the friend request until they accept (lib/firstMessage.js).
  const dmWaiting = React.useMemo(() => hasWaiting(dmSourceRows), [dmSourceRows]);
  const myDmId = authUser?.id;
  /* An older server's tally lists names alone (lib/dmVoteMine.js). */
  const myDmName = authUser?.name;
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
    /* MessageRow is memoised on its row, so the vote a card draws has to ride on the row. */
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
      /* The caption is dropped from the DISPLAY row: the card already names the venue. */
      const isCard = quoted.message_type === 'venue_card' && quoted.venue_data;
      const carded = isCard ? { ...quoted, text: '', vote: voteOnDmCard(quoted.venue_data) } : quoted;
      if (isCard || !q || typeof m.text !== 'string' || !m.text.toLowerCase().includes(q)) return carded;
      return { ...carded, text: highlightMatches(m.text, dmSearchQuery) };
    });
  }, [dmSourceRows, dmSearchQuery, messagePreview, dmVenueVotes, myDmId, myDmName]);

  const dmMatchCount = dmSearchQuery ? dmRows.length : 0;

  /* Paging behind a search would page into a list the reader cannot see. */
  const dmCanLoadOlder = !dmMessagesLoading && !(showDmChatSearch && dmChatSearch.trim()) && !dmAtTop[selectedDmId] && dmSourceRows.length >= DM_PAGE_SIZE;

  const lastDmThreadRow = dmSourceRows[dmSourceRows.length - 1];
  /* Off the thread, not the rows drawn: a search must not move a receipt. */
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
    if (!m.status) return null;
    return <StatusLine status={m.status} />;
  };

  /* The button writes a vote; tapping the card opens the place. */
  const renderDmCard = (m) => {
    if (!(m.message_type === 'venue_card' && m.venue_data)) return null;
    const vd = m.venue_data;
    const iVoted = !!(m.vote && m.vote.active);
    const tallyCount = m.vote ? m.vote.count : 0;
    const pressOpenedTheMenu = () => showDmReactionPicker === m.id;
    return (
      <VenueCardRow
        venue={vd}
        actionActive={iVoted}
        count={tallyCount}
        /* The card has no BASE_URL. */
        resolvePhoto={resolveVenuePhoto}
        placeholder={VENUE_PHOTO_PLACEHOLDER}
        onOpen={vd.place_id ? () => {
          if (pressOpenedTheMenu()) return;
          openVenueDetail(vd.place_id, { name: vd.name, formatted_address: vd.addr, place_id: vd.place_id, rating: vd.stars || vd.rating });
        } : undefined}
        onAction={() => {
          if (pressOpenedTheMenu()) return;
          const vName = vd.name;
          const vId = vd.place_id;
          const me = { id: authUser?.id, name: authUser?.name };
          const previousVotes = dmVenueVotes;
          const existing = dmVenueVotes.find(v => v.venue_name === vName);
          if (existing && votedFor(existing, me)) return;
          setDmVenueVotes(prev => moveMyVote(prev, vName, vId, me));
          if (commitDmVote(vName, vId, previousVotes, "Your vote didn't save.")) trackDmVenueVote();
        }}
      />
    );
  };

  /* Where the long-pressed row sits, for placing its menu. */
  const [dmActionRect, setDmActionRect] = React.useState(null);

  const keyboard = useKeyboardComposer();

  const leaveToList = () => { setCurrentScreen('main'); leaveDmScreen(); };
  const edgeBack = useEdgeSwipeBack(leaveToList, { anywhere: true });
  const dmVoteSheetDrag = useSheetDrag(() => setShowDmVotePanel(false));
  const dmMenuRef = React.useRef(null);
  const dmMenuButtonRef = React.useRef(null);
  useMenuKeys(showDmMenu, () => setShowDmMenu(false), dmMenuRef, dmMenuButtonRef);

  /* Cleared on the FALLING EDGE of chatInputHasText, never on the value itself. */
  /* The text sits in a store only ChatInputBar listens to (lib/draftStore.js), so a keystroke
     does not re-render the thread. */
  const dmDraftStoreRef = React.useRef(null);
  if (!dmDraftStoreRef.current) dmDraftStoreRef.current = createDraftStore('');
  const dmDraftRef = React.useRef('');
  const writeDmDraft = React.useCallback((next) => {
    dmDraftRef.current = next;
    dmDraftStoreRef.current.set(next);
  }, []);
  const dmHadTextRef = React.useRef(false);
  React.useEffect(() => {
    /* So the edge alone is not enough. */
    const mirrorHasRealText = dmDraftRef.current.trim().length > 0;
    if (dmHadTextRef.current && !chatInputHasText && mirrorHasRealText) writeDmDraft('');
    dmHadTextRef.current = chatInputHasText;
  }, [chatInputHasText, writeDmDraft]);

  /* chatInputHasText is `!!value` in App.js, so a boxful of spaces is truthy there. */
  const [dmComposerHasRealText, setDmComposerHasRealText] = React.useState(false);
  const canSendDmText = chatInputHasText && dmComposerHasRealText;

  const [dmPlusOpen, setDmPlusOpen] = React.useState(false);
  /* The thread's box: a row's menu opens inside it, never over what sits above or under it. */
  const dmScrollerRef = React.useRef(null);
  const registerDmScroller = useStableFn((el) => { dmScrollerRef.current = el; keyboard.registerList(el); });
  const openDmActions = (m, detail) => {
    const thread = dmScrollerRef.current ? dmScrollerRef.current.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    setDmActionRect(detail && detail.rect ? { top: detail.rect.top, bottom: detail.rect.bottom, threadTop: thread.top, threadBottom: thread.bottom } : null);
    setShowDmReactionPicker(m.id);
  };
  const closeDmActions = () => {
    setShowDmReactionPicker(null);
    setDmActionRect(null);
  };
  // A notification tapped for this same chat: what was open over it closes.
  React.useEffect(() => {
    setDmPlusOpen(false);
    setDmActionRect(null);
  }, [tapSeq]);
  const dmActionMessage = showDmReactionPicker == null ? null : (dmRowsById.get(showDmReactionPicker) || null);

  /* 56 is the 44 target plus its padding. */
  const dmActionTop = (() => {
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 640;
    if (!dmActionRect) return Math.max(12, Math.round(viewportH / 2) - 28);
    const below = dmActionRect.bottom + 8;
    if (below + 56 <= dmActionRect.threadBottom) return below;
    return Math.max(dmActionRect.threadTop + 12, dmActionRect.top - 64);
  })();

  const startDmReply = (m) => {
    const row = originalDmRow(m);
    if (canQuote(row)) setDmReplyingTo(row);
    closeDmActions();
  };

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
        // "Already reacted" and a 404 on remove both mean the server is where the tap drew it.
        const alreadyThere = !mine && err?.status === 400 && /already reacted/i.test(err?.message || '');
        const alreadyGone = mine && err?.status === 404;
        if (alreadyThere || alreadyGone) return;
        editReactions(mine ? put : take);
        if (err?.sessionExpired) return;
        showToast(userMessage(err, mine ? "Removing your reaction didn't save. Try again." : "Your reaction didn't save. Try again."), 'error');
      })
      .finally(() => { dmReactionBusyRef.current.delete(busyKey); });
  };

  /* The seven props MessageList forwards into a memoised MessageRow. */
  const stableDmColour = useStableFn((run) => (run.isMine ? DM_OWN_COLOUR : DM_FRIEND_COLOUR));
  /* MessageRow calls these while it renders, so they do not go through useStableFn. */
  const renderCardRef = React.useRef(null);
  const renderStatusRef = React.useRef(null);
  const stableDmCard = React.useCallback((m) => (renderCardRef.current ? renderCardRef.current(m) : null), []);
  const stableDmStatus = React.useCallback((m) => (renderStatusRef.current ? renderStatusRef.current(m) : null), []);
  const stableDmLoadOlder = useStableFn(() => loadOlderDms(selectedDmId, oldestServerId(dmSourceRows)));
  const stableDmLongPress = useStableFn((m, detail) => openDmActions(m, detail));
  const stableDmSwipeReply = useStableFn((m) => startDmReply(m));
  const stableDmOpenImage = useStableFn((m) => photo.open(originalDmRow(m)));
  const stableDmReactionTap = useStableFn((emoji, m) => toggleDmReaction(emoji, m));

  /* Children render after this line, so they call this render's copy. */
  renderCardRef.current = renderDmCard;
  renderStatusRef.current = renderDmStatus;

  return currentScreen === 'dmDetail' && selectedDm && (
    /* The keyboard's height is spent once, on this column. */
    <div key="dm-detail-screen" ref={edgeBack} className="screen-enter" style={{ display: 'flex', flexDirection: 'column', height: '100%', boxSizing: 'border-box', paddingBottom: keyboard.bottomInset, backgroundColor: 'var(--bg-card-solid)' }}>
      <div style={{ padding: '6px 10px 5px 4px', background: colors.navyBg, flexShrink: 0, boxShadow: '0 2px 10px rgba(0,0,0,0.1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button aria-label="Back" className="hit44" onClick={leaveToList} style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', background: 'none', border: 'none', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft('white', 20)}</button>
          <button
            className="hit44"
            aria-label={`About ${selectedDm.name}`}
            onClick={() => openUserProfile({ id: selectedDmId, name: selectedDm.name, image: selectedDm.image })}
            style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)', border: 'none', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-label)', fontWeight: '600', color: 'white', flexShrink: 0, cursor: 'pointer' }}
          >
            {selectedDm.image ? <img src={selectedDm.image} alt="" style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(selectedDm.name)}
          </button>
          <h2 style={{ flex: 1, fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontWeight: '600', color: 'white', fontSize: 'var(--t-title)', margin: 0, lineHeight: '1.3', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selectedDm.name}</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          </div>
          <div style={{ position: 'relative', flexShrink: 0 }}>
            <button aria-label="More options" className="hit44" onClick={() => setShowDmMenu(!showDmMenu)} ref={dmMenuButtonRef} aria-expanded={showDmMenu} style={{ width: '34px', height: '34px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'rgba(255,255,255,0.15)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.moreVertical('white', 16)}</button>
            {showDmMenu && (
              <div ref={dmMenuRef} style={{ position: 'absolute', top: '38px', right: 0, backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', minWidth: '200px', zIndex: 60, overflow: 'hidden', border: '1px solid var(--border-subtle)' }}>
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
        {connectionState !== 'online' && <div style={{ display: 'flex', alignItems: 'center', gap: '5px', paddingLeft: '80px', marginTop: '2px' }}>
          <span style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.55)', fontWeight: '500' }}>{connectionState === 'offline' ? 'You are offline' : 'reconnecting...'}</span>
        </div>}
      </div>

      {showDmMenu && <div onClick={() => setShowDmMenu(false)} style={{ position: 'absolute', inset: 0, zIndex: 55 }} />}

      {showDmChatSearch && (
        <div style={{ padding: '8px 14px', backgroundColor: 'var(--bg-card-solid)', borderBottom: '1px solid var(--divider)', display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
          <SearchInputLocal aria-label="Search messages" inputRef={dmChatSearchRef} type="text" initialValue={dmChatSearch} onCommit={setDmChatSearch} placeholder="Search messages..." style={{ flex: 1, padding: '8px 12px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)', border: 'none', fontSize: 'var(--t-label)', outline: 'none' }} />
          {dmChatSearch && <button aria-label="Clear search" className="hit44" onClick={() => setDmChatSearch('')} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>{Icons.x(colors.textSecondary, 14)}</button>}
        </div>
      )}

      {showDmChatSearch && dmChatSearch.trim() && dmMatchCount > 0 && (
        <div style={{ textAlign: 'center', padding: '8px 12px 0', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0 }}>
          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-card)', padding: '4px 12px', borderRadius: 'var(--r-md)' }}>
            {dmMatchCount} matching messages
          </span>
        </div>
      )}

      {/* The system prompt is reached from the button and from nothing else. */}
      {dmSentOne && !dmBlocked[String(selectedDmId)] && !dmNotConnected[selectedDmId]
        && notifStatus !== 'granted' && notifStatus !== 'denied'
        && notifStatus !== 'unsupported' && !notifAskDismissed && keyboard.bottomInset === 0 && (
        <NotifyAsk
          line="Flock can tell you when they reply here."
          colors={colors}
          onContinue={(e) => {
            confirmClick(e);
            dismissNotifAsk();
            turnOnNotifications('dm', { setNotifStatus, showToast });
          }}
        />
      )}

      {/* Location sharing indicator */}
      {dmSharingLocation ? (
        <div style={{ padding: '8px 14px', backgroundColor: 'var(--nest-hero-bg)', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
          <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', margin: 0, flex: 1 }}>Sharing your location with {selectedDm.name}</p>
          {dmMemberLocation && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--nest-hero-meta)', fontWeight: '500' }}>{selectedDm.name} sharing too</span>}
          <button className="hit44" onClick={() => { dmStopSharingLocation(dmSharingLocation); setDmSharingLocation(null); }} style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', border: '1px solid rgba(255,255,255,0.3)', background: 'rgba(255,255,255,0.15)', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Stop</button>
        </div>
      ) : dmMemberLocation && (
        <div style={{ padding: '8px 14px', backgroundColor: 'var(--nest-hero-bg)', flexShrink: 0 }}>
          <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', margin: 0 }}>{selectedDm.name} is sharing their location</p>
        </div>
      )}

      <PinStrip
        model={dmPinnedVenue ? {
          kind: 'venue',
          name: dmPinnedVenue.name,
          // A Google photo only where the strip's tap reaches the venue's sheet, which credits it.
          thumbUrl: dmPinnedVenue.place_id ? resolveVenuePhoto(dmPinnedVenue.photo_url) : null,
          placeId: dmPinnedVenue.place_id || null,
        } : null}
        onOpen={openPinnedVenue}
        onChangePlace={pickAPlaceForThisDm}
        onUnpin={() => unpinDmVenueNow(selectedDmId)}
      />

      {showDmVotePanel && (() => {
        /* By name too, for an older server's tally. */
        const me = { id: authUser?.id, name: authUser?.name };
        const totalVoters = votersCounted(dmVenueVotes);
        const myVote = dmVenueVotes.find(v => votedFor(v, me))?.venue_name || null;
        const pinnedName = dmPinnedVenue?.name || null;

        const handleDmQuickVote = (venueName, venueId) => {
          // For putting back a send that never left the device.
          const previousVotes = dmVenueVotes;
          const existing = dmVenueVotes.find(v => v.venue_name === venueName);
          if (existing && votedFor(existing, me)) return; // already voted here
          // Off the option that held it, onto this one.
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
            {/* The safe area is inside the padding, or the last row sits under the home
                indicator. */}
            <div ref={dmVoteSheetDrag.sheetRef} className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '80%', overflowY: 'auto' }}>
              <div className="sheet-grab" {...dmVoteSheetDrag.handleProps} style={{ margin: '-20px -20px 0', padding: '12px 20px 0' }}>
              <div aria-hidden="true" style={{ width: '40px', height: '4px', backgroundColor: 'var(--pill-bg)', borderRadius: '2px', margin: '0 auto 12px' }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <div>
                  <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>{Icons.vote(colors.navy, 20)} Vote for a venue</h2>
                  {/* Printed only when the read behind it landed. */}
                  {!dmVenueVotesError && (
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>{totalVoters} vote{totalVoters !== 1 ? 's' : ''} cast{myVote ? ` · You voted for ${myVote}` : ''}</p>
                  )}
                </div>
                <button aria-label="Close" className="hit44" onClick={() => setShowDmVotePanel(false)} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 18)}</button>
              </div>
              </div>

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
                    const deal = dealOf(v.deal);
                    return (
                      <button key={v.venue_name} className="hit44 glass-btn glass-secondary" onClick={(e) => { confirmClick(e); isMyVote ? handleDmUnvote() : handleDmQuickVote(v.venue_name, v.venue_id); }} style={{ width: '100%', textAlign: 'left', padding: '12px 14px', borderRadius: 'var(--r-md)', border: v.isPinned ? `2px solid ${colors.navy}` : isMyVote ? `2px solid ${colors.navy}` : '1.5px solid var(--border-default)', backgroundColor: v.isPinned ? `${colors.navy}05` : isMyVote ? `${colors.navy}06` : 'var(--bg-card-solid)', cursor: 'pointer', position: 'relative', overflow: 'hidden', transition: 'opacity 0.2s' }}>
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
                /* Only when the read landed: somebody else may well have voted. */
                <div style={{ padding: '20px', textAlign: 'center', backgroundColor: 'var(--bg-tertiary)', borderRadius: 'var(--r-md)', marginBottom: '16px' }}>
                  {userLocation ? (
                    <>
                      <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 8px' }} />
                      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: 0, fontWeight: '500' }}>{suggestedVenues.length > 0
                        ? 'No votes yet. Vote for a place below, or share one of your own.'
                        : 'No votes yet. Put the first place up.'}</p>
                    </>
                  ) : (
                    /* With no location suggestedVenues stays empty, so this names that and
                       opens the door to it. */
                    <>
                      <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '0 auto 8px' }} />
                      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-tertiary)', margin: '0 0 12px', fontWeight: '500' }}>No votes yet. To see places to suggest, Flock needs your location.</p>
                      <button className="hit44 glass-btn glass-secondary" onClick={() => { leaveDmScreen(); setPickingVenueForDm(true); setPickingVenueForCreate(true); setCurrentTab('explore'); setCurrentScreen('main'); }} style={{ padding: '10px 18px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Browse venues on Discover</button>
                    </>
                  )}
                </div>
              )}

              <SuggestedVenues
                venues={suggestedVenues}
                fromLabel={venuesFromLabel}
                onVote={(e, venue) => { confirmClick(e); handleDmQuickVote(venue.name, venue.place_id); }}
                onOpen={openListVenue}
                colors={colors}
                getCategoryColor={getCategoryColor}
                onVenuePhotoError={onVenuePhotoError}
              />

              <button className="hit44 glass-btn glass-secondary" onClick={() => { setShowDmVotePanel(false); setShowDmVenueSearch(true); }} style={{ width: '100%', padding: '12px', borderRadius: 'var(--r-md)', border: `2px dashed ${colors.creamDark}`, backgroundColor: 'transparent', color: 'var(--text-tertiary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', marginTop: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}>
                {Icons.plus(colors.textTertiary, 14)} Share a venue to chat
              </button>
            </div>
          </div>
        );
      })()}

      {showDmVenueSearch && (
        <div className="modal-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 50 }}>
            <DialogBehavior onClose={() => setShowDmVenueSearch(false)} label="Share a venue" />
          <div className="modal-content sheet-rise" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px 20px calc(20px + var(--safe-bottom))', width: '100%', maxHeight: '70%', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>{Icons.mapPin(colors.navy, 20)} Share a venue</h2>
              <button aria-label="Close" className="hit44" onClick={() => setShowDmVenueSearch(false)} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x(colors.textSecondary, 18)}</button>
            </div>

            {dmPinnedVenue ? (
              <div style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--accent-purple-bg)', border: `2px solid ${colors.steel}40`, marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '40px', height: '40px', borderRadius: 'var(--r-sm)', background: colors.steel, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  {Icons.mapPin('white', 18)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: colors.steel, margin: '0 0 2px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Pinned venue</p>
                  <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dmPinnedVenue.name}</p>
                  {dmPinnedVenue.addr && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dmPinnedVenue.addr}</p>}
                  {/* Name and address are Google Maps data, so the block credits Google. */}
                  {dmPinnedVenue.place_id && <GoogleMapsMark style={{ display: 'block', marginTop: '2px' }} />}
                </div>
                <button className="hit44 glass-btn glass-primary" onClick={(e) => { confirmClick(e); sendDmMessage({ text: `Check out ${dmPinnedVenue.name}!`, message_type: 'venue_card', venue_data: { name: dmPinnedVenue.name, addr: dmPinnedVenue.addr, stars: dmPinnedVenue.rating, rating: dmPinnedVenue.rating, photo_url: dmPinnedVenue.photo_url, place_id: dmPinnedVenue.place_id }, noReply: true }); setShowDmVenueSearch(false); }} style={{ padding: '8px 12px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.steel, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap', position: 'relative', overflow: 'hidden' }}>Share this</button>
              </div>
            ) : (
              <div style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, flex: 1 }}>Nothing is pinned to this chat yet. Pick a place to pin it, or share one from the list below.</p>
                <button className="hit44 glass-btn glass-secondary" onClick={pickAPlaceForThisDm} style={{ padding: '8px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, background: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}>Pick a place</button>
              </div>
            )}

            <p style={{ fontSize: 'var(--t-micro)', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '12px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Or select a different venue:</p>
            <ShareVenueList
              venues={allVenues}
              empty={(
                /* Venue search down, not an empty list. */
                <div style={{ padding: '16px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-default)', textAlign: 'center' }}>
                  <BirdieStill size={64} style={{ margin: '0 auto 8px' }} />
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px', lineHeight: '1.5' }}>{userLocation
                    ? 'No venues to show here. Venue search is unavailable right now, so there is nothing to pick from yet.'
                    : "No places to list yet, because Flock doesn't have your location. Search for one instead."}</p>
                  {userLocation ? (
                    <button className="hit44 glass-btn glass-secondary" onClick={() => setShowDmVenueSearch(false)} style={{ padding: '10px 20px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Close</button>
                  ) : (
                    <button className="hit44 glass-btn glass-secondary" onClick={() => { leaveDmScreen(); setShowDmVenueSearch(false); setPickingVenueForDm(true); setPickingVenueForCreate(true); setCurrentTab('explore'); setCurrentScreen('main'); }} style={{ padding: '10px 20px', borderRadius: 'var(--r-md)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Search for a place</button>
                  )}
                </div>
              )}
              crowdOf={(venue) => ({ score: typeof venue.crowd === 'number' ? venue.crowd : null })}
              onShare={(e, venue) => {
                confirmClick(e);
                sendDmMessage({ text: `Check out ${venue.name}!`, message_type: 'venue_card', venue_data: { name: venue.name, addr: venue.addr, stars: venue.stars, rating: venue.rating || venue.stars, price: venue.price, price_level: venue.price_level, photo_url: venue.photo_url, place_id: venue.place_id, category: venue.category, type: venue.type, crowd: venue.crowd }, noReply: true });
                setShowDmVenueSearch(false);
              }}
              onOpen={openListVenue}
              colors={colors}
              getCategoryColor={getCategoryColor}
              onVenuePhotoError={onVenuePhotoError}
              resolveVenuePhoto={resolveVenuePhoto}
            />
          </div>
        </div>
      )}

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
                noteDmHidden(selectedDm);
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

      <PhotoViewer photo={photo} DialogBehavior={DialogBehavior} />

      {/* dmRows is the filtered, quote-resolved, highlighted view of the thread. */}
      <MessageList
        /* The scroller, handed to the dock. */
        registerScroller={registerDmScroller}
        onTouch={keyboard.dismissOnDrag}
        rows={dmRows}
        threadKey={`${selectedDmId}:${tapSeq || 0}`}
        myId={myDmId}
        colourFor={stableDmColour}
        renderCard={stableDmCard}
        renderStatus={stableDmStatus}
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
        emptyState={dmRows.length > 0 ? null : dmMessagesError && !dmSearchQuery ? (
          /* A failed read must not read as an empty thread. */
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
              {selectedDm.image ? <img src={selectedDm.image} alt="" style={{ width: '60px', height: '60px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(selectedDm.name)}
            </div>
            <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>{dmBlocked[String(selectedDmId)] ? selectedDm.name : `Chat with ${selectedDm.name}`}</h3>
            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{dmBlocked[String(selectedDmId)] ? 'These messages are not available.' : dmFirstMessageAsks ? 'Your first message goes with a friend request.' : 'Say hi to start the conversation.'}</p>
            <BirdieStill bird={WARM_BIRD} size={64} style={{ margin: '16px auto 0' }} />
          </div>
        )}
      />

      {/* The composer below is replaced rather than disabled, so the reason is on screen. */}
      {dmBlocked[String(selectedDmId)] && (
        <div style={{ padding: '14px 16px calc(14px + var(--safe-bottom))', borderTop: '1px solid var(--divider)', backgroundColor: 'var(--bg-tertiary)', flexShrink: 0 }}>
          <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 4px' }}>You can no longer message {selectedDm.name}</p>
          <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
            This conversation is closed on both sides. Anyone you have blocked yourself can be unblocked under You, in Blocked accounts.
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
                showToast(userMessage(err, FRIEND_REQUEST_REFUSED), 'error');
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

      <TypingRow name={dmIsTyping && (dmTypingUser || selectedDm.name)} />

      {!dmBlocked[String(selectedDmId)] && (
      <>
        <ChatInputBar
          variant="dm"
          maxLength={MESSAGE_MAX_CHARS}
          disabled={dmWaiting}
          disabledReason={dmWaiting ? `You can write more once ${selectedDm.name} accepts your friend request.` : ''}
          threadName={selectedDm.name}
          registerBar={keyboard.registerBar}
          registerInput={keyboard.registerInput}
          draftStore={dmDraftStoreRef.current}
          onChange={(next) => {
            writeDmDraft(next);
            setDmComposerHasRealText(next.trim().length > 0);
            /* App.js's handler is written against a change event. */
            handleDmInputChange({ target: { value: next } });
          }}
          onSend={() => {
            /* A photo waiting to go takes the draft with it as its caption. */
            if (showDmImagePreview && dmPendingImage) {
              const image = dmPendingImage;
              const caption = dmDraftRef.current.trim();
              setShowDmImagePreview(false);
              setDmPendingImage(null);
              writeDmDraft('');
              setDmComposerHasRealText(false);
              /* App.js owns the shared draft ref, so it is cleared there as well. */
              setChatInput('');
              sendDmMessage({ text: caption, message_type: 'image', image_url: image });
              return;
            }
            if (canSendDmText) sendDmMessage();
          }}
          onCamera={() => openCameraViewfinder('dm')}
          onLibrary={() => dmGalleryInputRef.current?.click()}
          onPlus={() => setDmPlusOpen(true)}
          pendingImage={showDmImagePreview ? dmPendingImage : null}
          onRemoveImage={() => { setShowDmImagePreview(false); setDmPendingImage(null); }}
            replyTo={dmReplyingTo && { ...dmReplyingTo, preview: messagePreview(dmReplyingTo) }}
          onCancelReply={() => setDmReplyingTo(null)}
          sharingLocation={!!dmSharingLocation}
          onStopSharingLocation={() => {
            dmStopSharingLocation(dmSharingLocation);
            setDmSharingLocation(null);
          }}
        />
        <input ref={dmGalleryInputRef} type="file" accept="image/*" onChange={handleDmImageSelect} style={{ display: 'none' }} />

        <ComposerPlusSheet
          open={dmPlusOpen}
          onClose={() => setDmPlusOpen(false)}
          chatName={selectedDm.name}
          DialogBehavior={DialogBehavior}
          onPickPhoto={() => { setDmPlusOpen(false); dmGalleryInputRef.current?.click(); }}
          onTakePhoto={() => { setDmPlusOpen(false); openCameraViewfinder('dm'); }}
          onSuggestPlace={() => { setDmPlusOpen(false); setShowDmVenueSearch(true); loadPopularVenues(); }}
          onShareLocation={dmSharingLocation ? undefined : () => {
            setDmPlusOpen(false);
            startDmLocationSharing(selectedDmId);
          }}
          onVenueVotes={() => { setDmPlusOpen(false); setShowDmVotePanel(true); loadPopularVenues(); }}
          onSearchMessages={() => { setDmPlusOpen(false); setShowDmChatSearch(!showDmChatSearch); }}
        />
      </>
      )}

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
            style={{ position: 'absolute', top: `${dmActionTop}px`, left: '50%', transform: 'translateX(-50%)', width: 'max-content', maxWidth: 'calc(100% - 24px)', display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: '4px', backgroundColor: 'var(--bg-card-solid)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--r-lg)', padding: '4px 8px', boxShadow: 'var(--card-shadow)' }}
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
              <button aria-label="View photo full size" className="hit44" onClick={(e) => { e.stopPropagation(); const m = dmActionMessage; closeDmActions(); photo.open(m); }} style={{ fontSize: 'var(--t-body)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 6px', borderRadius: 'var(--r-sm)', color: colors.navy, fontWeight: '600' }} title="View photo">{Icons.eye(colors.navy, 14)}</button>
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