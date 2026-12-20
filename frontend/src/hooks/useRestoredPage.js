import { useEffect, useRef } from 'react';

// Back from Stripe can bring this page back exactly as it was left: the button still says it is
// opening, and the plan shown is from before the visit. `onRestore` runs then.
export default function useRestoredPage(onRestore) {
  const latest = useRef(onRestore);
  useEffect(() => { latest.current = onRestore; });
  useEffect(() => {
    const back = (e) => { if (e && e.persisted) latest.current(); };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
}
