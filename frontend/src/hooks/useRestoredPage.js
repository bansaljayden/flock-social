import { useEffect, useRef } from 'react';

// Back from Stripe, the browser can show this page exactly as it was left. `onRestore` runs then.
export default function useRestoredPage(onRestore) {
  const latest = useRef(onRestore);
  useEffect(() => { latest.current = onRestore; });
  useEffect(() => {
    const back = (e) => { if (e && e.persisted) latest.current(); };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
}
