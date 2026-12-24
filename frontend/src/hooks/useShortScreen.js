import { useEffect, useState } from 'react';

// Under this the sign-in screens call a phone short too (AuthShell).
export const SHORT_PX = 700;

const isShort = () => typeof window !== 'undefined' && window.innerHeight > 0 && window.innerHeight <= SHORT_PX;

// Read again only when the width changes: the keyboard changes the height alone.
export default function useShortScreen() {
  const [short, setShort] = useState(isShort);
  useEffect(() => {
    let width = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      setShort(isShort());
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return short;
}
