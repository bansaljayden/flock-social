/** useEdgeSwipeBack - drag a drill-in screen off to the right to go back. */

import { useCallback, useLayoutEffect, useRef } from 'react';
import { isNativeShell } from '../lib/nativeShell';

/* iOS uses about the same for its own edge pan; wider starts stealing taps on the
   controls that sit against the edge, narrower misses thumbs. */
export const EDGE_PX = 20;
/* Travel before the drag decides whether it is sideways or a scroll. */
export const DECIDE_PX = 10;
/* Past this share of the width, a release goes back. */
export const COMMIT_FRACTION = 1 / 3;
/* A rightward flick at this speed goes back from any distance. */
export const FLICK_PX_PER_MS = 0.5;
/* The slide out, or the spring back, after the finger lifts. */
export const SETTLE_MS = 220;
const SETTLE_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

export const edgeSwipeAvailable = () => isNativeShell();

/** Does a touch at this x start the back gesture, and so belong to nothing
 *  else? For the message row and the pin bar, which have swipes of their own. */
export const startsInEdgeBand = (clientX) => (
  edgeSwipeAvailable() && typeof clientX === 'number' && clientX <= EDGE_PX
);

const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/* Out past the band, a touch on a field or on something that swipes sideways
   by itself (data-edge-swipe="band") is not the back swipe. Decision 7. */
const startsOnFieldOrOwnSwipe = (target, root) => {
  for (let el = target; el && el !== root; el = el.parentElement) {
    if (!el.getAttribute) continue;
    if (el.getAttribute('data-edge-swipe') === 'band') return true;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || el.isContentEditable) return true;
  }
  return false;
};

/* Walks from the touched element up to the screen root, not past it. */
const startsOnSheetOrOwnDrag = (target, root) => {
  for (let el = target; el && el !== root; el = el.parentElement) {
    if (!el.getAttribute) continue;
    if (el.getAttribute('data-edge-swipe') === 'off') return true;
    if (el.getAttribute('aria-modal') === 'true') return true;
    const role = el.getAttribute('role');
    if (role === 'dialog' || role === 'alertdialog') return true;
  }
  return false;
};

/** Bind the gesture to one element. */
export function bindEdgeSwipe(node, { onBack, isEnabled = () => true, anywhere = () => false, clock = now } = {}) {
  if (!node || typeof node.addEventListener !== 'function') return () => {};

  let start = null;
  let dragging = false;
  let offset = 0;
  let velocity = 0;
  let last = null;
  let timer = null;

  const clearStyles = () => {
    node.style.transition = '';
    node.style.transform = '';
    node.style.willChange = '';
    node.style.boxShadow = '';
  };
  const place = (px, ms) => {
    node.style.transition = ms > 0 ? `transform ${ms}ms ${SETTLE_EASE}` : 'none';
    node.style.transform = `translate3d(${px}px, 0, 0)`;
  };
  const width = () => {
    const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
    return (rect && rect.width) || node.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0) || 375;
  };

  const onStart = (e) => {
    start = null;
    dragging = false;
    if (timer) return;
    const touches = e.touches;
    if (!touches || touches.length !== 1) return;
    const t = touches[0];
    const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : { left: 0 };
    const inBand = t.clientX - (rect.left || 0) <= EDGE_PX;
    if (inBand ? !isEnabled() : !anywhere()) return;
    // Decision 7: out past the band, a field or a swipe of its own keeps it.
    if (!inBand && startsOnFieldOrOwnSwipe(e.target, node)) return;
    // Decision 3, and 5 for a control that is itself a sideways drag, such as the plan's
    // slide to complete: either one keeps every touch that starts on it.
    if (startsOnSheetOrOwnDrag(e.target, node)) return;
    start = { x: t.clientX, y: t.clientY, flat: inBand ? 1 : 2 };
    last = { x: t.clientX, t: clock() };
    offset = 0;
    velocity = 0;
  };

  const onMove = (e) => {
    if (!start) return;
    const t = e.touches && e.touches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (!dragging) {
      if (Math.abs(dy) > DECIDE_PX && Math.abs(dy) >= Math.abs(dx)) { start = null; return; }
      if (dx < DECIDE_PX || dx < start.flat * Math.abs(dy)) return;
      dragging = true;
      node.style.willChange = 'transform';
      node.style.boxShadow = '-8px 0 24px rgba(0,0,0,0.18)';
    }
    const at = clock();
    const dt = at - last.t;
    if (dt > 0) velocity = (t.clientX - last.x) / dt;
    last = { x: t.clientX, t: at };
    offset = Math.max(0, dx - DECIDE_PX);
    place(offset, 0);
  };

  const settle = (goBack) => {
    const w = width();
    place(goBack ? w : 0, SETTLE_MS);
    timer = setTimeout(() => {
      timer = null;
      if (!goBack) { clearStyles(); return; }
      try { if (onBack) onBack(); } finally {
        // Decision 4: leave the screen where it went unless it is still here.
        const raf = typeof window !== 'undefined' && window.requestAnimationFrame
          ? window.requestAnimationFrame.bind(window)
          : (fn) => setTimeout(fn, 16);
        raf(() => raf(() => { if (node.isConnected) clearStyles(); }));
      }
    }, SETTLE_MS);
  };

  const onEnd = () => {
    if (!start) return;
    const was = dragging;
    start = null;
    dragging = false;
    if (!was) return;
    // A finger that stopped before it lifted has no flick left in it, however
    // fast it was moving earlier.
    const stillFor = clock() - last.t;
    const flicked = stillFor < 100 && velocity > FLICK_PX_PER_MS;
    const goBack = offset > width() * COMMIT_FRACTION || flicked;
    settle(goBack);
  };

  const onCancel = () => {
    if (!start) return;
    const was = dragging;
    start = null;
    dragging = false;
    if (was) settle(false);
  };

  const passive = { passive: true };
  node.addEventListener('touchstart', onStart, passive);
  node.addEventListener('touchmove', onMove, passive);
  node.addEventListener('touchend', onEnd, passive);
  node.addEventListener('touchcancel', onCancel, passive);
  return () => {
    node.removeEventListener('touchstart', onStart, passive);
    node.removeEventListener('touchmove', onMove, passive);
    node.removeEventListener('touchend', onEnd, passive);
    node.removeEventListener('touchcancel', onCancel, passive);
    if (timer) { clearTimeout(timer); timer = null; }
  };
}

/** Returns a callback ref for the screen's root element. */
export default function useEdgeSwipeBack(onBack, { enabled = edgeSwipeAvailable(), anywhere = false } = {}) {
  // Synced after render, never during it, so a render that React throws away
  // cannot leave a handler from a screen that never committed.
  const onBackRef = useRef(onBack);
  const enabledRef = useRef(enabled);
  const anywhereRef = useRef(anywhere);
  useLayoutEffect(() => {
    onBackRef.current = onBack;
    enabledRef.current = enabled;
    anywhereRef.current = anywhere;
  });
  const unbindRef = useRef(null);
  return useCallback((node) => {
    if (unbindRef.current) { unbindRef.current(); unbindRef.current = null; }
    if (!node) return;
    unbindRef.current = bindEdgeSwipe(node, {
      onBack: () => { if (onBackRef.current) onBackRef.current(); },
      isEnabled: () => !!enabledRef.current,
      anywhere: () => !!anywhereRef.current,
    });
  }, []);
}
