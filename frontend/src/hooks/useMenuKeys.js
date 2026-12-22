import { useEffect, useRef } from 'react';

// A header menu: opening it moves focus to its first item, and Escape closes it and hands
// focus back to the button that opened it. A tap outside stays the screen's backdrop's job.
export default function useMenuKeys(open, close, menuRef, buttonRef) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
      try { buttonRef.current?.focus({ preventScroll: true }); } catch { /* detached */ }
    };
    window.addEventListener('keydown', onKeyDown, true);
    const t = setTimeout(() => {
      const first = menuRef.current && menuRef.current.querySelector('button');
      try { first?.focus({ preventScroll: true }); } catch { /* detached */ }
    }, 0);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      clearTimeout(t);
    };
  }, [open, menuRef, buttonRef]);
}
