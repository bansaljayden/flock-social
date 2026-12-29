import { useEffect, useState } from 'react';
import { hourOn } from '../website/tonightNow';

// The hour it is on `day` (tonightNow.js), read again when somebody comes back to a page they left open.
export default function useHour(day) {
  const [hour, setHour] = useState(() => hourOn(day));
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') setHour(hourOn(day)); };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('pageshow', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('pageshow', again);
    };
  }, [day]);
  return hour;
}
