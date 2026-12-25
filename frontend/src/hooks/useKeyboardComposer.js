// The dock that makes the composer ride the keyboard.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KEYBOARD_EASE, KEYBOARD_SHOW_MS, KEYBOARD_HIDE_MS } from '../lib/keyboardMotion';
import { listenForKeyboard } from './useKeyboardInset';
import { isTextField, keyboardHeightNow, prefersReducedMotion } from './useScrollBoxKeyboard';

export { KEYBOARD_EASE, KEYBOARD_SHOW_MS, KEYBOARD_HIDE_MS };

// Looser, and a thread one subpixel short of the end refuses to dismiss.
export const BOTTOM_EPSILON = 2;

// A thumb's idle wobble plus a margin.
export const DRAG_DISMISS_PX = 24;

// On the focused field for the length of a slide (chatInput.css).
export const CARET_HIDDEN_CLASS = 'chat-composer-caret-hidden';

const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

// The home indicator strip, in CSS pixels.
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

// In the iPhone app, the events on window are the only account of the keyboard there is.
const isNative = () => {
  try {
    return isBrowser() && window.Capacitor?.isNativePlatform?.() === true;
  } catch (err) {
    return false;
  }
};

// Puts an element `px` above where the layout has it, over `ms`.
const applyLift = (el, px, ms, clip = false) => {
  if (!el || !el.style) return;
  if (clip && !el.style.clipPath) {
    // `none` to `inset()` does not interpolate, so the clip needs a start.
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
  // Commits the untransformed position before the transition is handed back.
  void el.offsetHeight;
  el.style.transition = '';
  el.style.willChange = '';
};

// How far the messages move when the box loses `delta` of its height.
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

  // State, because the list's padding is drawn from it.
  const keyboardHeightRef = useRef(0);
  const transitioningRef = useRef(false);
  const [bottomInset, setBottomInset] = useState(0);
  // Bumped once per commit.
  const [snapTick, setSnapTick] = useState(0);

  const listRef = useRef(null);
  const barRef = useRef(null);
  const inputRef = useRef(null);

  const safeBottomRef = useRef(0);
  const insetRef = useRef(0);
  // Where the CURRENT slide is going; `insetRef` is where the last one ARRIVED.
  const targetRef = useRef(0);
  const distanceRef = useRef(0);
  // Whether the slide under way hands the thread room (the keys going down) or takes it.
  const growingRef = useRef(false);
  const timerRef = useRef(null);
  const pendingSnapRef = useRef(false);
  // The fall waiting for its layout: how far, how long, and where the thread was scrolled to.
  const dropRef = useRef(null);
  const dragStartRef = useRef(null);
  // A drag put the keys away from a held newest message, and its own scroll took the mark off.
  const heldDragRef = useRef(false);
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

  const moveTo = useCallback((height, { hiding = false, instant = false } = {}) => {
    if (!mountedRef.current) return;
    const nextHeight = Math.max(0, Number(height) || 0);
    keyboardHeightRef.current = nextHeight;

    const target = Math.max(0, nextHeight - safeBottomRef.current);

    // First, so a repeat of the same target never cancels the slide already running.
    if (target === targetRef.current) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    targetRef.current = target;

    const ms = instant || prefersReducedMotion() ? 0 : hiding ? KEYBOARD_HIDE_MS : KEYBOARD_SHOW_MS;

    // Put back after the snap, so the bottom of the thread does not jump.
    const list = listRef.current;
    distanceRef.current = list ? list.scrollHeight - list.scrollTop - list.clientHeight : 0;

    // From the COMMITTED inset, because `applyLift` overwrites the transform rather than adding to
    // it.
    const delta = target - insetRef.current;
    const dropping = ms > 0 && delta < 0;
    growingRef.current = delta < 0;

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
      // The snap effect is keyed on this counter, not on `bottomInset`.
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

    // MessageList's mark. 'end': the thread is on its way to its end. 'row': it holds its newest
    // message at the top, and the room the keys give back shows what is under it.
    const list = listRef.current;
    const holds = list && list.dataset ? list.dataset.holds : '';
    const held = holds === 'row' || heldDragRef.current;
    heldDragRef.current = false;
    if (list && !(held && growingRef.current)) {
      const target = list.scrollHeight - list.clientHeight - (holds === 'end' ? 0 : distanceRef.current);
      list.scrollTop = Math.max(0, target);
    }

    const drop = dropRef.current;
    dropRef.current = null;
    if (drop) {
      // The layout has no keyboard in it by now, so both start from where they were and travel
      // down.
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

  // For a browser. `moveTo` ignores a target already committed or in flight.
  const readViewport = useCallback(() => {
    if (!isBrowser()) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const height = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    moveTo(height, { hiding: height === 0, instant: true });
  }, [moveTo]);

  // On a device: the native half's events on window.
  const heardNativeRef = useRef(false);
  useEffect(() => {
    if (!enabled || !isBrowser()) return undefined;
    heardNativeRef.current = isNative();

    const stop = listenForKeyboard((height) => {
      heardNativeRef.current = true;
      moveTo(height, { hiding: false });
    }, () => moveTo(0, { hiding: true }));

    // Up before this screen was; useKeyboardInset wrote the height down.
    const already = keyboardHeightNow();
    if (already > 0) {
      heardNativeRef.current = true;
      moveTo(already, { instant: true });
    }

    return stop;
  }, [enabled, moveTo]);

  // On the web: visualViewport.
  useEffect(() => {
    if (!enabled || !isBrowser()) return undefined;
    const vv = window.visualViewport;
    if (!vv) return undefined;

    let frame = 0;
    const read = () => {
      frame = 0;
      // In the app this height does not move for the keyboard, so reading it says "no keyboard".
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
    // The app is told when the keys move; a browser has to guess.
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

  // Spread onto the list's touch handlers.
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
      // MessageList's mark: short of the end, with its newest message held at the top of the view.
      const held = !!startList && !!startList.dataset && startList.dataset.holds === 'row';
      dragStartRef.current = y == null ? null : { y, atBottom, held };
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
    if (!start.atBottom && !start.held) return false;
    if (y - start.y <= DRAG_DISMISS_PX) return false;

    dragStartRef.current = null;
    heldDragRef.current = start.held;
    hideKeyboard();
    return true;
  }, [hideKeyboard]);

  return {
    // Read on access, so publishing them costs no render.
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
