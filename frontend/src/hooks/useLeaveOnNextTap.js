import { useEffect } from 'react';

// Long enough to read two lines.
export const READ_MS = 2500;

/* Runs `leave` on the next click anywhere once `armed` is set. A click before `minMs` is
   remembered and honoured then. */
export default function useLeaveOnNextTap(armed, leave, minMs = READ_MS) {
  useEffect(() => {
    if (!armed) return undefined;
    const since = Date.now();
    let timer = null;
    const onClick = () => {
      if (timer) return;
      const left = minMs - (Date.now() - since);
      if (left <= 0) leave();
      else timer = setTimeout(leave, left);
    };
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      if (timer) clearTimeout(timer);
    };
  }, [armed, leave, minMs]);
}
