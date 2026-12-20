import React, { useEffect, useState } from 'react';

export const NEST_DOCK_EXTRA = 8;
export const NEST_DOCK_FADE_MS = 160;

/**
 * Whether anything drawn runs under the strip: the bottom of the last thing in the scroll
 * box with a height, against the box's own bottom.
 */
export function contentBelow(box) {
  if (!box || typeof box.getBoundingClientRect !== 'function') return false;
  let el = box.lastElementChild;
  while (el && !(el.getBoundingClientRect().height > 0)) el = el.previousElementSibling;
  if (!el) return false;
  return el.getBoundingClientRect().bottom > box.getBoundingClientRect().bottom + 1;
}

export default function NestDock({ height, sosSide, getScroller, inputRef, isDark, band, watchKey, lineRef, consented = true, onAskConsent }) {
  const [askShown, setAskShown] = useState(false);

  // Shown while no part of the Birdie section is on screen.
  useEffect(() => {
    const root = getScroller ? getScroller() : null;
    if (!root || !band || typeof IntersectionObserver === 'undefined') { setAskShown(false); return undefined; }
    // The LAST record decides: one callback can carry several records for the section
    // (its first look, then a move as the list lands), oldest first.
    const io = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setAskShown(!entry.isIntersecting);
    }, { root, threshold: 0 });
    io.observe(band);
    return () => io.disconnect();
  }, [band]); // eslint-disable-line react-hooks/exhaustive-deps

  // The hairline: drawn while there is content under the strip.
  useEffect(() => {
    const root = getScroller ? getScroller() : null;
    const line = lineRef && lineRef.current;
    if (!root || !line) return undefined;
    const update = () => { line.style.opacity = contentBelow(root) ? '1' : '0'; };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(update);
    const watch = () => {
      ro.disconnect();
      ro.observe(root);
      Array.from(root.children).forEach((child) => ro.observe(child));
    };
    watch();
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(watch) : null;
    if (mo) mo.observe(root, { childList: true });
    return () => { ro.disconnect(); if (mo) mo.disconnect(); };
  }, [watchKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = () => {
    const root = getScroller ? getScroller() : null;
    const section = band || (root && root.querySelector('[data-nest-band="birdie"]'));
    if (consented) {
      // Focus first, inside the tap.
      const box = inputRef && inputRef.current;
      if (box && typeof box.focus === 'function') box.focus({ preventScroll: true });
    } else if (onAskConsent) {
      // The consent question takes the field's place; nothing is focused, so
      // no keyboard starts to rise over a field that is about to go.
      onAskConsent();
    }
    if (section && typeof section.scrollIntoView === 'function') {
      let still = false;
      try { still = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { still = false; }
      section.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    }
  };

  const left = sosSide !== 'left';
  return (
    <div data-nest-dock="" style={{ position: 'relative', flexShrink: 0, height: `${height}px`, backgroundColor: 'var(--bg-primary)' }}>
      <div ref={lineRef} aria-hidden="true" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '1px', backgroundColor: 'var(--nest-edge)', opacity: 0, transition: 'opacity 120ms ease' }} />
      <button
        type="button"
        onClick={ask}
        data-side={left ? 'left' : 'right'}
        aria-hidden={askShown ? undefined : 'true'}
        tabIndex={askShown ? undefined : -1}
        style={{
          position: 'absolute',
          // Level with SOS's disc: its centre sits 12 + 26px above the tabs.
          bottom: '16px',
          [left ? 'left' : 'right']: 'var(--nest-gutter)',
          height: '44px',
          padding: '0 16px 0 8px',
          border: 'none',
          borderRadius: 'var(--r-pill)',
          backgroundColor: 'var(--bg-inset)',
          color: 'var(--text-primary)',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          fontSize: 'var(--t-body)',
          fontWeight: '600',
          cursor: 'pointer',
          opacity: askShown ? 1 : 0,
          pointerEvents: askShown ? 'auto' : 'none',
          transition: `opacity ${NEST_DOCK_FADE_MS}ms ease`,
        }}
      >
        <img src={isDark ? '/birdie-avatar.png' : '/birdie-avatar-light.png'} alt="" style={{ width: '28px', height: '28px', borderRadius: 'var(--r-pill)', objectFit: 'cover', background: isDark ? '#162046' : '#e8eaf0' }} />
        Ask Birdie
      </button>
    </div>
  );
}
