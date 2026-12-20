/** useKeyboardComposer - the dock that makes the composer ride the keyboard. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KEYBOARD_EASE, KEYBOARD_SHOW_MS, KEYBOARD_HIDE_MS } from '../lib/keyboardMotion';
import { keyboardHeightFromEvent } from './useKeyboardInset';
import { isTextField, keyboardHeightNow } from './useScrollBoxKeyboard';

/* The curve and the two durations are Snapchat's, measured off the capture and written
   down in CHAT-REBUILD-PLAN.md. */
export { KEYBOARD_EASE, KEYBOARD_SHOW_MS, KEYBOARD_HIDE_MS };

/* The list counts as "at the bottom" inside 2px. Anything looser and a thread
   resting one subpixel short of the end refuses to dismiss. */
export const BOTTOM_EPSILON = 2;

/* How far the finger has to travel down before a drag reads as "put the
   keyboard away". 24px is roughly a thumb's idle wobble plus a margin. */
export const DRAG_DISMISS_PX = 24;

/* How long after a will-show a did-hide can still be the tail of the fall that
   show interrupted. iOS takes about 250ms to lower the keys. */
export const LATE_HIDE_MS = 600;

/* Set by this hook on the focused field for the length of a slide. Defined in
   chatInput.css. */
export const CARET_HIDDEN_CLASS = 'chat-composer-caret-hidden';

const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

const prefersReducedMotion = () => {
  if (!isBrowser() || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (err) {
    return false;
  }
};

/** The home indicator strip, in CSS pixels, resolved rather than guessed. */
const measureSafeBottom = () => {
  if (!isBrowser() || !document.body) return 0;
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:absolute;left:-9999px;top:0;width:0;visibility:hidden;pointer-events:none;padding-bottom:var(--safe-bottom, env(safe-area-inset-bottom, 0px));';
  document.body.appendChild(probe);
  let value = 0;
  try {
    value = parseFloat(window.getComputedStyle(probe).paddingBottom) || 0;
  } catch (err) {
    value = 0;
  }
  probe.remove();
  return value;
};

/* The iPhone app, where the events on window are the only account of the
   keyboard there is. */
const isNative = () => {
  try {
    return isBrowser() && window.Capacitor?.isNativePlatform?.() === true;
  } catch (err) {
    return false;
  }
};

/* Puts an element `px` above where the layout has it, over `ms`. */
const applyLift = (el, px, ms, clip = false) => {
  if (!el || !el.style) return;
  if (clip && !el.style.clipPath) {
    /* A start for the clip to travel from. `none` to `inset()` does not
       interpolate, so without it the cut would land whole on the first frame. */
    el.style.transition = 'none';
    el.style.clipPath = 'inset(0px 0px 0px 0px)';
    void el.offsetHeight;
  }
  el.style.transition = ms > 0
    ? `transform ${ms}ms ${KEYBOARD_EASE}, clip-path ${ms}ms ${KEYBOARD_EASE}`
    : 'none';
  el.style.transform = `translate3d(0, ${-px}px, 0)`;
  if (clip) el.style.clipPath = `inset(${Math.max(0, px)}px 0px 0px 0px)`;
  el.style.willChange = 'transform';
};

const clearLift = (el) => {
  if (!el || !el.style) return;
  el.style.transition = 'none';
  el.style.transform = '';
  el.style.clipPath = '';
  /* Read a layout property so the browser commits the untransformed position before the
     transition property is handed back. */
  void el.offsetHeight;
  el.style.transition = '';
  el.style.willChange = '';
};

/* How far the messages themselves will move when the box loses `delta` of its height
   (decision 12). */
const threadShift = (list, delta) => {
  if (!list) return 0;
  if (list.scrollHeight > list.clientHeight) return delta;
  const last = list.lastElementChild;
  if (!last) return 0;
  const used = last.getBoundingClientRect().bottom - list.getBoundingClientRect().top;
  return Math.min(delta, Math.max(0, used - (list.clientHeight - delta)));
};

export default function useKeyboardComposer(options = {}) {
  const { enabled = true } = options;

  /* `bottomInset` below is state because the list's padding is drawn from it. */
  const keyboardHeightRef = useRef(0);
  const transitioningRef = useRef(false);
  const [bottomInset, setBottomInset] = useState(0);
  /* Bumped once per commit and nothing else. See decision 10. */
  const [snapTick, setSnapTick] = useState(0);

  const listRef = useRef(null);
  const barRef = useRef(null);
  const inputRef = useRef(null);

  const safeBottomRef = useRef(0);
  const insetRef = useRef(0);
  /* Where the CURRENT slide is going, written the moment one is armed.
     `insetRef` is where the last one ARRIVED. Decision 10 is the difference. */
  const targetRef = useRef(0);
  const distanceRef = useRef(0);
  const timerRef = useRef(null);
  const pendingSnapRef = useRef(false);
  /* The fall waiting for its layout: how far the bar has to travel, how long it
     takes, and where the thread was scrolled to before. See decision 11. */
  const dropRef = useRef(null);
  const dragStartRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    safeBottomRef.current = measureSafeBottom();
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const setCaretHidden = useCallback((hidden) => {
    const el = inputRef.current;
    if (!el || !el.classList) return;
    if (hidden) el.classList.add(CARET_HIDDEN_CLASS);
    else el.classList.remove(CARET_HIDDEN_CLASS);
  }, []);

  /** One move, start to finish. */
  const moveTo = useCallback((height, { hiding = false, instant = false } = {}) => {
    if (!mountedRef.current) return;
    const nextHeight = Math.max(0, Number(height) || 0);
    keyboardHeightRef.current = nextHeight;

    const target = Math.max(0, nextHeight - safeBottomRef.current);

    /* Decision 10, and the ORDER of these two lines is the whole of it. */
    if (target === targetRef.current) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    targetRef.current = target;

    const ms = instant || prefersReducedMotion() ? 0 : hiding ? KEYBOARD_HIDE_MS : KEYBOARD_SHOW_MS;

    /* This is the number the restore puts back after the snap, and it is the whole reason
       the bottom of the thread does not jump. */
    const list = listRef.current;
    distanceRef.current = list ? list.scrollHeight - list.scrollTop - list.clientHeight : 0;

    /* Measured against the COMMITTED inset, not the cancelled target, because `applyLift`
       overwrites the transform rather than adding to it. */
    const delta = target - insetRef.current;
    const dropping = ms > 0 && delta < 0;

    if (ms > 0) {
      setCaretHidden(true);
      transitioningRef.current = true;
    }
    if (dropping) {
      dropRef.current = { by: -delta, ms, scrollTop: list ? list.scrollTop : 0 };
    } else if (ms > 0) {
      applyLift(barRef.current, delta, ms);
      applyLift(listRef.current, threadShift(list, delta), ms, true);
    }

    const commit = () => {
      timerRef.current = null;
      if (!mountedRef.current) return;
      pendingSnapRef.current = true;
      insetRef.current = target;
      setBottomInset(target);
      /* The snap effect is keyed on this counter and not on `bottomInset`. */
      setSnapTick((t) => t + 1);
    };

    if (ms > 0 && !dropping) timerRef.current = setTimeout(commit, ms);
    else commit();
  }, [setCaretHidden]);

  useLayoutEffect(() => {
    if (!pendingSnapRef.current) return;
    pendingSnapRef.current = false;

    clearLift(barRef.current);
    clearLift(listRef.current);

    const list = listRef.current;
    if (list) {
      const target = list.scrollHeight - list.clientHeight - distanceRef.current;
      list.scrollTop = Math.max(0, target);
    }

    const drop = dropRef.current;
    dropRef.current = null;
    if (drop) {
      /* Decision 11. The layout is already the one with no keyboard in it.
         Both elements start from where they just were and travel down. */
      applyLift(barRef.current, drop.by, 0);
      applyLift(listRef.current, list ? drop.scrollTop - list.scrollTop : 0, 0, true);
      if (barRef.current) void barRef.current.offsetHeight;
      if (list) void list.offsetHeight;
      applyLift(barRef.current, 0, drop.ms);
      applyLift(listRef.current, 0, drop.ms, true);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        clearLift(barRef.current);
        clearLift(listRef.current);
        setCaretHidden(false);
        transitioningRef.current = false;
      }, drop.ms);
      return;
    }

    setCaretHidden(false);
    transitioningRef.current = false;
  }, [snapTick, setCaretHidden]);

  /* One read of where the keyboard IS, in a browser. `moveTo` ignores a target
     that is already committed or already in flight. */
  const readViewport = useCallback(() => {
    if (!isBrowser()) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const height = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    moveTo(height, { hiding: height === 0, instant: true });
  }, [moveTo]);

  /* Device path: the native half's events on window (decision 1). */
  const heardNativeRef = useRef(false);
  useEffect(() => {
    if (!enabled || !isBrowser()) return undefined;
    heardNativeRef.current = isNative();

    let shownAt = 0;
    const onShow = (event) => {
      heardNativeRef.current = true;
      shownAt = Date.now();
      moveTo(keyboardHeightFromEvent(event), { hiding: false });
    };
    const onHide = () => { moveTo(0, { hiding: true }); };
    window.addEventListener('keyboardWillShow', onShow);
    window.addEventListener('keyboardWillHide', onHide);
    const onDidHide = () => { if (Date.now() - shownAt > LATE_HIDE_MS) onHide(); };
    window.addEventListener('keyboardDidHide', onDidHide);

    /* A keyboard that was up before this screen was. Its event is over, and
       useKeyboardInset wrote the height down when it fired. */
    const already = keyboardHeightNow();
    if (already > 0) {
      heardNativeRef.current = true;
      moveTo(already, { instant: true });
    }

    return () => {
      window.removeEventListener('keyboardWillShow', onShow);
      window.removeEventListener('keyboardWillHide', onHide);
      window.removeEventListener('keyboardDidHide', onDidHide);
    };
  }, [enabled, moveTo]);

  /* Web path: visualViewport, for anyone reading the app in a browser. */
  useEffect(() => {
    if (!enabled || !isBrowser()) return undefined;
    const vv = window.visualViewport;
    if (!vv) return undefined;

    let frame = 0;
    const read = () => {
      frame = 0;
      /* In the app this height does not move for the keyboard, so reading it
         says "no keyboard" while one is up and drops the bar behind it. */
      if (heardNativeRef.current) return;
      readViewport();
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(read);
    };

    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    read();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
    };
  }, [enabled, readViewport]);

  const hideKeyboard = useCallback(() => {
    const el = inputRef.current;
    if (el && typeof el.blur === 'function') el.blur();
  }, []);

  const handleFocusOut = useCallback((event) => {
    // Decision 6. The app is told when the keys move; a browser has to guess.
    if (heardNativeRef.current) return;
    if (event && isTextField(event.relatedTarget)) return;
    moveTo(0, { hiding: true });
  }, [moveTo]);

  const registerList = useCallback((el) => {
    listRef.current = el || null;
  }, []);

  const registerBar = useCallback((el) => {
    barRef.current = el || null;
  }, []);

  const registerInput = useCallback((el) => {
    const previous = inputRef.current;
    if (previous === el) return;
    if (previous && typeof previous.removeEventListener === 'function') {
      previous.removeEventListener('focusout', handleFocusOut);
    }
    inputRef.current = el || null;
    if (el && typeof el.addEventListener === 'function') {
      el.addEventListener('focusout', handleFocusOut);
    }
  }, [handleFocusOut]);

  useEffect(() => () => {
    const el = inputRef.current;
    if (el && typeof el.removeEventListener === 'function') {
      el.removeEventListener('focusout', handleFocusOut);
    }
  }, [handleFocusOut]);

  /**
   * Spread onto the list's touch handlers: onTouchStart / onTouchMove / onTouchEnd (or
   * the pointer equivalents).
   */
  const dismissOnDrag = useCallback((event) => {
    if (!event) return false;
    const type = event.type;
    const touch =
      (event.touches && event.touches[0]) ||
      (event.changedTouches && event.changedTouches[0]) ||
      event;
    const y = touch && typeof touch.clientY === 'number' ? touch.clientY : null;

    if (type === 'touchstart' || type === 'pointerdown' || type === 'mousedown') {
      const startList = listRef.current;
      const atBottom = !!startList
        && startList.scrollHeight - startList.scrollTop - startList.clientHeight <= BOTTOM_EPSILON;
      dragStartRef.current = y == null ? null : { y, atBottom };
      return false;
    }
    if (
      type === 'touchend' || type === 'touchcancel' ||
      type === 'pointerup' || type === 'pointercancel' || type === 'mouseup'
    ) {
      dragStartRef.current = null;
      return false;
    }
    const start = dragStartRef.current;
    if (start == null || y == null) return false;
    if (!start.atBottom) return false;
    if (y - start.y <= DRAG_DISMISS_PX) return false;

    dragStartRef.current = null;
    hideKeyboard();
    return true;
  }, [hideKeyboard]);

  return {
    /* Getters: same values, read on access, no render to publish them. */
    get keyboardHeight() { return keyboardHeightRef.current; },
    get transitioning() { return transitioningRef.current; },
    bottomInset,
    dismissOnDrag,
    hideKeyboard,
    registerList,
    registerBar,
    registerInput,
  };
}
