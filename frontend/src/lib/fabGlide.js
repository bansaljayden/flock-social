/**
 * When it lands the inline transition comes off, and the stylesheet's corner transition
 * is back for every move the button does not make itself.
 */

// The same as .fab-corner's transition in index.css.
export const FAB_GLIDE_MS = 400;
export const FAB_GLIDE_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

// Long enough past the glide that a missed transitionend (a tab in the
// background, a transform that never changed) still lands it.
const LANDING_SLACK_MS = 100;

// The landing each button is waiting on: its fallback timer and its listener.
const landings = new WeakMap();

const prefersReducedMotion = () => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (_) {
    return false;
  }
};

/**
 * A drag that starts mid-glide calls this first, so the landing can never switch the
 * transition back on under the finger.
 */
export function stopFabGlide(el) {
  const landing = el ? landings.get(el) : null;
  if (!landing) return;
  landings.delete(el);
  clearTimeout(landing.timer);
  el.removeEventListener('transitionend', landing.onEnd);
  el.removeEventListener('transitioncancel', landing.onEnd);
}

/**
 * Glides `el` from `from` (its box as drawn when the finger let go, the drag's transform
 * included) to where it rests now.
 */
export function glideFabHome(el, from) {
  if (!el || !el.style) return;
  stopFabGlide(el);
  const connected = el.isConnected !== false;
  // Reading layout also commits the corner while the transition is still off, so the
  // stylesheet never plays the same move on top of the glide.
  const to = connected ? el.getBoundingClientRect() : null;
  const box = (r) => r && Number.isFinite(r.left) && Number.isFinite(r.top) && Number.isFinite(r.width) && Number.isFinite(r.height);
  if (!box(from) || !box(to) || prefersReducedMotion()) {
    el.style.transition = '';
    return;
  }
  const dx = (from.left + from.width / 2) - (to.left + to.width / 2);
  const dy = (from.top + from.height / 2) - (to.top + to.height / 2);
  const scale = to.width > 0 && from.width > 0 ? from.width / to.width : 1;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(scale - 1) < 0.005) {
    el.style.transition = '';
    return;
  }
  el.style.transition = 'none';
  el.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  // The start frame has to be committed before the transition goes on, or the
  // two writes are read as one and nothing moves.
  void el.offsetWidth;
  el.style.transition = `transform ${FAB_GLIDE_MS}ms ${FAB_GLIDE_EASE}`;
  el.style.transform = '';
  const land = () => {
    stopFabGlide(el);
    el.style.transition = '';
  };
  // Its own transform only: the disc inside has a press transition of its own,
  // and that event bubbles up here too.
  const onEnd = (ev) => {
    if (ev.target === el && (!ev.propertyName || ev.propertyName === 'transform')) land();
  };
  el.addEventListener('transitionend', onEnd);
  el.addEventListener('transitioncancel', onEnd);
  landings.set(el, { timer: setTimeout(land, FAB_GLIDE_MS + LANDING_SLACK_MS), onEnd });
}
