/** useKeyboardInset - tells every bottom sheet how tall the keyboard is. */

import { useEffect } from 'react';

export const KB_HEIGHT_VAR = '--kb-height';

/** The height carried by a plugin event, in whole CSS pixels, or 0. */
export const keyboardHeightFromEvent = (event) => {
  const raw = event && (event.keyboardHeight != null
    ? event.keyboardHeight
    : event.detail && event.detail.keyboardHeight);
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

/* How long after a will-show a did-hide can still be the end of the fall that show interrupted.
   iOS takes about 250ms to lower the keys. */
export const LATE_HIDE_MS = 600;

/** Calls `show(height)` as the keys start to rise and `hide()` as they start to fall. Returns the
    way to stop listening. */
export const listenForKeyboard = (show, hide) => {
  let shownAt = 0;
  const onShow = (event) => { shownAt = Date.now(); show(keyboardHeightFromEvent(event)); };
  const onHide = () => { hide(); };
  const onDidHide = () => { if (Date.now() - shownAt > LATE_HIDE_MS) hide(); };
  window.addEventListener('keyboardWillShow', onShow);
  window.addEventListener('keyboardWillHide', onHide);
  window.addEventListener('keyboardDidHide', onDidHide);
  return () => {
    window.removeEventListener('keyboardWillShow', onShow);
    window.removeEventListener('keyboardWillHide', onHide);
    window.removeEventListener('keyboardDidHide', onDidHide);
  };
};

export default function useKeyboardInset() {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const root = document.documentElement;
    if (!root || !root.style) return undefined;

    const write = (px) => {
      root.style.setProperty(KB_HEIGHT_VAR, `${px}px`);
    };
    const stop = listenForKeyboard(write, () => write(0));
    return () => {
      stop();
      root.style.removeProperty(KB_HEIGHT_VAR);
    };
  }, []);
}
