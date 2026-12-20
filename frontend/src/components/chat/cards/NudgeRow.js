// A one-line prompt from Birdie in the chat, with one action.
import React, { useRef, useState } from 'react';
import { BirdieStill, WARM_BIRD } from '../../ui/BirdieBird';
import Icons from '../../ui/Icons';
import { startsInEdgeBand } from '../../../hooks/useEdgeSwipeBack';
import './cards.css';

// Measured against the plan's 32pt dismiss chip: far enough that a vertical
// scroll never trips it, short enough to reach with a thumb on a 390px screen.
const DISMISS_AT = 64;

export default function NudgeRow({
  text,
  actionLabel,
  onAction,
  onDismiss,
}) {
  const startX = useRef(null);
  const [dx, setDx] = useState(0);
  const [settling, setSettling] = useState(false);
  const [leaving, setLeaving] = useState(false);

  // No text, no nudge. A bird and a chip with nothing between them is a
  // control that has not said what it is for.
  if (typeof text !== 'string' || text.trim().length === 0) return null;

  const dismiss = () => {
    // Once is once. The X keeps focus after the first press, so a second Enter
    // on it told the parent to dismiss a row that was already leaving.
    if (leaving) return;
    if (typeof onDismiss !== 'function') return;
    setLeaving(true);
    onDismiss();
  };

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // A press that starts on a control belongs to that control, not to the row.
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('button')) return;
    if (startsInEdgeBand(e.clientX)) return;
    startX.current = e.clientX;
    setSettling(false);
    // jsdom has no pointer capture and neither does every WebView; the drag
    // works without it, it is just less forgiving at the edges.
    if (typeof e.currentTarget.setPointerCapture === 'function' && e.pointerId != null) {
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* capture is a nicety */ }
    }
  };

  const onPointerMove = (e) => {
    if (startX.current === null) return;
    setDx(e.clientX - startX.current);
  };

  const endDrag = () => {
    if (startX.current === null) return;
    startX.current = null;
    // Past the threshold AND somebody is listening: the row leaves.
    if (Math.abs(dx) >= DISMISS_AT && typeof onDismiss === 'function') {
      dismiss();
      return;
    }
    setSettling(true);
    setDx(0);
  };

  // The leaving row is a fade, and a fade leaves a box behind.
  return (
    <div
      className={`${settling ? 'chat-nudge-settling ' : ''}${leaving ? 'chat-nudge-leaving ' : ''}`.trim()}
      data-nudge-row="true"
      // Its own sideways drag dismisses it, so the chat's swipe back from
      // anywhere takes it only from the edge band (useEdgeSwipeBack, decision 7).
      data-edge-swipe="band"
      aria-hidden={leaving || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '6px 16px',
        // pan-y so a vertical flick still scrolls the stream. Without it the
        // browser claims the gesture and the row never moves.
        touchAction: 'pan-y',
        transform: dx ? `translateX(${dx}px)` : undefined,
        boxSizing: 'border-box',
      }}
    >
      <BirdieStill bird={WARM_BIRD} size={22} eager={false} style={{ flexShrink: 0 }} />

      <span
        className="chat-truncate"
        style={{
          flex: 1,
          fontSize: 'var(--chat-notice-size)',
          lineHeight: 'var(--chat-notice-line)',
          fontWeight: 500,
          color: 'var(--chat-notice)',
        }}
      >
        {text}
      </span>

      {/* One chip, and only when there is somewhere for it to go. */}
      {actionLabel && typeof onAction === 'function' && (
        <button
          type="button"
          className="hit44"
          tabIndex={leaving ? -1 : undefined}
          onClick={onAction}
          style={{
            flexShrink: 0,
            padding: '5px 12px',
            borderRadius: 'var(--r-md)',
            border: '1px solid var(--chat-accent)',
            background: 'transparent',
            color: 'var(--chat-accent)',
            fontSize: 'var(--t-meta)',
            fontWeight: 600,
            lineHeight: '18px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          {actionLabel}
        </button>
      )}

      {/* The other half of the pair the header describes. */}
      {typeof onDismiss === 'function' && (
        <button
          type="button"
          className="hit44"
          aria-label="Dismiss"
          tabIndex={leaving ? -1 : undefined}
          onClick={dismiss}
          style={{
            flexShrink: 0,
            width: '22px',
            height: '22px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 0,
            border: 'none',
            background: 'transparent',
            cursor: 'pointer',
          }}
        >
          {Icons.x('var(--text-tertiary)', 14)}
        </button>
      )}
    </div>
  );
}
