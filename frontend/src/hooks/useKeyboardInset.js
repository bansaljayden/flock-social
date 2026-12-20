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

export default function useKeyboardInset() {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const root = document.documentElement;
    if (!root || !root.style) return undefined;

    const write = (px) => {
      root.style.setProperty(KB_HEIGHT_VAR, `${px}px`);
    };
    const onShow = (event) => write(keyboardHeightFromEvent(event));
    const onHide = () => write(0);

    window.addEventListener('keyboardWillShow', onShow);
    window.addEventListener('keyboardWillHide', onHide);
    window.addEventListener('keyboardDidHide', onHide);
    return () => {
      window.removeEventListener('keyboardWillShow', onShow);
      window.removeEventListener('keyboardWillHide', onHide);
      window.removeEventListener('keyboardDidHide', onHide);
      root.style.removeProperty(KB_HEIGHT_VAR);
    };
  }, []);
}
