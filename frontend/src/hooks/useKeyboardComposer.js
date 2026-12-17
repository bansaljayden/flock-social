/**
 * useKeyboardComposer - the dock that makes the composer ride the keyboard.
 *
 * WHAT THIS IS
 * The chat rebuild's keyboard lane (W3 in CHAT-REBUILD-PLAN.md). It owns the
 * one piece of motion the new chat is allowed to have: the message list and
 * the input bar rising with the keyboard and settling with no jump. Nothing
 * else in this hook animates.
 *
 * THE DECISIONS BEHIND THE SURPRISING PARTS
 *
 * 1. THE KEYBOARD IS HEARD ON `window`, AND THE PLUGIN OBJECT IS NEVER LOADED.
 *    capacitor.config.ts sets the Keyboard plugin to `resize: 'none'` for the
 *    whole app: the WebView does not resize for the keys and WebKit's own
 *    keyboard observers are gone, so nothing moves a composer but this hook.
 *    The native half fires `keyboardWillShow` and `keyboardWillHide` on window
 *    (Keyboard.m), the same events useKeyboardInset and useScrollBoxKeyboard
 *    listen to. They are bound in the same tick as the mount, so there is no
 *    stretch of time in which a rise goes unheard.
 *
 *    This hook used to load the plugin instead and bind through it. The loader
 *    was an async function that returned the plugin, and a Capacitor plugin is
 *    a proxy that answers every property, `then` included, so awaiting one
 *    never finishes. On every iPhone the listeners were never bound and the
 *    message box stayed under the keys. The visualViewport path below could
 *    not cover for it: with `resize: 'none'` that height does not change.
 *
 * 2. The slide is an INLINE transform, not a CSS custom property. A transform
 *    driven by `var(--something)` does not reliably transition in WebKit: the
 *    custom property is not a registered animatable type, so the value jumps
 *    and the element teleports. The transform string is written straight onto
 *    the element's style, which is the one form WebKit always interpolates.
 *
 * 3. The height that arrives with `keyboardWillShow` is measured in POINTS
 *    from the bottom of the SCREEN, so it already contains the home indicator
 *    strip. The composer carries its own `var(--safe-bottom)` padding, so the
 *    distance anything actually has to move is `keyboardHeight - safeBottom`.
 *    Lifting by the raw height leaves a safe-area-sized gap above the keys.
 *
 * 4. After the slide the layout is SNAPPED once: the transform is cleared and
 *    the same number is published as `bottomInset` for the shell to apply as
 *    real layout. Between those two the list's scroll position is restored by
 *    the distance measured before the slide (`scrollHeight - scrollTop -
 *    clientHeight`), so the bottom of the conversation stays where the eye
 *    left it. The restore runs in a layout effect keyed on `bottomInset`, so
 *    it happens in the same frame the shell re-lays-out and before paint.
 *
 * 5. The caret is hidden for the duration. iOS draws the text caret natively,
 *    outside the compositor, so it does not ride a CSS transform: left visible
 *    it detaches from the field and slides on its own. `chatInput.css` carries
 *    the class.
 *
 * 6. In a browser the hide starts from the input's `focusout`. In the app it
 *    does not: `keyboardWillHide` fires as the keys start down, and focus can
 *    leave the field with the keys still up (a tap on Send, or on a field
 *    elsewhere), which would lower the bar behind them with no second
 *    will-show to bring it back.
 *
 * 7. The emoji keyboard changes height WHILE OPEN, and iOS reports that as a
 *    second `keyboardWillShow`. Every move is therefore computed as a delta
 *    against the inset already committed, so a second show runs exactly the
 *    same choreography as the first.
 *
 * 10. A MOVE IS IDENTIFIED BY WHERE IT IS GOING, not by where the last one
 *    arrived. `insetRef` is only written at the END of a slide, so for the
 *    whole 250ms it still holds the old position, and a second event naming
 *    the place we are currently animating AWAY FROM used to compute a delta of
 *    zero and return early, leaving the stale timer to commit a number nobody
 *    wanted: a show cancelled by a focusout committed a 302px lift with no
 *    keyboard on screen, and a hide cancelled by a refocus dropped the
 *    composer behind a keyboard that was still up. `targetRef` holds the
 *    in-flight destination and is what the guard compares. Two consequences
 *    worth knowing before editing `moveTo`: the guard runs BEFORE the timer is
 *    cleared, so a duplicate show for a rise already in flight is a no-op
 *    rather than a cancellation with nothing left to commit it; and the delta
 *    can now legitimately be zero, which is a slide back to the committed
 *    position and not a reason to skip. Because a cancelled move commits an
 *    unchanged `bottomInset`, and React bails out of a render that changes
 *    nothing, the snap effect is keyed on a counter instead.
 *
 * 11. GOING UP, THE SLIDE COMES FIRST; GOING DOWN, THE LAYOUT DOES. A rise
 *    lifts the bar and the thread over the space they are about to leave, and
 *    commits when they arrive. Run backwards for a fall, that uncovers a
 *    keyboard's height of bare ground under the header until the commit fills
 *    it. So a fall commits first, which gives the thread its full height back,
 *    then starts both elements where they were and lets them travel down.
 *
 * 12. THE THREAD MOVES ONLY AS FAR AS ITS MESSAGES WILL. The bar always
 *    travels the whole distance. A thread of three messages sits at the top of
 *    its box and fits above the keys, so sliding it up would push them out of
 *    sight and drop them back at the commit; `threadShift` is what the
 *    committed layout is going to do. The lift is also clipped at the thread's
 *    own top edge, because a transformed element paints over the header.
 *
 * 8. `dismissOnDrag` is a threshold, and that is an honest substitute rather
 *    than a shortcut. WebKit exposes no interactive keyboard dismissal to
 *    JavaScript: there is no way to drag the keyboard down with the finger the
 *    way a native scroll view can. What can be done is to notice the gesture
 *    that means it. The list has to be pinned to the bottom (within 2px, so it
 *    cannot scroll any further) and the finger has to have travelled more than
 *    24px downward. Then the field is blurred, which is the only lever there
 *    is.
 *
 *    PINNED WHEN THE FINGER CAME DOWN, not during the move. A downward drag
 *    scrolls the list up toward older messages, so by the time the finger has
 *    travelled 24px the list is about 24px off the bottom; read on the move,
 *    the check only ever passed on a thread too short to scroll, and in every
 *    real conversation the keyboard could not be dragged away at all (app
 *    audit 2026-10-03). The touchstart records where the list was.
 *
 * 9. `prefers-reduced-motion` snaps with no transition at all. The global rule
 *    in index.css already collapses transition durations, but this hook also
 *    skips the timer, so the layout commits on the same tick instead of a
 *    250ms wait for an animation that is not running.
 *
 * WHAT THE SHELL HAS TO DO WITH THIS
 *   const kb = useKeyboardComposer();
 *   <div style={{ paddingBottom: kb.bottomInset }}>       // committed layout
 *     <div ref={kb.registerList} onTouchStart={kb.dismissOnDrag}
 *          onTouchMove={kb.dismissOnDrag} onTouchEnd={kb.dismissOnDrag} />
 *     <ChatInputBar registerBar={kb.registerBar} registerInput={kb.registerInput} />
 *   </div>
 * `bottomInset` is the COMMITTED number and only changes at the snap, so it is
 * safe to lay out with. `keyboardHeight` changes the instant the event lands
 * and is for reading, not for layout. `kb.hideKeyboard()` is the one imperative
 * call: use it before opening anything that covers this screen.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KEYBOARD_EASE, KEYBOARD_SHOW_MS, KEYBOARD_HIDE_MS } from '../lib/keyboardMotion';
import { keyboardHeightFromEvent } from './useKeyboardInset';
import { isTextField, keyboardHeightNow } from './useScrollBoxKeyboard';

/* The curve and the two durations are Snapchat's, measured off the capture and
   written down in CHAT-REBUILD-PLAN.md. They are JS constants and deliberately
   NOT mirrored as CSS tokens: the transform is set inline, so a second copy in
   a stylesheet could only ever drift out of agreement with this one. They are
   declared in lib/keyboardMotion.js, which Add Friends' scroll box reads too
   without loading this hook, and re-exported here so every import of them
   from this file keeps working. */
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

/**
 * The home indicator strip, in CSS pixels, resolved rather than guessed.
 * `getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')`
 * hands back the unresolved `env(...)` text in more than one WebView, so the
 * value is measured off a real element that has been asked to be that tall.
 */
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

/* Puts an element `px` above where the layout has it, over `ms`. `clip` keeps
   a lifted thread inside the box it started in (decision 12): the cut edge
   travels down exactly as fast as the element travels up, so on the screen it
   stays still. */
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
  /* Read a layout property so the browser commits the untransformed position
     before the transition property is handed back. Without it the element
     animates from the snapped layout back to where it already is. */
  void el.offsetHeight;
  el.style.transition = '';
  el.style.willChange = '';
};

/* How far the messages themselves will move when the box loses `delta` of its
   height (decision 12). A thread that scrolls moves by all of it. One that
   fits moves by whatever of it will no longer fit, which is often nothing. */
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

  /* REFS, NOT STATE, AND NOTHING READS THEM ANYWAY.

     `bottomInset` below is state because the list's padding is drawn from it.
     These two are not: grep both chat screens and neither destructures
     either, so every write was a render of a four-thousand-line component
     that changed not one pixel. A keyboard show cost three renders where one
     is wanted and a hide cost three more, and the wasted four land on the
     worst frames there are -- the tick that starts the 250ms lift, and the
     one right after the snap effect's synchronous scrollTop restore. Those
     are the exact frames this hook exists to keep smooth, which is why the
     flock chat felt sticky opening and closing.

     They stay on the returned object because they are worth reading and
     because chatInputBar.test.js asserts both; a getter serves the current
     value without asking React to paint. */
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

  /**
   * One move, start to finish. `height` is the reported keyboard height in
   * points from the bottom of the screen. `instant` skips the transition, which
   * is what the visualViewport path wants: the browser is already animating the
   * viewport, so animating on top of it double-counts the motion.
   */
  const moveTo = useCallback((height, { hiding = false, instant = false } = {}) => {
    if (!mountedRef.current) return;
    const nextHeight = Math.max(0, Number(height) || 0);
    keyboardHeightRef.current = nextHeight;

    const target = Math.max(0, nextHeight - safeBottomRef.current);

    /* Decision 10, and the ORDER of these two lines is the whole of it.
       A slide already heading for this exact place is left alone: iOS delivers
       keyboardWillShow twice for one rise often enough that cancelling the
       first timer on the second event would strand the lift with nothing left
       to commit it. Anything else cancels the slide in flight. */
    if (target === targetRef.current) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    targetRef.current = target;

    const ms = instant || prefersReducedMotion() ? 0 : hiding ? KEYBOARD_HIDE_MS : KEYBOARD_SHOW_MS;

    /* Measured BEFORE anything moves. This is the number the restore puts back
       after the snap, and it is the whole reason the bottom of the thread does
       not jump. */
    const list = listRef.current;
    distanceRef.current = list ? list.scrollHeight - list.scrollTop - list.clientHeight : 0;

    /* Measured against the COMMITTED inset, not the cancelled target, because
       `applyLift` overwrites the transform rather than adding to it. A slide
       cancelled back to the place it started from therefore has a delta of
       zero, which is correct: it animates the element back to translate3d(0)
       and off whatever displacement the cancelled slide had reached. */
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
      /* The snap effect is keyed on this counter and not on `bottomInset`.
         A cancelled slide commits the number that was already there, React
         bails out of a render that changes nothing, and an effect keyed on the
         inset would never run: the transform would stay applied, the caret
         would stay hidden, and `transitioning` would stay true for the rest of
         the session. The counter always changes, so the snap always runs. */
      setSnapTick((t) => t + 1);
    };

    if (ms > 0 && !dropping) timerRef.current = setTimeout(commit, ms);
    else commit();
  }, [setCaretHidden]);

  /* The snap. Keyed on `snapTick` rather than on `bottomInset` (decision 10),
     but still runs in the same commit the shell applies `bottomInset` in,
     because both are set together: the transform comes off and the scroll goes
     back before the browser has painted either. */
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

  /* ---------------------------------------------------------------- *
   * Device path: the native half's events on window (decision 1).
   * ---------------------------------------------------------------- */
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
    /* The backstop useKeyboardInset has: a will-hide can be dropped while the
       app goes to the background, and the bar would be left standing in
       mid-air. It reports the END of a fall, so a tap back into the field part
       way down has already raised the keys again by the time it lands, and
       one that close behind a will-show is about the fall before it. */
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

  /* ---------------------------------------------------------------- *
   * Web path: visualViewport, for anyone reading the app in a browser.
   * ---------------------------------------------------------------- */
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
   * Decision 8. Spread onto the list's touch handlers:
   *   onTouchStart / onTouchMove / onTouchEnd (or the pointer equivalents).
   * Returns true only on the call that actually dismissed.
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
    /* The shell needs this as much as the drag does: the "+" sheet, the flock
       profile sheet, the long-press menu and the photo viewer all open over
       this screen, and the parent cannot put the keyboard down by itself
       because the plugin handle never leaves this hook. */
    hideKeyboard,
    registerList,
    registerBar,
    registerInput,
  };
}
