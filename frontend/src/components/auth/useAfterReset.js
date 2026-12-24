import { useEffect, useState } from 'react';
import { RESET_DONE_KEY, RESET_EMAIL_KEY } from '../../services/api';

const take = (key) => {
  try {
    const kept = sessionStorage.getItem(key) || '';
    if (kept) sessionStorage.removeItem(key);
    return kept;
  } catch { return ''; }
};

// What the /reset-password page leaves for the venue sign-in it leads to: the news, which this
// answers with, and the address it was for.
export default function useAfterReset(setEmail) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (take(RESET_DONE_KEY)) setNotice('Password updated. Sign in with the new one.');
    const kept = take(RESET_EMAIL_KEY);
    if (kept) setEmail((typed) => typed || kept);
  }, [setEmail]);
  return notice;
}
