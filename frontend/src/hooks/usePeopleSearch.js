import { useCallback, useRef } from 'react';
import { searchUsers, userMessage } from '../services/api';

// What a people search box does as it is typed in. Only the newest keystroke's answer lands.
export default function usePeopleSearch(setText, setResults, setError, setSearching) {
  const timerRef = useRef(null);
  const seqRef = useRef(0);
  return useCallback((val) => {
    setText(val);
    clearTimeout(timerRef.current);
    const mine = ++seqRef.current;
    if (val.trim().length < 1) { setResults([]); setError(''); setSearching(false); return; }
    setSearching(true);
    setError('');
    timerRef.current = setTimeout(async () => {
      try {
        const data = await searchUsers(val.trim());
        if (mine !== seqRef.current) return;
        setResults(data.users || []);
        setError('');
      } catch (err) {
        if (mine !== seqRef.current) return;
        // A failure is not "nobody by that name".
        setResults([]);
        setError(userMessage(err, 'Search is not responding. Try again in a moment.'));
      } finally {
        if (mine === seqRef.current) setSearching(false);
      }
    }, 400);
  }, [setText, setResults, setError, setSearching]);
}
