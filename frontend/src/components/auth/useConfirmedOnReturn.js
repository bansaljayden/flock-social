import { useEffect, useRef } from 'react';

// The confirm link opens in another tab, or in Safari beside the app, and nothing on the
// waiting screen hears about it. Coming back to the screen asks.
export default function useConfirmedOnReturn(waiting, check) {
  const latest = useRef(check);
  latest.current = check;
  useEffect(() => {
    if (!waiting) return undefined;
    let lastRead = 0;
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastRead < 5000) return;
      lastRead = Date.now();
      latest.current();
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [waiting]);
}
