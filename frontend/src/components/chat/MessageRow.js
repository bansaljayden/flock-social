import React, { useCallback, useEffect, useRef, useState } from 'react';
import { startsInEdgeBand } from '../../hooks/useEdgeSwipeBack';
import './chat.css';
import { localeTime } from '../../lib/localeFormat';

/** Text, or a photo, or a card the parent supplies. */

/** One pill per emoji, counting people. */
export function groupReactions(reactions) {
  const byEmoji = new Map();
  for (const r of reactions || []) {
    const emoji = typeof r === 'string' ? r : (r && r.emoji);
    if (!emoji) continue;
    if (!byEmoji.has(emoji)) byEmoji.set(emoji, { emoji, count: 0, userIds: [] });
    const g = byEmoji.get(emoji);
    g.count += 1;
    if (typeof r === 'object' && r && r.user_id != null) g.userIds.push(r.user_id);
  }
  return [...byEmoji.values()];
}

/** The photo on this row, whichever field it arrived in. */
export function imageOf(message) {
  if (!message) return null;
  return message.thumb || message.image || message.thumb_url || message.image_url || null;
}

/**
 * `time` is what both mappers already write ("9:41 PM", in the reader's own
 * locale), so the reveal below prints the same string the old screens printed
 * under every bubble. `sentAt` is the fallback for a row that carries the raw
 * instant and no formatted copy. A row with neither has no time to reveal and
 * the reveal is not offered on it, which is the rule for every other figure in
 * this module: draw what the data can back, or draw nothing.
 */
export function timeOf(message) {
  if (!message) return null;
  if (typeof message.time === 'string' && message.time.trim().length > 0) return message.time.trim();
  if (!message.sentAt) return null;
  const d = new Date(message.sentAt);
  if (Number.isNaN(d.getTime())) return null;
  return localeTime(d, [], { hour: 'numeric', minute: '2-digit' });
}

/** Known aspect ratio, or null. Never guessed from the bytes after they land. */
export function aspectOf(message) {
  if (!message) return null;
  if (typeof message.image_aspect === 'number' && message.image_aspect > 0) return message.image_aspect;
  const w = Number(message.image_width);
  const h = Number(message.image_height);
  if (w > 0 && h > 0) return w / h;
  return null;
}

/** Can somebody reply to this row? */
export function canQuote(message) {
  // A row being unsent is on its way out, and a reply to it would be refused
  // the moment the unsend lands ("no longer there to reply to").
  if (!message || message.pending || message.failed || message.waiting || message.unsending) return false;
  const id = message.id;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 && id <= 2147483647;
}

export const LONG_PRESS_MS = 350;
export const SWIPE_THRESHOLD = 48;
const SWIPE_MAX = 64;
const SLOP = 8;
const MOUSE_LOCKOUT_MS = 700;

function MessageRow({
  message,
  isMine = false,
  colour = 'var(--chat-name-fallback)',
  myId = null,
  renderCard,
  onLongPress,
  onSwipeReply,
  onOpenImage,
  onQuoteTap,
  onReactionTap,
  status,
  gapBelow = 'var(--chat-row-gap)',
}) {
  const hostRef = useRef(null);
  const timerRef = useRef(null);
  const originRef = useRef(null);
  const cancelledRef = useRef(false);
  const lastTouchRef = useRef(0);
  const suppressClickRef = useRef(false);
  const dragRef = useRef(0);
  /* A long press from there still works. */
  const fromEdgeRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [timeShown, setTimeShown] = useState(false);
  const swipeReply = onSwipeReply && canQuote(message) ? onSwipeReply : null;

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  /* The click a finger gesture leaves behind. */
  const consumeClick = () => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  };

  const fireLongPress = useCallback((source) => {
    if (!onLongPress) return;
    if (source !== 'keyboard') suppressClickRef.current = true;
    const node = hostRef.current;
    const rect = node && typeof node.getBoundingClientRect === 'function'
      ? node.getBoundingClientRect()
      : null;
    onLongPress(message, { source, rect });
  }, [onLongPress, message]);

  const startPress = useCallback((x, y, source) => {
    cancelledRef.current = false;
    // A new press starts clean, so an unspent suppression cannot outlive the
    // gesture that armed it and eat a genuine tap later.
    suppressClickRef.current = false;
    originRef.current = { x, y };
    clearTimer();
    if (!onLongPress) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (cancelledRef.current) return;
      fireLongPress(source);
    }, LONG_PRESS_MS);
  }, [clearTimer, fireLongPress, onLongPress]);

  /* The style prop's `transform: 'none'` never changes, so React never writes over what
     this puts there. */
  const setDrag = (px) => {
    dragRef.current = px;
    const node = hostRef.current;
    if (!node) return;
    node.style.transition = px ? 'none' : '';
    node.style.transform = px ? `translateX(${px}px)` : 'none';
  };

  const onTouchStart = (e) => {
    lastTouchRef.current = Date.now();
    const t = e.touches && e.touches[0];
    if (!t || e.touches.length > 1) return;
    fromEdgeRef.current = startsInEdgeBand(t.clientX);
    startPress(t.clientX, t.clientY, 'touch');
  };

  const onTouchMove = (e) => {
    const t = e.touches && e.touches[0];
    const origin = originRef.current;
    if (!t || !origin) return;
    const dx = t.clientX - origin.x;
    const dy = t.clientY - origin.y;

    // Any real movement is a scroll or a swipe, never a press.
    if (Math.abs(dx) > SLOP || Math.abs(dy) > SLOP) {
      cancelledRef.current = true;
      clearTimer();
    }
    if (!swipeReply || fromEdgeRef.current) return;

    // Rightward and roughly horizontal only, so a vertical scroll always keeps
    // the gesture it started.
    if (dx > SLOP && Math.abs(dy) < 24) {
      if (!dragging) setDragging(true);
      setDrag(Math.min(dx - SLOP, SWIPE_MAX));
    } else if (dx <= SLOP && dragRef.current !== 0) {
      setDrag(0);
    }
  };

  const endTouch = () => {
    lastTouchRef.current = Date.now();
    clearTimer();
    originRef.current = null;
    const travelled = dragRef.current;
    setDragging(false);
    setDrag(0);
    // The row starts following the finger SLOP px in, so the finger has
    // travelled SLOP further than the transform says.
    if (swipeReply && travelled + SLOP >= SWIPE_THRESHOLD) {
      suppressClickRef.current = true;
      swipeReply(message);
    }
  };

  const onMouseDown = (e) => {
    if (Date.now() - lastTouchRef.current < MOUSE_LOCKOUT_MS) return;
    startPress(e.clientX, e.clientY, 'mouse');
  };
  const endMouse = () => {
    cancelledRef.current = true;
    clearTimer();
    originRef.current = null;
  };

  const onContextMenu = (e) => {
    if (!onLongPress) return;
    e.preventDefault();
    clearTimer();
    cancelledRef.current = true;
    fireLongPress('contextmenu');
  };

  const src = imageOf(message);
  const ratio = aspectOf(message);
  const card = renderCard ? renderCard(message) : null;
  const reactions = groupReactions(message && message.reactions);
  const reply = message && message.reply_to;
  // Faded while it is on the wire either way: still sending, or being unsent
  // (App.js markUnsending), so the tap that unsends answers on the frame.
  const pending = !!(message && (message.pending || message.unsending));
  const who = isMine ? 'you' : ((message && message.sender) || 'this chat');
  const time = timeOf(message);

  /* Offered only where there is a real time to show and the space under the
     row is still free. A failed send's Retry and Remove already live there. */
  const canRevealTime = !!time && !status;

  const onRowClick = (e) => {
    if (!canRevealTime) return;
    /* A control inside the row owns its own tap: the keyboard actions door, a card the
       parent rendered, the failed line's two buttons. */
    const target = e.target;
    if (target && typeof target.closest === 'function'
      && target.closest('button, a, [role="button"], input, textarea, select')) return;
    // The click a long press leaves behind is not a tap either.
    if (consumeClick()) return;
    setTimeShown((shown) => !shown);
  };

  /* Shared by the tappable and the plain form of each, so the two cannot drift
     apart. Whether the photo and the quote are controls at all is decided by
     the handlers: a button announced as "Open the photo from Ava" that opens
     nothing is a promise the row cannot keep, and this module already gates
     the actions door the same way. The WebView's own Save Image sheet is
     already handled and not here: chat.css turns `-webkit-touch-callout` off
     on `.chat-swipe`, the row root, and the property inherits, so the photo
     inside it needs no declaration of its own. */
  const mediaBox = {
    display: 'block',
    width: '100%',
    maxWidth: '260px',
    padding: 0,
    border: 'none',
    /* Known ratio: an exact box. Unknown: a 4:5 box the photo is drawn
       inside. Either way the box exists before the bytes do. */
    aspectRatio: ratio ? String(ratio) : '4 / 5',
    borderRadius: 'var(--r-sm)',
    overflow: 'hidden',
    background: 'var(--chat-media-ph)',
    marginBottom: message && message.text ? '4px' : 0,
    lineHeight: 0,
  };

  const mediaImg = {
    display: 'block',
    width: '100%',
    height: '100%',
    objectFit: ratio ? 'cover' : 'contain',
  };

  const quoteBox = {
    display: 'block',
    width: '100%',
    textAlign: 'left',
    border: 'none',
    background: 'var(--chat-quote-bg)',
    borderLeft: `1.5px solid ${colour}`,
    borderRadius: '0 4px 4px 0',
    padding: '3px 8px',
    marginBottom: '3px',
  };

  const quoteInner = reply ? (
    <>
      <span
        style={{
          display: 'block',
          fontSize: 'var(--t-meta)',
          lineHeight: '15px',
          fontWeight: 600,
          color: colour,
        }}
      >
        {reply.sender || 'Message'}
      </span>
      <span
        style={{
          display: 'block',
          fontSize: 'var(--t-meta)',
          lineHeight: '15px',
          color: 'var(--chat-quote-ink)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {reply.text || 'Photo'}
      </span>
    </>
  ) : null;

  return (
    <div
      ref={hostRef}
      data-message-id={message && message.id}
      /* A row that can be replied to keeps a sideways swipe for the reply; the back swipe
         takes it only from the screen's edge band (hooks/useEdgeSwipeBack.js, decision
         7). */
      data-edge-swipe={swipeReply ? 'band' : undefined}
      className={`chat-swipe${dragging ? ' is-dragging' : ''}`}
      style={{
        position: 'relative',
        /* The unconditional 8. See the note at the top: this is what makes a
           first reaction cost zero layout. */
        paddingBottom: 'var(--chat-reaction-overlap)',
        /* The last row in a run is handed 0 by MessageGroup: the gap to the next name is
           measured from the last BASELINE, and the reserved 8 above already spends most
           of it. */
        marginBottom: gapBelow,
        /* Fixed: the drag writes the live value straight onto the node
           (setDrag above). */
        transform: 'none',
        opacity: pending ? 0.6 : 1,
      }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={endTouch}
      onTouchCancel={endTouch}
      onMouseDown={onMouseDown}
      onMouseUp={endMouse}
      onMouseLeave={endMouse}
      onContextMenu={onContextMenu}
      onClick={onRowClick}
    >
      {reply && (
        /* Name in the quoted person's colour, one line of what they said, ellipsised. */
        onQuoteTap ? (
          <button
            type="button"
            className="hit44"
            onClick={(e) => {
              e.stopPropagation();
              if (consumeClick()) return;
              onQuoteTap(reply);
            }}
            aria-label={`Replying to ${reply.sender || 'a message'}`}
            style={{ ...quoteBox, cursor: 'pointer' }}
          >
            {quoteInner}
          </button>
        ) : (
          <div style={quoteBox}>{quoteInner}</div>
        )
      )}

      {src && (
        onOpenImage ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (consumeClick()) return;
              onOpenImage(message);
            }}
            aria-label={isMine ? 'Open the photo you sent' : `Open the photo from ${who}`}
            style={{ ...mediaBox, cursor: 'pointer' }}
          >
            {/* The button carries the name, so the image stays silent. */}
            <img src={src} alt="" loading="lazy" style={mediaImg} />
          </button>
        ) : (
          <div style={mediaBox}>
            {/* No viewer to open, so no button name exists to describe this.
                The alt text is the only thing a screen reader has. */}
            <img
              src={src}
              alt={isMine ? 'Photo you sent' : `Photo from ${who}`}
              loading="lazy"
              style={mediaImg}
            />
          </div>
        )
      )}

      {card}

      {message && message.text && (
        <div
          className="chat-row-body"
          style={{
            fontSize: 'var(--chat-body-size)',
            lineHeight: 'var(--chat-body-line)',
            fontWeight: 500,
            color: 'var(--chat-ink)',
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            paddingRight: '16px',
          }}
        >
          {message.text}
        </div>
      )}

      {reactions.length > 0 && (
        /* Out of flow, bottom aligned to the reserved 8, 16 tall, so exactly
           half of each pill sits over the message it belongs to. */
        <div
          style={{
            position: 'absolute',
            left: 0,
            bottom: 0,
            display: 'flex',
            gap: '3px',
            height: 'var(--chat-reaction-h)',
            alignItems: 'center',
          }}
        >
          {reactions.map((r) => {
            /* A tap toggles, so a viewer who cannot see that one of these is already
               theirs taps it again and silently removes it. */
            const canTellMine = myId != null && r.userIds.length > 0;
            const mine = canTellMine && r.userIds.some((id) => String(id) === String(myId));
            const counted = r.count === 1 ? '1 reaction' : `${r.count} reactions`;
            const owned = mine ? ', including you' : '';
            let action = '';
            if (onReactionTap && canTellMine) {
              action = mine ? '. Tap to remove your reaction' : '. Tap to react';
            }
            return (
              <button
                key={r.emoji}
                type="button"
                aria-pressed={canTellMine ? mine : undefined}
                aria-label={`${r.emoji} ${counted}${owned}${action}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (consumeClick()) return;
                  if (onReactionTap) onReactionTap(r.emoji, message);
                }}
                /* A real 44 tall target rather than index.css's `.hit44` overlay. */
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  height: '44px',
                  padding: 0,
                  border: 'none',
                  background: 'none',
                  cursor: 'pointer',
                  // The 44px target is for the finger, not the eye.
                  outline: 'none',
                }}
              >
                {/* The pill as drawn: still 16 tall, still half over the message, so
                    nothing about the layout moves. */}
                <span
                  className="chat-reaction-pill"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '2px',
                    height: 'var(--chat-reaction-h)',
                    padding: '0 5px',
                    borderRadius: 'var(--r-sm)',
                    border: `1px solid ${mine ? colour : 'var(--chat-reaction-border)'}`,
                    background: 'var(--chat-reaction-bg)',
                    color: 'var(--chat-reaction-ink)',
                    fontSize: '10px',
                    lineHeight: '10px',
                  }}
                >
                  <span aria-hidden="true">{r.emoji}</span>
                  {r.count > 1 && <span aria-hidden="true" style={{ fontWeight: 600 }}>{r.count}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {time && <span className="chat-sr-only">{`Sent at ${time}`}</span>}

      {timeShown && time && (
        /* Aligned to the same 16 the body text keeps clear of the right edge. */
        <span
          className="chat-row-time"
          style={{
            position: 'absolute',
            right: '16px',
            bottom: 0,
            height: 'var(--chat-reaction-h)',
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 4px',
            borderRadius: 'var(--r-xs)',
            background: 'var(--chat-ground)',
            color: 'var(--chat-meta)',
            fontSize: '10px',
            lineHeight: '10px',
            fontWeight: 600,
            letterSpacing: '0.3px',
          }}
        >
          {time}
        </span>
      )}

      {onLongPress && (
        <button
          type="button"
          className="chat-actions-key"
          onClick={() => fireLongPress('keyboard')}
        >
          {isMine ? 'Actions for your message' : `Actions for ${who}'s message`}
        </button>
      )}

      {status && (
        /* Inside the row's box, outside the row's press gestures. */
        <div
          onTouchStart={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
        >
          {status}
        </div>
      )}
    </div>
  );
}

/* The shallow compare holds only while the callbacks above stay stable, which is the
   caller's side of the bargain. */
export default React.memo(MessageRow);
