// The CSS half is the PRESS block at the end of index.css.

export const PRESSABLE = 'button, [role="button"]';

/* index.css excludes the same list; pressFeel.test.js holds the two equal. */
export const OWN_PRESS = [
  '.glass-btn',
  '.fab-press',
  '.nest-stretch',
  '.auth-eye',
  '.auth-primary',
  '.auth-provider',
  '.auth-secondary',
  '.chat-card-tappable',
  '.chat-venue-action',
  '.cs-row',
  '.cs-menu-item',
  '.cs-tile',
  '.es-btn',
  '.es-call',
];

/** For a control with its own inline `transition`, so its release still eases back. */
export const PRESS_TRANSITION = 'transform var(--press-out) var(--press-ease), opacity var(--press-out) var(--press-ease)';

export function isClear(color) {
  if (!color) return true;
  const c = String(color).trim().toLowerCase();
  if (c === 'transparent' || c === 'none') return true;
  // Alpha comes after a slash, or as the fourth part of the comma form.
  const slash = c.match(/\/\s*([0-9.]+)%?\s*\)$/);
  if (slash) return Number(slash[1]) === 0;
  const parts = c.match(/^(?:rgba?|hsla?)\(([^)]*)\)$/);
  if (!parts) return false;
  const values = parts[1].split(',');
  return values.length === 4 && Number(values[3].trim().replace('%', '')) === 0;
}

/** 'fill' when it paints a background, a border or a shadow, 'text' when it is only its label
 *  or icon. */
export function classifyPress(cs) {
  if (!cs) return 'fill';
  if (!isClear(cs.backgroundColor)) return 'fill';
  if (cs.backgroundImage && cs.backgroundImage !== 'none') return 'fill';
  const bordered = ['Top', 'Right', 'Bottom', 'Left'].some((side) => (
    parseFloat(cs[`border${side}Width`]) > 0
    && cs[`border${side}Style`] && cs[`border${side}Style`] !== 'none'
    && !isClear(cs[`border${side}Color`])
  ));
  if (bordered) return 'fill';
  if (cs.boxShadow && cs.boxShadow !== 'none') return 'fill';
  return 'text';
}

export function markPress(target, win = typeof window !== 'undefined' ? window : null) {
  try {
    if (!target || typeof target.closest !== 'function' || !win) return null;
    const el = target.closest(PRESSABLE);
    if (!el || el.hasAttribute('data-press')) return null;
    if (OWN_PRESS.some((sel) => el.matches(sel))) return null;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return null;
    const kind = classifyPress(win.getComputedStyle(el));
    if (el.getAttribute('data-press-auto') !== kind) el.setAttribute('data-press-auto', kind);
    return kind;
  } catch {
    return null;
  }
}

let installed = false;

/** Once, at boot. Safe to call again; safe without a document. */
export function installPress(doc = typeof document !== 'undefined' ? document : null) {
  if (installed || !doc || typeof doc.addEventListener !== 'function') return false;
  installed = true;
  const noop = () => {};
  doc.addEventListener('touchstart', noop, { passive: true, capture: true });
  doc.addEventListener('pointerdown', (e) => { markPress(e.target, doc.defaultView); }, { passive: true, capture: true });
  return true;
}

/** Test seam: forget that installPress ran. */
export function resetPressForTests() { installed = false; }
