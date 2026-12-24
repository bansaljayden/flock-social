import React from 'react';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import { onVenuePhotoError } from '../lib/venuePhoto';
import { initialOf } from '../lib/initialOf';
import { wasCalledOff } from '../lib/planNight';
import { GoogleMapsMark } from '../components/ui/GoogleCredit';

export default function ChatListScreen({
  // Declared at App.js module scope and shared with screens other than this
  // one, so they stay declared there and arrive here.
  EmptyMark,
  ListSkeleton,
  SearchInputLocal,
  messagePreview,
  // Also App.js module scope, and read by this screen alone now.
  conversationStamp,
  flockTileInitial,
  flockTileSwatch,
  // Everything else is declared in FlockAppInner and stays declared there.
  BottomNav,
  SafetyButton,
  chatListSearchRef,
  chatSearch,
  colors,
  declinedFlockInvites,
  directMessages,
  dmsError,
  dmsLoading,
  // How far the docked SOS button reaches up from the tab bar (App.js
  // dockedRowHeight). Zero for a caller that hands none.
  dockedRowHeight = 0,
  editingFlockList,
  feedScroll,
  flockOrder,
  flocks,
  flocksError,
  flocksLoading,
  getRelativeTime,
  // The invite being joined right now, or null. Set from the tap until the
  // server answers; App.js's handleAcceptFlockInvite explains the rest.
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
}) {
    const totalConversations = flocks.length + directMessages.length;
    // Both lists on this screen fetch on mount. Until they answer, the screen
    // shows skeleton rows rather than "No conversations yet".
    const conversationsLoading = (flocksLoading || dmsLoading) && totalConversations === 0;
    // And if either read FAILED, the screen has not learned that this inbox is empty, so
    // it may not say so.
    const conversationsError = flocksError || dmsError;
    const retryConversations = () => {
      if (flocksError) loadFlocks();
      if (dmsError) loadDmConversations();
    };

    // Sort flocks: pinned first, then by custom order, then default
    const sortedFlocks = [...flocks].sort((a, b) => {
      const aPinned = pinnedFlockIds.includes(a.id);
      const bPinned = pinnedFlockIds.includes(b.id);
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      const aOrder = flockOrder.indexOf(a.id);
      const bOrder = flockOrder.indexOf(b.id);
      if (aOrder !== -1 && bOrder !== -1) return aOrder - bOrder;
      if (aOrder !== -1) return -1;
      if (bOrder !== -1) return 1;
      return 0;
    });

    const filteredDms = directMessages.filter(dm => !chatSearch || dm.name.toLowerCase().includes(chatSearch.toLowerCase()));
    const filteredFlocks = sortedFlocks.filter(f => !chatSearch || f.name.toLowerCase().includes(chatSearch.toLowerCase()));
    const filteredDeclinedInvites = declinedFlockInvites.filter(f => !chatSearch || f.name.toLowerCase().includes(chatSearch.toLowerCase()));

    const swapInFullOrder = (flockId, otherId) => {
      const full = sortedFlocks.map(f => f.id);
      const i = full.indexOf(flockId);
      const j = full.indexOf(otherId);
      if (i === -1 || j === -1) return;
      [full[i], full[j]] = [full[j], full[i]];
      setFlockOrder(full);
    };

    const moveFlockUp = (flockId) => {
      const visible = filteredFlocks.map(f => f.id);
      const idx = visible.indexOf(flockId);
      if (idx <= 0) return;
      // Only swap within the same group (pinned/unpinned)
      const isPinned = pinnedFlockIds.includes(flockId);
      const aboveIsPinned = pinnedFlockIds.includes(visible[idx - 1]);
      if (isPinned !== aboveIsPinned) return;
      swapInFullOrder(flockId, visible[idx - 1]);
    };

    const moveFlockDown = (flockId) => {
      const visible = filteredFlocks.map(f => f.id);
      const idx = visible.indexOf(flockId);
      if (idx === -1 || idx >= visible.length - 1) return;
      const isPinned = pinnedFlockIds.includes(flockId);
      const belowIsPinned = pinnedFlockIds.includes(visible[idx + 1]);
      if (isPinned !== belowIsPinned) return;
      swapInFullOrder(flockId, visible[idx + 1]);
    };

    const togglePin = (flockId) => {
      setPinnedFlockIds(prev => prev.includes(flockId) ? prev.filter(id => id !== flockId) : [...prev, flockId]);
    };

    return (
      <div key="chat-list-screen-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
        {/* Header */}
        <div style={{ padding: '20px 16px 16px', background: colors.navyBg, flexShrink: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-display)', fontWeight: '600', color: 'white', margin: 0, letterSpacing: '-0.005em' }}>Messages</h1>
              <p style={{ fontSize: 'var(--t-meta)', color: 'rgba(255,255,255,0.5)', margin: '2px 0 0', fontWeight: '500' }}>{totalConversations} conversation{totalConversations !== 1 ? 's' : ''}</p>
            </div>
            {/* An 8px gap puts the three 36px buttons on a 44pt pitch, so each one's
                .hit44 overlay stops where its neighbour's starts. */}
            <div style={{ display: 'flex', gap: '8px' }}>
              <button aria-label="Reorder your flocks" aria-pressed={editingFlockList} className="hit44" onClick={() => setEditingFlockList(!editingFlockList)} style={{ width: '36px', height: '36px', borderRadius: 'var(--r-md)', border: editingFlockList ? '2px solid white' : 'none', backgroundColor: editingFlockList ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.12)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'opacity 0.2s' }}>
                {Icons.gripVertical('white', 16)}
              </button>
              <button aria-label="New message" className="hit44" onClick={() => setShowNewDmModal(true)} style={{ width: '36px', height: '36px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: 'var(--icon-bg)', color: colors.navy, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'opacity 0.2s', boxShadow: '0 2px 8px rgba(0,0,0,0.15)' }}>
                {Icons.plus(colors.navy, 16)}
              </button>
              <button aria-label="Search chats" aria-expanded={showChatSearch} className="hit44" onClick={() => { setShowChatSearch(!showChatSearch); if (!showChatSearch) setTimeout(() => chatListSearchRef.current?.focus(), 50); }} style={{ width: '36px', height: '36px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: showChatSearch ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.12)', color: 'white', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'opacity 0.2s' }}>
                {Icons.search('white', 16)}
              </button>
            </div>
          </div>

          {/* Search bar */}
          {showChatSearch && (
            <div style={{ marginTop: '12px', position: 'relative' }}>
              <SearchInputLocal aria-label="Search conversations" inputRef={chatListSearchRef} type="text" initialValue={chatSearch} onCommit={setChatSearch} placeholder="Search conversations..." style={{ width: '100%', padding: '10px 14px 10px 36px', borderRadius: 'var(--r-md)', border: 'none', fontSize: 'var(--t-label)', fontWeight: '500', outline: 'none', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)', boxSizing: 'border-box' }} autoComplete="off" />
              <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}>{Icons.search(colors.textTertiary, 14)}</span>
            </div>
          )}

          {/* Edit mode: the way out, at the right of the header. */}
          {editingFlockList && (
            <div style={{ marginTop: '10px', padding: '8px 12px', backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 'var(--r-sm)', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
              <button className="hit44" onClick={() => setEditingFlockList(false)} style={{ background: 'none', border: 'none', color: colors.cream, cursor: 'pointer', fontSize: 'var(--t-meta)', fontWeight: '600', padding: '2px 8px' }}>Done</button>
            </div>
          )}
        </div>

        <div ref={feedScroll.chat.ref} onScroll={feedScroll.chat.onScroll} style={{ flex: 1, overflowY: 'auto', padding: `8px 12px ${12 + dockedRowHeight}px` }}>
          {/* Direct Messages section */}
          {filteredDms.length > 0 && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 4px 8px' }}>
                <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)' }}>Direct messages</span>
                <div style={{ flex: 1, height: '1px', backgroundColor: 'var(--pill-bg)' }} />
              </div>
              {filteredDms.map((dm) => {
                // `hadContent` is what tells the preview that an empty body here is a
                // real message, not an empty inbox.
                const lastMsg = dm.messages?.length > 0
                  ? dm.messages[dm.messages.length - 1]
                  : (dm.lastMessage || dm.lastMessageTime
                      ? { text: dm.lastMessage || '', sender: dm.lastMessageIsYou ? 'You' : dm.name, hadContent: true }
                      : null);
                const lastMsgPreview = messagePreview(lastMsg);
                return (
                  <button className="hit44 press-row" key={`dm-${dm.userId}`} onClick={() => { setSelectedDmId(dm.userId); setCurrentScreen('dmDetail'); setDirectMessages(prev => prev.map(d => d.userId === dm.userId ? { ...d, unread: 0 } : d)); }} style={{ width: '100%', textAlign: 'left', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '12px 14px', marginBottom: '6px', border: dm.unread ? `1.5px solid ${colors.navy}15` : `1px solid var(--border-default)`, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '12px', transition: 'opacity 0.2s', boxShadow: dm.unread ? '0 2px 12px rgba(13,40,71,0.08)' : '0 1px 4px rgba(0,0,0,0.03)' }}>
                    <div style={{ position: 'relative', flexShrink: 0 }}>
                      <div style={{ width: '46px', height: '46px', borderRadius: 'var(--r-pill)', background: colors.navyBg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-title)', fontWeight: '700', color: 'white', overflow: 'hidden' }}>
                        {dm.image ? <img src={dm.image} alt="" style={{ width: '46px', height: '46px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(dm.name)}
                      </div>
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '3px' }}>
                        <h2 style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dm.name}</h2>
                        {dm.lastMessageTime && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', fontWeight: '500', flexShrink: 0, marginLeft: '8px', whiteSpace: 'nowrap' }}>{conversationStamp(dm.lastMessageTime)}</span>}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                <p style={{ fontSize: 'var(--t-meta)', color: dm.unread ? colors.navy : 'var(--text-tertiary)', fontWeight: dm.unread ? '500' : '400', margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lastMsgPreview && lastMsg?.sender === 'You' ? 'You: ' : ''}{lastMsgPreview || 'Start a conversation'}</p>
                      </div>
                    </div>
                    {dm.unread > 0 && (
                      <div style={{ minWidth: '20px', height: '20px', padding: '0 6px', borderRadius: 'var(--r-pill)', backgroundColor: '#B91C1C', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        {dm.unread > 99 ? '99+' : dm.unread}<span className="sr-only"> unread messages</span>
                      </div>
                    )}
                  </button>
                );
              })}
            </>
          )}

          {/* Pending Flock Invites */}
          {pendingFlockInvites.length > 0 && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 4px 8px' }}>
                <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)' }}>Pending invites</span>
                <div style={{ flex: 1, height: '1px', backgroundColor: 'var(--pill-bg)' }} />
                <span style={{ width: '18px', height: '18px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--accent-amber-bg)', color: 'var(--accent-amber-text)', fontSize: 'var(--t-meta)', fontWeight: '500', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{pendingFlockInvites.length}</span>
              </div>
              {pendingFlockInvites.map((f) => {
                const tapped = highlightedInviteId === f.id;
                const joining = acceptingInviteId === f.id;
                const inviteBusy = acceptingInviteId != null;
                return (
                <div
                  key={`invite-${f.id}`}
                  aria-busy={joining || undefined}
                  ref={tapped ? (el) => { if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }); } : undefined}
                  style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '12px 14px', marginBottom: '6px', border: tapped ? '2px solid #F59E0B' : '1.5px solid #FDE68A', display: 'flex', alignItems: 'center', gap: '12px', boxShadow: tapped ? '0 0 0 4px rgba(245,158,11,0.18)' : '0 2px 12px rgba(245,158,11,0.08)' }}
                >
                  <div style={{ width: '46px', height: '46px', borderRadius: 'var(--r-md)', background: '#F59E0B', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 2px 8px rgba(245,158,11,0.2)', flexShrink: 0 }}>
                    {Icons.mail('white', 20)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <h2 style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: '0 0 2px', overflowWrap: 'anywhere' }}>{f.name}</h2>
                    {/* Tapping it opens the person card. */}
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>
                      Invited by{' '}
                      {f.hostId != null ? (
                        <button
                          aria-label={`About ${f.host}`}
                          onClick={() => openUserProfile({ id: f.hostId, name: f.host })}
                          style={{ background: 'none', border: 'none', padding: 0, fontSize: 'inherit', fontFamily: 'inherit', fontWeight: '600', color: colors.navy, textDecoration: 'underline', cursor: 'pointer' }}
                        >
                          {f.host}
                        </button>
                      ) : f.host}
                    </p>
                    {/* A decision needs the when, the where and the who. */}
                    <p role={joining ? 'status' : undefined} style={{ fontSize: 'var(--t-meta)', color: joining ? 'var(--text-secondary)' : 'var(--text-tertiary)', fontWeight: joining ? '600' : undefined, margin: '2px 0 0', overflowWrap: 'anywhere' }}>
                      {joining
                        ? 'Joining…'
                        : <>{f.time && f.time !== 'TBD' ? f.time : 'Time still open'} · {f.venue && f.venue !== 'TBD' ? f.venue : 'Venue still open'} · {f.memberCount || 1} going</>}
                    </p>
                  </div>
                  {/* Stacked, because side by side the two words leave the details too
                      narrow on a 320px phone. The 12px gap keeps the 44px targets apart. */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', flexShrink: 0 }}>
                    <button aria-label={`Join ${f.name}`} className="hit44" disabled={inviteBusy} onClick={() => handleAcceptFlockInvite(f.id)} style={{ height: '32px', padding: '0 12px', borderRadius: 'var(--r-pill)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', whiteSpace: 'nowrap', cursor: joining ? 'wait' : inviteBusy ? 'default' : 'pointer', opacity: inviteBusy && !joining ? 0.5 : joining ? 0.7 : 1 }}>
                      Join
                    </button>
                    <button aria-label={`Decline ${f.name}`} className="hit44" disabled={inviteBusy} onClick={() => handleDeclineFlockInvite(f.id)} style={{ height: '32px', padding: '0 12px', borderRadius: 'var(--r-pill)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', whiteSpace: 'nowrap', cursor: inviteBusy ? 'default' : 'pointer', opacity: inviteBusy ? 0.5 : 1 }}>
                      Decline
                    </button>
                  </div>
                </div>
                );
              })}
              {/* The rows name each plan's venue, which is a Google place's name in
                  nearly every plan, so the list ends on Google's attribution
                  (components/ui/GoogleCredit.js). */}
              {pendingFlockInvites.some((f) => f.venue && f.venue !== 'TBD') && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 2px 0' }}>
                  <GoogleMapsMark />
                </div>
              )}
            </>
          )}

          {/* Flocks section */}
          {filteredFlocks.length > 0 && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 4px 8px' }}>
                <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)' }}>Flocks</span>
                <div style={{ flex: 1, height: '1px', backgroundColor: 'var(--pill-bg)' }} />
                <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', fontWeight: '500' }}>{filteredFlocks.length}</span>
              </div>
              {filteredFlocks.map((f, idx) => {
                const isPinned = pinnedFlockIds.includes(f.id);
                const lastMsg = f.messages[f.messages.length - 1];
                // A photo posted to a flock has no text, so the row said
                // "You: " and stopped. One line gets one label.
                const lastMsgPreview = messagePreview(lastMsg);
                // flockSeen is only the PUT watermark now, not the badge.
                const hasUnread = (f.unread || 0) > 0;
                const statusColor = f.status === 'completed' ? '#4a7ba7' : f.status === 'cancelled' ? '#9CA3AF' : f.status === 'confirmed' ? '#22C55E' : f.status === 'voting' ? '#F59E0B' : colors.steel;
                // statusColor tints the chip (there is no avatar dot: it repeated the
                // chip beside it).
                const statusTextColor = f.status === 'completed' ? 'var(--accent-blue-text)' : f.status === 'cancelled' ? 'var(--text-secondary)' : f.status === 'confirmed' ? 'var(--accent-green-text)' : f.status === 'voting' ? 'var(--accent-amber-text)' : 'var(--accent-purple-text)';
                // A locked-in plan is Locked in here as on the Nest, the plan
                // screen, the chat's header and the guest page, where this chip
                // alone called it Confirmed.
                const lockedIn = f.status === 'confirmed';
                const statusLabel = f.status === 'completed' ? 'Done' : f.status === 'cancelled' ? (wasCalledOff(f.status, f.eventTime) ? 'Cancelled' : 'Over') : f.status === 'confirmed' ? 'Locked in' : f.status === 'voting' ? 'Voting' : 'Planning';

                return (
                  <div key={`flock-${f.id}`} style={{ display: 'flex', alignItems: 'stretch', gap: '0', marginBottom: '6px' }}>
                    {/* Edit controls */}
                    {editingFlockList && (
                      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '2px', paddingRight: '6px', flexShrink: 0 }}>
                        <button aria-label="Move up" className="hit44" onClick={(e) => { e.stopPropagation(); moveFlockUp(f.id); }} style={{ width: '26px', height: '26px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: idx === 0 ? 'var(--bg-hover)' : 'var(--bg-card-solid)', cursor: idx === 0 ? 'default' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.08)', opacity: idx === 0 ? 0.4 : 1 }}>
                          {Icons.chevronUp(colors.navy, 14)}
                        </button>
                        <button aria-label="Move down" className="hit44" onClick={(e) => { e.stopPropagation(); moveFlockDown(f.id); }} style={{ width: '26px', height: '26px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: idx === filteredFlocks.length - 1 ? 'var(--bg-hover)' : 'var(--bg-card-solid)', cursor: idx === filteredFlocks.length - 1 ? 'default' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 1px 3px rgba(0,0,0,0.08)', opacity: idx === filteredFlocks.length - 1 ? 0.4 : 1 }}>
                          {Icons.chevronDown(colors.navy, 14)}
                        </button>
                      </div>
                    )}

                    {/* Flock card */}
                    <button className="hit44 press-row" onClick={() => { if (editingFlockList) return; setSelectedFlockId(f.id); setCurrentScreen('chatDetail'); simulateTyping(); }} style={{ flex: 1, textAlign: 'left', backgroundColor: isPinned ? `${colors.navy}06` : 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '12px 14px', border: isPinned ? `1.5px solid ${colors.navy}18` : `1px solid var(--border-default)`, cursor: editingFlockList ? 'default' : 'pointer', display: 'flex', alignItems: 'center', gap: '12px', transition: 'opacity 0.2s', boxShadow: isPinned ? '0 2px 12px rgba(13,40,71,0.06)' : '0 1px 4px rgba(0,0,0,0.03)', position: 'relative', overflow: 'hidden' }}>
                      {/* Tile — the flock's venue photo if it has picked one, otherwise
                          its initial on a colour keyed to its id. */}
                      <div style={{ position: 'relative', flexShrink: 0 }}>
                        {(() => {
                          const swatch = flockTileSwatch(f.id);
                          return (
                            <div style={{ width: '46px', height: '46px', borderRadius: 'var(--r-md)', overflow: 'hidden', boxShadow: '0 2px 10px rgba(13,40,71,0.18)', backgroundColor: swatch.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              {f.venuePhoto && f.venueId ? (
                                <img src={f.venuePhoto} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} onError={onVenuePhotoError} />
                              ) : (
                                <span aria-hidden="true" style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', color: swatch.fg, lineHeight: 1, letterSpacing: '-0.01em' }}>{flockTileInitial(f.name)}</span>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      {/* Content */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0 }}>
                            {isPinned && <span style={{ flexShrink: 0 }}>{Icons.pinFilled(colors.navy, 12)}</span>}
                            <h2 style={{ fontSize: 'var(--t-body)', fontWeight: hasUnread ? '600' : '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</h2>
                          </div>
                          <span style={{ fontSize: 'var(--t-meta)', color: hasUnread ? colors.navy : 'var(--text-tertiary)', fontWeight: hasUnread ? '500' : '400', flexShrink: 0, marginLeft: '8px' }}>{getRelativeTime(lastMsg?.time)}</span>
                        </div>

                        {/* Venue + status row */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '3px' }}>
                          <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: lockedIn ? 'var(--on-accent-blush)' : statusTextColor, backgroundColor: lockedIn ? 'var(--accent-blush)' : `${statusColor}15`, padding: '1px 6px', borderRadius: 'var(--r-xs)', whiteSpace: 'nowrap', flexShrink: 0 }}>{statusLabel}</span>
                          {f.venue && f.venue !== 'TBD' && (
                            <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.venue}</span>
                          )}
                          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', marginLeft: 'auto', flexShrink: 0 }}>{f.memberCount || 0} {Icons.users(colors.textTertiary, 12)}</span>
                        </div>

                        {/* The row still carries the name, the stage, the venue and the
                            headcount, so an absent line is quieter than a wrong sentence. */}
                        {lastMsg && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <p style={{ fontSize: 'var(--t-meta)', color: hasUnread ? colors.navy : 'var(--text-tertiary)', fontWeight: hasUnread ? '500' : '400', margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{`${lastMsg.sender === 'You' ? 'You' : lastMsg.sender}: ${lastMsgPreview}`}</p>
                          </div>
                        )}
                      </div>

                      {/* Pin button (edit mode) or unread badge */}
                      {editingFlockList ? (
                        <button aria-label={isPinned ? 'Unpin' : 'Pin'} aria-pressed={isPinned} className="hit44" onClick={(e) => { e.stopPropagation(); togglePin(f.id); }} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: isPinned ? `${colors.navy}12` : 'var(--bg-tertiary)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'opacity 0.2s' }}>
                          {isPinned ? Icons.pinFilled(colors.navy, 16) : Icons.pin(colors.textTertiary, 16)}
                        </button>
                      ) : hasUnread && (
                        <div style={{ minWidth: '20px', height: '20px', borderRadius: 'var(--r-pill)', padding: '0 6px', backgroundColor: '#B91C1C', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {f.unread > 99 ? '99+' : f.unread}
                          <span className="sr-only"> unread messages</span>
                        </div>
                      )}
                    </button>
                  </div>
                );
              })}
              {/* The tiles' venue photos and names are Google Maps data off a
                  Google map, so the list ends on Google's attribution
                  (components/ui/GoogleCredit.js), as the Explore list does.
              */}
              {filteredFlocks.some((f) => f.venueId && ((f.venue && f.venue !== 'TBD') || f.venuePhoto)) && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 2px 0' }}>
                  <GoogleMapsMark />
                </div>
              )}
            </>
          )}

          {/* Declined — plans this person said no to. */}
          {filteredDeclinedInvites.length > 0 && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 4px 8px' }}>
                <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)' }}>Declined</span>
                <div style={{ flex: 1, height: '1px', backgroundColor: 'var(--pill-bg)' }} />
              </div>
              {filteredDeclinedInvites.map((f) => (
                <div key={`declined-${f.id}`} style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '12px 14px', marginBottom: '6px', border: '1px solid var(--border-default)', display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{ width: '46px', height: '46px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <span aria-hidden="true" style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-secondary)', lineHeight: 1 }}>{flockTileInitial(f.name)}</span>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <h2 style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: '0 0 2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</h2>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>You said you could not make it{f.host ? `. From ${f.host}` : ''}</p>
                  </div>
                  {/* Same hold as an invite card: one join at a time, and the
                      button says it is working rather than sitting still. */}
                  <button aria-label={acceptingInviteId === f.id ? `Joining ${f.name}` : `Join ${f.name}`} className="hit44 glass-btn glass-navy" disabled={acceptingInviteId != null} onClick={() => handleRejoinDeclinedFlock(f.id)} style={{ padding: '8px 16px', borderRadius: 'var(--r-pill)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: acceptingInviteId === f.id ? 'wait' : acceptingInviteId != null ? 'default' : 'pointer', opacity: acceptingInviteId != null && acceptingInviteId !== f.id ? 0.5 : 1, flexShrink: 0, position: 'relative', overflow: 'hidden' }}>{acceptingInviteId === f.id ? 'Joining…' : 'Join'}</button>
                </div>
              ))}
            </>
          )}

          {/* Loading */}
          {conversationsLoading && <ListSkeleton label="Loading conversations" />}

          {/* Failed read. Never suppressed by a search box: a search over a
              list that did not load is not a search that found nothing. */}
          {!conversationsLoading && conversationsError && (
            <div style={{ ...styles.card, marginBottom: '10px' }}>
              <BirdNote
                layout="row"
                size={48}
                bird={WARM_BIRD}
                role="alert"
                title={conversationsError}
                action={<button className="hit44 glass-btn glass-navy" onClick={retryConversations} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>Try again</button>}
              />
            </div>
          )}

          {/* Empty state */}
          {!conversationsLoading && !conversationsError && filteredDms.length === 0 && filteredFlocks.length === 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '8px 20px 24px', minHeight: chatSearch ? '0' : 'calc(100vh - 300px)' }}>
              {/* The mark belongs to the true-empty inbox. A search that found
                  nothing is a different state and gets the small icon. */}
              {chatSearch ? <BirdieStill bird={WARM_BIRD} size={72} /> : <EmptyMark name="crowd" />}
              <h3 style={{ fontFamily: 'var(--font-display)', fontSize: chatSearch ? 'var(--t-title)' : 'var(--t-display)', fontWeight: '600', color: 'var(--text-primary)', margin: '14px 0 0', letterSpacing: '-0.005em', lineHeight: 1.15 }}>{chatSearch ? 'No results found' : 'No conversations yet'}</h3>
              <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: '6px 0 0', maxWidth: '280px' }}>{chatSearch ? 'Try a different search.' : 'Every flock gets its own chat. Start one and it shows up here.'}</p>
              {!chatSearch && (
                <button className="hit44" onClick={() => { setCurrentTab('home'); setCurrentScreen('create'); }} style={{ marginTop: '14px', minHeight: '44px', padding: '10px 14px', background: 'none', border: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Start a flock</button>
              )}
            </div>
          )}
        </div>
        {SafetyButton()}
        {BottomNav()}
      </div>
    );
}
