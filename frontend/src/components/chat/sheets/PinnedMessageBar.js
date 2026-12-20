// The plan's pinned messages, shared by everyone in it.
import React, { useRef } from 'react';
import Icons from '../../ui/Icons';
import { startsInEdgeBand } from '../../../hooks/useEdgeSwipeBack';
import './sheets.css';

/* Below this a drag is a tap. 40px is the same threshold the swipe-to-reply
   gesture uses in the message rows, so one hand learns one distance. */
const SWIPE_PX = 40;

export default function PinnedMessageBar({
  pins = [],            // [{ id, preview }], at most three
  activeIndex = 0,
  onActiveIndexChange,  // (nextIndex) => void
  onJump,               // (pin) => void, scrolls the stream to the message
  onUnpin,              // (pin) => void
}) {
  const startX = useRef(null);
  /* The message rows solve the same thing the same way. */
  const suppressClick = useRef(false);

  if (!pins || pins.length === 0) return null;

  // A pin removed by somebody else can leave the shell one render behind, and pointing at
  // pins[3] would blank the bar for that render.
  const count = Math.min(pins.length, 3);
  const index = Math.min(Math.max(activeIndex | 0, 0), count - 1);
  const pin = pins[index];

  const move = (delta) => {
    if (count < 2) return;
    const next = (index + delta + count) % count;
    onActiveIndexChange?.(next);
  };

  return (
    <div
      className="cs-pinbar"
      data-chat-pinbar="true"
      // Its own sideways swipe steps between pins, so the chat's swipe back
      // takes it only from the edge band (hooks/useEdgeSwipeBack.js).
      data-edge-swipe="band"
      onPointerDown={(e) => { startX.current = startsInEdgeBand(e.clientX) ? null : e.clientX; }}
      onPointerUp={(e) => {
        const from = startX.current;
        startX.current = null;
        if (from == null) return;
        const dx = e.clientX - from;
        if (Math.abs(dx) < SWIPE_PX) return;
        suppressClick.current = true;
        move(dx < 0 ? 1 : -1);
      }}
      onPointerCancel={() => { startX.current = null; suppressClick.current = false; }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); move(1); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
      }}
    >
      <button
        type="button"
        className="cs-pinbar-main"
        onClick={() => {
          if (suppressClick.current) { suppressClick.current = false; return; }
          onJump?.(pin);
        }}
        aria-label={count > 1
          ? `Go to pinned message ${index + 1} of ${count}: ${pin.preview}`
          : `Go to pinned message: ${pin.preview}`}
      >
        <span className="cs-pinbar-icon" aria-hidden="true">{Icons.pinFilled('currentColor', 12)}</span>
        <span className="cs-pinbar-text" aria-live="polite">
          <span className="cs-pinbar-key">Pinned: </span>
          <span className="cs-pinbar-body">{pin.preview}</span>
        </span>
      </button>

      {/* aria-hidden, because the count is already in the main button's label and the
          Next button below is the reachable control. */}
      {count > 1 ? (
        <span className="cs-pinbar-dots" aria-hidden="true">
          {pins.slice(0, count).map((p, i) => (
            <span
              key={p.id}
              className={i === index ? 'cs-pinbar-dot cs-pinbar-dot-on' : 'cs-pinbar-dot'}
            />
          ))}
        </span>
      ) : null}

      {count > 1 ? (
        <button
          type="button"
          className="hit44 cs-pinbar-next"
          aria-label="Next pinned message"
          onClick={() => move(1)}
        >
          {Icons.chevronRight('currentColor', 14)}
        </button>
      ) : null}

      {onUnpin ? (
        <button
          type="button"
          className="hit44 cs-pinbar-unpin"
          aria-label={`Unpin ${pin.preview}`}
          onClick={() => onUnpin(pin)}
        >
          {Icons.x('currentColor', 14)}
        </button>
      ) : null}
    </div>
  );
}
