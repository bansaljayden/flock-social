import React, { useCallback, useEffect, useRef, useState } from 'react';
import Icons from '../../ui/Icons';
import { GoogleMapsMark } from '../../ui/GoogleCredit';
import './sheets.css';

const LONG_PRESS_MS = 500;
/* A press that travels more than this is a scroll. */
const LONG_PRESS_SLOP_PX = 10;

export default function PinStrip({
  model = null,
  onOpen,          // tap the strip: opens the venue, or jumps to the poll card
  onChangePlace,   // long-press menu, venue model only
  onUnpin,         // long-press menu, venue model only
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  /* By url, so pinning a DIFFERENT place after a broken one tries the new picture. */
  const [brokenUrl, setBrokenUrl] = useState(null);
  const holdTimer = useRef(null);
  const holdStart = useRef(null);
  // A long press fires pointerup and then click.
  const suppressClick = useRef(false);
  const menuRef = useRef(null);
  // The outside-click handler ignores it, and focus goes back to it when the menu closes.
  const moreRef = useRef(null);

  const clearHold = useCallback(() => {
    if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null; }
    holdStart.current = null;
  }, []);

  useEffect(() => clearHold, [clearHold]);

  // Escape or a tap elsewhere closes, and focus moves into the menu when it opens.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      setMenuOpen(false);
    };
    const onDown = (e) => {
      if (menuRef.current && menuRef.current.contains(e.target)) return;
      // The toggle owns its own open and close.
      if (moreRef.current && moreRef.current.contains(e.target)) return;
      setMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onDown, true);
    const menuNode = menuRef.current;
    const returnTo = document.activeElement;
    const t = setTimeout(() => {
      const first = menuRef.current && menuRef.current.querySelector('button');
      try { first?.focus({ preventScroll: true }); } catch { /* detached */ }
    }, 0);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onDown, true);
      clearTimeout(t);
      // Nothing on the release-outside path clears this.
      suppressClick.current = false;
      // Only if the close actually orphaned focus.
      const focused = document.activeElement;
      const orphaned = !focused
        || focused === document.body
        || (menuNode && menuNode.contains(focused));
      if (orphaned && returnTo && document.contains(returnTo) && typeof returnTo.focus === 'function') {
        try { returnTo.focus({ preventScroll: true }); } catch { /* detached */ }
      }
    };
  }, [menuOpen]);

  if (!model || (model.kind !== 'venue' && model.kind !== 'vote')) return null;

  const isVenue = model.kind === 'venue';
  const hasMenu = isVenue && (typeof onChangePlace === 'function' || typeof onUnpin === 'function');

  const caption = isVenue
    ? (model.caption || 'Pinned')
    // Both numbers come from the caller, and the figure is drawn only once both have arrived, or
    // the live region would announce "undefined of 8".
    : (typeof model.votedCount === 'number' && typeof model.memberCount === 'number'
      ? `Vote open, ${model.votedCount} of ${model.memberCount}`
      : 'Vote open');

  const name = isVenue ? model.name : 'Pick where you are going';
  // Never "Options for undefined".
  const menuLabel = name ? `Options for ${name}` : 'Options for this place';

  const startHold = (e) => {
    if (!hasMenu) return;
    // A right click opens the menu through onContextMenu.
    if (e.button != null && e.button !== 0) return;
    holdStart.current = { x: e.clientX, y: e.clientY };
    holdTimer.current = setTimeout(() => {
      suppressClick.current = true;
      setMenuOpen(true);
      clearHold();
    }, LONG_PRESS_MS);
  };

  const moveHold = (e) => {
    if (!holdStart.current) return;
    const dx = Math.abs(e.clientX - holdStart.current.x);
    const dy = Math.abs(e.clientY - holdStart.current.y);
    if (dx > LONG_PRESS_SLOP_PX || dy > LONG_PRESS_SLOP_PX) clearHold();
  };

  /* Not in clearHold: the hold timer calls it one line after setting the flag. */
  const endWithoutClick = () => {
    clearHold();
    suppressClick.current = false;
  };

  return (
    <div className="cs-strip-wrap">
      <button
        type="button"
        className="cs-strip"
        data-chat-strip={model.kind}
        onPointerDown={startHold}
        onPointerMove={moveHold}
        onPointerUp={clearHold}
        onPointerCancel={endWithoutClick}
        onPointerLeave={clearHold}
        onContextMenu={hasMenu ? (e) => { e.preventDefault(); setMenuOpen(true); } : undefined}
        onClick={() => {
          if (suppressClick.current) { suppressClick.current = false; return; }
          onOpen?.(model);
        }}
      >
        <span className="cs-strip-thumb" aria-hidden="true">
          {/* A thumbnail that 404s falls back to the glyph. */}
          {isVenue && model.thumbUrl && brokenUrl !== model.thumbUrl
            ? (
              <img
                src={model.thumbUrl}
                alt=""
                className="cs-strip-thumb-img"
                onError={() => setBrokenUrl(model.thumbUrl)}
              />
            )
            : (isVenue ? Icons.mapPin('currentColor', 14) : Icons.vote('currentColor', 14))}
        </span>
        <span className="cs-strip-name">{name}</span>
        <span className="cs-strip-caption" aria-live={isVenue ? undefined : 'polite'}>
          {caption}
          {/* A real space, or the accessible name reads "PinnedGoogle Maps". */}
          {isVenue && model.placeId ? <>{' '}<GoogleMapsMark style={{ marginLeft: '3px' }} /></> : null}
        </span>
        <span className="cs-strip-chev" aria-hidden="true">{Icons.chevronRight('currentColor', 14)}</span>
      </button>

      {hasMenu ? (
        <button
          type="button"
          ref={moreRef}
          className="hit44 cs-strip-more"
          aria-label={menuLabel}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {Icons.moreVertical('currentColor', 15)}
        </button>
      ) : null}

      {hasMenu && menuOpen ? (
        <div className="cs-strip-menu" ref={menuRef} role="menu" aria-label={menuLabel}>
          {onChangePlace ? (
            <button type="button" role="menuitem" className="cs-menu-item" onClick={() => { setMenuOpen(false); onChangePlace(model); }}>
              <span className="cs-row-icon" aria-hidden="true">{Icons.mapPin('currentColor', 15)}</span>
              Change place
            </button>
          ) : null}
          {onUnpin ? (
            <button type="button" role="menuitem" className="cs-menu-item" onClick={() => { setMenuOpen(false); onUnpin(model); }}>
              <span className="cs-row-icon" aria-hidden="true">{Icons.pin('currentColor', 15)}</span>
              Unpin
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
