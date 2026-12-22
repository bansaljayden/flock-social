import { useEffect, useRef, useState } from 'react';
import { getCurrentUser, userMessage } from '../../services/api';
import useConfirmedOnReturn from './useConfirmedOnReturn';

export const NOT_CONFIRMED_NOTE = 'Not confirmed yet. Open the link in the email, then come back and tap this again.';
export const OTHER_ACCOUNT_NOTE = 'This browser is signed in to another account now. Sign in again to carry on.';

// The wait on "Confirm your email", for both sign-up screens. `accountId` is the account the
// sign-up made, when the server named it: the stored session is shared with every other tab and
// can become another account's while this screen waits.
export default function useConfirmWait({ waiting, accountId, onConfirmed, setNote }) {
  const [checking, setChecking] = useState(false);
  // Open while the screen is waiting. It goes on once, and never after it was left.
  const open = useRef(false);
  const wait = useRef(0);
  const account = useRef(accountId);
  account.current = accountId;
  const goOn = useRef(onConfirmed);
  goOn.current = onConfirmed;

  useEffect(() => {
    if (!waiting) return undefined;
    wait.current += 1;
    open.current = true;
    setChecking(false);
    return () => { open.current = false; };
  }, [waiting]);

  const finish = (user) => {
    if (!open.current) return;
    open.current = false;
    goOn.current(user);
  };

  // quiet: asked by coming back to the screen, so it speaks only when the answer is yes.
  const check = async (quiet = false) => {
    if (checking && !quiet) return;
    const mine = wait.current;
    const current = () => open.current && wait.current === mine;
    if (!quiet) {
      setChecking(true);
      setNote('');
    }
    try {
      const me = await getCurrentUser();
      const user = me?.user || me;
      const theirs = account.current == null || user?.id == null || String(user.id) === String(account.current);
      if (user?.email_verified && theirs) {
        if (current()) finish(user);
        return;
      }
      if (!quiet && current()) setNote(theirs ? NOT_CONFIRMED_NOTE : OTHER_ACCOUNT_NOTE);
    } catch (err) {
      if (!quiet && current()) setNote(userMessage(err, 'Could not check just now. Try again in a moment.'));
    } finally {
      if (!quiet && wait.current === mine) setChecking(false);
    }
  };
  useConfirmedOnReturn(waiting, () => check(true));

  return { checking, check, finish };
}
