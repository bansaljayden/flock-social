import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import DayDivider from './DayDivider';
import MessageGroup from './MessageGroup';
import { groupRows } from './groupRows';
import './chat.css';

/** Bottom anchored, and it never moves under a reader looking at something else. Loading an
 *  older page corrects the scroll offset before the browser paints. */

/* Two numbers and not one, so the band has hysteresis. */
const LEAVE_BOTTOM_PX = 600;
const RETURN_BOTTOM_PX = 200;

/* scrollTop keeps its fraction and the two heights are rounded, so the end is a pixel wide. */
const AT_END_PX = 1;
/* The scroller's own top padding, kept above a message put at the top of the view. */
const TOP_PAD_PX = 8;

/* Shared, so the layout effect is not handed a new reference on every render. */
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
      // Some engines have the method and refuse the options object.
    }
  }
  el.scrollTop = el.scrollHeight;
}

function rowNode(el, id) {
  if (!el || id == null) return null;
  try {
    return el.querySelector(`[data-message-id="${String(id).replace(/["\\]/g, '\\$&')}"]`);
  } catch (err) {
    return null;
  }
}

function rowTop(el, id) {
  const node = rowNode(el, id);
  return node ? node.offsetTop : NaN;
}

/* The scrollTop that puts a message at the top of the view, under its sender's name when it
   opens the run. NaN for a row that draws no bubble. */
function topFor(el, id) {
  const node = rowNode(el, id);
  if (!node) return NaN;
  const run = node.closest('[data-run-sender]');
  const head = run && run.querySelector('[data-message-id]') === node ? run : node;
  const top = head.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
  return Math.max(0, top - TOP_PAD_PX);
}

/* For useKeyboardComposer. 'end': the list is on its own way to its end. 'row': it holds its
   newest message at the top of the view. */
function markHold(el, what) {
  if (!el) return;
  if (what) el.dataset.holds = what;
  else delete el.dataset.holds;
}

function MessageList({
  rows,
  syntheticIds,
  threadKey,
  myId = null,
  colourFor,
  renderCard,
  renderStatus,
  onLoadOlder,
  atTop = false,
  olderLoading = false,
  registerScroller,
  onTouch,
  emptyState = null,
  loadingState = null,
  onLongPress,
  onSwipeReply,
  onOpenImage,
  onReactionTap,
}) {
  const list = Array.isArray(rows) ? rows : NO_ROWS;
  /* The scroll rules count only messages: a nudge or a location row is nothing anybody sent. */
  const syntheticSet = useMemo(() => (
    Array.isArray(syntheticIds) && syntheticIds.length > 0 ? new Set(syntheticIds) : null
  ), [syntheticIds]);
  const messages = useMemo(() => (
    syntheticSet ? list.filter((m) => !syntheticSet.has(m && m.id)) : list
  ), [list, syntheticSet]);
  const scrollerRef = useRef(null);
  const attachScroller = useCallback((el) => {
    scrollerRef.current = el || null;
    if (typeof registerScroller === 'function') registerScroller(el || null);
  }, [registerScroller]);
  const nearBottomRef = useRef(true);
  const mountedRef = useRef(false);
  const prevRef = useRef({ firstId: null, lastId: null, height: 0, firstTop: NaN, count: 0, rows: 0 });
  const [newCount, setNewCount] = useState(0);
  const [offBottom, setOffBottom] = useState(false);

  const settlingRef = useRef(false);
  const settleTimerRef = useRef(null);
  const clearSettle = useCallback(() => {
    settlingRef.current = false;
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);
  const beginSettle = useCallback((holds = 'end') => {
    settlingRef.current = true;
    markHold(scrollerRef.current, holds);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      settlingRef.current = false;
      settleTimerRef.current = null;
      // A glide that something stopped short of the end.
      const el = scrollerRef.current;
      if (el && el.dataset.holds === 'end') markHold(el, null);
    }, 700);
  }, []);
  useEffect(() => clearSettle, [clearSettle]);

  /* Where the list last stood. Pinned: at its end or on its own way there, until a scroll takes
     it up. */
  const restRef = useRef({ pinned: false, top: 0, end: 0 });
  const goToEnd = useCallback((smooth) => {
    const el = scrollerRef.current;
    if (!el) return;
    scrollToBottom(el, smooth);
    restRef.current = { pinned: true, top: el.scrollTop, end: el.scrollHeight - el.clientHeight };
  }, []);
  /* A strip above the list, a taller composer or a late card moves the end with no message
     arriving. Whoever was at the newest message stays at it. */
  const keepEnd = useCallback(() => {
    const el = scrollerRef.current;
    const rest = restRef.current;
    if (!el) return;
    const end = el.scrollHeight - el.clientHeight;
    if (end === rest.end) return;
    const short = rest.end - el.scrollTop;
    rest.end = end;
    // Pinned and still between where it was last seen and its old end, the list is where it put
    // itself: it goes on to the new end, gliding if it was. Anywhere else, it was moved.
    const untouched = rest.pinned && short >= -AT_END_PX && el.scrollTop >= rest.top;
    if (end - el.scrollTop <= AT_END_PX) rest.pinned = true;
    else if (untouched) scrollToBottom(el, short > AT_END_PX);
    else rest.pinned = false;
    rest.top = el.scrollTop;
  }, []);

  const isMineRow = useCallback((m) => (
    !!m && (m.sender === 'You' || (myId != null && m.senderId != null && String(m.senderId) === String(myId)))
  ), [myId]);

  useLayoutEffect(() => {
    mountedRef.current = false;
    prevRef.current = { firstId: null, lastId: null, height: 0, firstTop: NaN, count: 0, rows: 0 };
    nearBottomRef.current = true;
    markHold(scrollerRef.current, null);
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
    /* `under` is a new message with rows the screen builds itself below it. When they are too
       tall to show with it, the message goes to the top of the view and not off it. */
    const catchUp = (under) => {
      const top = under ? topFor(el, under.id) : NaN;
      const end = el.scrollHeight - el.clientHeight;
      // The end may take the padding above the message, and no more than that.
      if (end - top > TOP_PAD_PX + AT_END_PX) {
        beginSettle('row');
        el.scrollTop = top;
        restRef.current = { pinned: false, top: el.scrollTop, end };
      } else {
        beginSettle();
        goToEnd(true);
      }
      nearBottomRef.current = true;
      setOffBottom(false);
      setNewCount(0);
    };

    if (!mountedRef.current) {
      // Opening a thread lands at the newest message with no animation.
      mountedRef.current = true;
      goToEnd(false);
    } else if (messages.length > 0) {
      const prepended = prev.firstId != null
        && firstId !== prev.firstId
        && messages.some((m) => m.id === prev.firstId);

      if (prev.count === 0) {
        /* The first page landing on an empty list is the thread OPENING. */
        goToEnd(false);
      } else if (prepended) {
        /* By how far the row that WAS first moved, not by how much the box grew. */
        const moved = rowTop(el, prev.firstId) - prev.firstTop;
        const grew = moved > 0 ? moved : el.scrollHeight - prev.height;
        if (grew > 0) el.scrollTop = el.scrollTop + grew;
      } else if (lastId !== prev.lastId && messages.length > prev.count) {
        /* The count has to have grown as well as the id changed: an optimistic row swapping its
           temporary id for the server's is not a new message. */
        if (isMineRow(lastRow) || nearBottomRef.current) {
          catchUp(list[list.length - 1] === lastRow ? null : lastRow);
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
      // The next commit needs to know where this row WAS.
      firstTop: rowTop(el, firstId),
      count: messages.length,
      rows: list.length,
    };
    // beginSettle and goToEnd are useCallbacks with no deps, so they are stable.
  }, [threadKey, list, messages, isMineRow, beginSettle, goToEnd]);

  // After every commit, and after the rules above: a control can come or go with no row changing.
  useLayoutEffect(keepEnd);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const watch = new ResizeObserver(keepEnd);
    watch.observe(el);
    return () => watch.disconnect();
  }, [keepEnd]);

  const onScroll = (e) => {
    const c = e.currentTarget;
    const fromBottom = c.scrollHeight - c.scrollTop - c.clientHeight;
    const rest = restRef.current;
    const moved = c.scrollTop - rest.top;
    const atEnd = fromBottom <= AT_END_PX;
    // The list's own way down is not the reader leaving. Only a scroll that goes up is.
    if (atEnd) {
      // A row can grow with no render of the list. Seen at its end, the list knows its end again.
      rest.pinned = true;
      rest.end = c.scrollHeight - c.clientHeight;
    } else if (moved < 0) rest.pinned = false;
    rest.top = c.scrollTop;
    // The mark goes when the list is at its end, and when the reader takes it somewhere else.
    if (atEnd || moved < -1 || (moved > 1 && c.dataset.holds === 'row')) markHold(c, null);
    if (settlingRef.current) {
      // Our own animation: let go once it has arrived. Its timer still runs, for the mark.
      if (fromBottom <= RETURN_BOTTOM_PX) settlingRef.current = false;
      nearBottomRef.current = true;
      if (offBottom) setOffBottom(false);
      if (newCount !== 0) setNewCount(0);
      return;
    }
    // The previous answer decides which threshold this event is measured against.
    const wasOff = !nearBottomRef.current;
    const off = wasOff ? fromBottom > RETURN_BOTTOM_PX : fromBottom > LEAVE_BOTTOM_PX;
    nearBottomRef.current = !off;
    setOffBottom(off);
    // Reaching the bottom IS reading them.
    if (!off && newCount !== 0) setNewCount(0);
  };

  const runs = useMemo(() => groupRows(list, { myId }), [list, myId]);

  return (
    <div
      ref={attachScroller}
      className="chat-scroller"
      onScroll={onScroll}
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
        paddingTop: `${TOP_PAD_PX}px`,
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
        <React.Fragment key={`${run.rowKeys[0]}:${run.key}`}>
          {run.firstOfDay && <DayDivider label={run.dayLabel} />}
          <MessageGroup
            run={run}
            myId={myId}
            colour={colourFor(run)}
            renderCard={renderCard}
            renderStatus={renderStatus}
            onLongPress={onLongPress}
            onSwipeReply={onSwipeReply}
            onOpenImage={onOpenImage}
            onReactionTap={onReactionTap}
          />
        </React.Fragment>
      ))}

      {(offBottom || newCount > 0) && (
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
              goToEnd(true);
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

/* The composer above it re-renders this screen on every character typed. */
export default React.memo(MessageList);
