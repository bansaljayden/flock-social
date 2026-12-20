import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import DayDivider from './DayDivider';
import MessageGroup from './MessageGroup';
import { groupRows } from './groupRows';
import './chat.css';

/**
 * Bottom anchored, and it never moves the page under a reader who is looking at something
 * else.
 *
 * What this replaces. The `<div onScroll=...>` in `screens/ChatDetail.js` and
 * its twin in `screens/DmDetail.js`, together with the "Jump to latest" pill
 * they both carry and the `daySeparatorFor` call they both make per row.
 *
 *   3. Loading an older page keeps the reader on the message they were
 *      reading. The rows go on above them and the scroll offset is corrected
 *      by exactly the height that appeared, in a layout effect, before the
 *      browser paints. Without that, "Load earlier messages" throws the reader
 *      to a random point in last Tuesday.
 */

/* The follow band, and why it is two numbers and not one. */
const LEAVE_BOTTOM_PX = 600;
const RETURN_BOTTOM_PX = 200;

/* One shared empty array, so a screen that renders before its rows exist does
   not hand the layout effect a new reference on every render. */
const NO_ROWS = [];

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (err) {
    return false;
  }
}

function scrollToBottom(el, smooth) {
  if (!el) return;
  if (smooth && !prefersReducedMotion() && typeof el.scrollTo === 'function') {
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      return;
    } catch (err) {
      // Some engines have the method and refuse the options object. Fall
      // through to the assignment, which every one of them honours.
    }
  }
  el.scrollTop = el.scrollHeight;
}

/* Where a row's top edge sits in the box, for rule 3. */
function rowTop(el, id) {
  if (!el || id == null) return NaN;
  let node = null;
  try {
    node = el.querySelector(`[data-message-id="${String(id).replace(/["\\]/g, '\\$&')}"]`);
  } catch (err) {
    node = null;
  }
  return node ? node.offsetTop : NaN;
}

function MessageList({
  rows,
  syntheticIds,
  threadKey,
  myId = null,
  ownName = 'You',
  ownColour = 'var(--chat-name-fallback)',
  colours,
  colourFor,
  showNames = true,
  renderCard,
  renderStatus,
  onLoadOlder,
  atTop = false,
  olderLoading = false,
  bottomInset = 0,
  registerScroller,
  onTouch,
  emptyState = null,
  loadingState = null,
  onLongPress,
  onSwipeReply,
  onOpenImage,
  onQuoteTap,
  onReactionTap,
  now,
}) {
  const list = Array.isArray(rows) ? rows : NO_ROWS;
  /*
     Which of those rows are messages, and why the scroll rules ask.

     the array grew by one and its last id became the nudge, so a reader
     scrolled up was offered "1 new message" for a row nobody sent, and
     tapping it took them to a prompt. A first location share did the same
     with the who-is-here row.
  */
  const syntheticSet = useMemo(() => (
    Array.isArray(syntheticIds) && syntheticIds.length > 0 ? new Set(syntheticIds) : null
  ), [syntheticIds]);
  const messages = useMemo(() => (
    syntheticSet ? list.filter((m) => !syntheticSet.has(m && m.id)) : list
  ), [list, syntheticSet]);
  const scrollerRef = useRef(null);
  /* The hook's `registerList` is a `useCallback` with no dependencies, so it does. */
  const attachScroller = useCallback((el) => {
    scrollerRef.current = el || null;
    if (typeof registerScroller === 'function') registerScroller(el || null);
  }, [registerScroller]);
  const nearBottomRef = useRef(true);
  const mountedRef = useRef(false);
  const prevRef = useRef({ firstId: null, lastId: null, height: 0, firstTop: NaN, count: 0, rows: 0 });
  const [newCount, setNewCount] = useState(0);
  const [offBottom, setOffBottom] = useState(false);

  /* Tapping the pill sets nearBottomRef true and then animates down. */
  const settlingRef = useRef(false);
  const settleTimerRef = useRef(null);
  const clearSettle = useCallback(() => {
    settlingRef.current = false;
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);
  const beginSettle = useCallback(() => {
    settlingRef.current = true;
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      settlingRef.current = false;
      settleTimerRef.current = null;
    }, 700);
  }, []);
  useEffect(() => clearSettle, [clearSettle]);

  const isMineRow = useCallback((m) => (
    !!m && (m.sender === ownName || (myId != null && m.senderId != null && String(m.senderId) === String(myId)))
  ), [myId, ownName]);

  /* The next pass then takes the mount branch and opens the new thread at its newest
     message. */
  useLayoutEffect(() => {
    mountedRef.current = false;
    prevRef.current = { firstId: null, lastId: null, height: 0, firstTop: NaN, count: 0, rows: 0 };
    nearBottomRef.current = true;
    setOffBottom(false);
    setNewCount(0);
  }, [threadKey]);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const prev = prevRef.current;
    const firstId = messages.length ? messages[0].id : null;
    const lastRow = messages.length ? messages[messages.length - 1] : null;
    const lastId = lastRow ? lastRow.id : null;
    /* Catching up, written once because two branches below do it. */
    const catchUp = () => {
      beginSettle();
      scrollToBottom(el, true);
      nearBottomRef.current = true;
      setOffBottom(false);
      setNewCount(0);
    };

    if (!mountedRef.current) {
      // Opening a thread lands at the newest message with no animation.
      mountedRef.current = true;
      scrollToBottom(el, false);
    } else if (messages.length > 0) {
      const prepended = prev.firstId != null
        && firstId !== prev.firstId
        && messages.some((m) => m.id === prev.firstId);

      if (prev.count === 0) {
        /* The first page landing on an empty list is the thread OPENING, not messages
           arriving. */
        scrollToBottom(el, false);
      } else if (prepended) {
        /* Correct by how far the row that WAS first moved, not by how much the box grew,
           because the two are not always the same number. */
        const moved = rowTop(el, prev.firstId) - prev.firstTop;
        const grew = moved > 0 ? moved : el.scrollHeight - prev.height;
        if (grew > 0) el.scrollTop = el.scrollTop + grew;
      } else if (lastId !== prev.lastId && messages.length > prev.count) {
        /* A MESSAGE landed at the end. The count has to have grown as well as
           the id changed: an optimistic row swapping its temporary id for the
           server's is not a new message, and treating it as one would raise
           a "1 new message" pill for a message the reader wrote. Both halves
           read the messages rather than the rows, so a card the screen
           invented cannot be mistaken for traffic. */
        if (isMineRow(lastRow) || nearBottomRef.current) {
          catchUp();
        } else {
          const at = messages.findIndex((m) => m.id === prev.lastId);
          const arrived = at >= 0 ? (messages.length - 1 - at) : 1;
          setNewCount((c) => c + arrived);
        }
      } else if (list.length > prev.rows && nearBottomRef.current) {
        catchUp();
      }
    }

    prevRef.current = {
      firstId,
      lastId,
      height: el.scrollHeight,
      // Read now, while this commit's rows are in the box: rule 3 on the next
      // commit needs to know where this row WAS, and by then it has moved.
      firstTop: rowTop(el, firstId),
      count: messages.length,
      rows: list.length,
    };
    // beginSettle is a useCallback with no deps, so it is stable and this
    // list still changes only when the rows or the ownership test do.
  }, [list, messages, isMineRow, beginSettle]);

  const onScroll = (e) => {
    const c = e.currentTarget;
    const fromBottom = c.scrollHeight - c.scrollTop - c.clientHeight;
    if (settlingRef.current) {
      // Our own animation. Hold the answer it is travelling towards, and let
      // go as soon as it has actually arrived.
      if (fromBottom <= RETURN_BOTTOM_PX) clearSettle();
      nearBottomRef.current = true;
      if (offBottom) setOffBottom(false);
      if (newCount !== 0) setNewCount(0);
      return;
    }
    // The ref holds the previous answer, which is the half of the band that
    // decides which threshold this event is measured against.
    const wasOff = !nearBottomRef.current;
    const off = wasOff ? fromBottom > RETURN_BOTTOM_PX : fromBottom > LEAVE_BOTTOM_PX;
    nearBottomRef.current = !off;
    setOffBottom(off);
    // Reaching the bottom IS reading them, so the pill has nothing left to say.
    if (!off && newCount !== 0) setNewCount(0);
  };

  const runs = useMemo(() => groupRows(list, { myId, ownName, now }), [list, myId, ownName, now]);

  const colourOf = (run) => {
    if (colourFor) return colourFor(run);
    if (run.isMine) return ownColour;
    if (colours) {
      const key = run.senderId;
      const found = typeof colours.get === 'function' ? colours.get(key) : colours[key];
      if (found) return found;
    }
    return 'var(--chat-name-fallback)';
  };

  return (
    <div
      ref={attachScroller}
      className="chat-scroller"
      onScroll={onScroll}
      /* All four, to one function. */
      onTouchStart={onTouch}
      onTouchMove={onTouch}
      onTouchEnd={onTouch}
      onTouchCancel={onTouch}
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        background: 'var(--chat-ground)',
        paddingTop: '8px',
        paddingBottom: typeof bottomInset === 'number' ? `${bottomInset}px` : bottomInset,
        overscrollBehaviorY: 'contain',
        WebkitOverflowScrolling: 'touch',
      }}
    >
      {loadingState}

      {onLoadOlder && !atTop && list.length > 0 && (
        <div style={{ textAlign: 'center', padding: '2px 0 10px' }}>
          <button
            type="button"
            className="hit44"
            disabled={olderLoading}
            onClick={() => onLoadOlder()}
            style={{
              padding: '6px 12px',
              borderRadius: 'var(--r-md)',
              border: '1px solid var(--chat-reaction-border)',
              background: 'var(--chat-reaction-bg)',
              color: 'var(--chat-meta)',
              fontSize: 'var(--chat-notice-size)',
              fontWeight: 700,
              letterSpacing: '0.7px',
              textTransform: 'uppercase',
              cursor: olderLoading ? 'default' : 'pointer',
              opacity: olderLoading ? 0.6 : 1,
            }}
          >
            {olderLoading ? 'Loading' : 'Load earlier messages'}
          </button>
        </div>
      )}

      {/* A thread still on the wire is not an empty thread. */}
      {list.length === 0 && !loadingState && emptyState}

      {runs.map((run) => (
        <React.Fragment key={`${run.messages[0].id}:${run.key}`}>
          {run.firstOfDay && <DayDivider label={run.dayLabel} />}
          <MessageGroup
            run={run}
            myId={myId}
            colour={colourOf(run)}
            showName={showNames}
            renderCard={renderCard}
            renderStatus={renderStatus}
            onLongPress={onLongPress}
            onSwipeReply={onSwipeReply}
            onOpenImage={onOpenImage}
            onQuoteTap={onQuoteTap}
            onReactionTap={onReactionTap}
          />
        </React.Fragment>
      ))}

      {(offBottom || newCount > 0) && (
        /*
           The way back to now, and it is offered on either of two grounds.

           Or you simply scrolled up, which is the plain "Jump to latest" the
           two old screens carried: a reader deep in last Tuesday had no
           control at all once this became a new-message counter, and the way
           home was a long manual drag.
        */
        <div
          className="chat-pill-in"
          style={{
            position: 'sticky',
            bottom: '8px',
            display: 'flex',
            justifyContent: 'center',
            pointerEvents: 'none',
            zIndex: 5,
          }}
        >
          <button
            type="button"
            className="hit44"
            onClick={() => {
              setNewCount(0);
              nearBottomRef.current = true;
              setOffBottom(false);
              beginSettle();
              scrollToBottom(scrollerRef.current, true);
            }}
            style={{
              pointerEvents: 'auto',
              padding: '7px 14px',
              borderRadius: 'var(--r-lg)',
              border: 'none',
              background: 'var(--chat-pill-bg)',
              color: 'var(--chat-pill-ink)',
              boxShadow: 'var(--chat-pill-shadow)',
              fontSize: 'var(--t-micro)',
              fontWeight: 700,
              letterSpacing: '0.4px',
              cursor: 'pointer',
            }}
          >
            {newCount === 0
              ? 'Jump to latest'
              : (newCount === 1 ? '1 new message' : `${newCount} new messages`)}
          </button>
        </div>
      )}
    </div>
  );
}

/* MEMOISED, because the composer above it re-renders this screen on every character
   typed. */
export default React.memo(MessageList);
