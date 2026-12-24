import React, { useEffect, useRef, useState } from 'react';
import { getCurrentUser, resendVerificationEmail, userMessage } from '../../services/api';
import AuthShell from './AuthShell';
import { withSupportAddress } from '../ui/SupportAddress';

const NOT_CONFIRMED_NOTE = 'Not confirmed yet. Open the link in the email, then come back and tap this again.';
const OTHER_ACCOUNT_NOTE = 'This browser is signed in to another account now. Sign in again to carry on.';
const REFUSED_NOTE = 'We cannot mail this address: mail to it bounced or was reported as spam before. Email social@flockcorp.com from it and we will clear that.';

// "Confirm your email", for both sign-up screens: `start` takes the sign-up's answer and `screen` is
// what to draw until it is over. It is an element, not a component, so the screen around it stays
// put instead of rising again. `goal` is what the account is for (" to join Friday").
export default function useConfirmEmail({ email, goal = '', refusedLabel, onConfirmed, onSignIn }) {
  const [waiting, setWaiting] = useState(false);
  // The account the sign-up made, when the server named it. The stored session is shared with every
  // other tab and can become another account's while this screen waits.
  const [account, setAccount] = useState(null);
  const [linkSent, setLinkSent] = useState(true);
  // The address is on the do-not-mail list. Asking again cannot help.
  const [mailRefused, setMailRefused] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [note, setNote] = useState('');
  const [checking, setChecking] = useState(false);
  // Open while the screen is waiting. It goes on once, and never after it was left.
  const open = useRef(false);
  const wait = useRef(0);
  const latest = useRef({});

  const start = (data) => {
    // Absent means an older backend that does not report it, and is treated as sent.
    setLinkSent(data.verificationSent !== false);
    setMailRefused(Boolean(data.mailRefused));
    setAccount(data.user || null);
    setWaiting(true);
  };

  const finish = (user) => {
    if (!open.current) return;
    open.current = false;
    latest.current.onConfirmed(user);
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
      const made = latest.current.account?.id;
      const theirs = made == null || user?.id == null || String(user.id) === String(made);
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
  latest.current = { account, onConfirmed, check };

  // The link opens in another tab, or in Safari beside the app, and nothing here hears about it.
  // Coming back to the screen asks.
  useEffect(() => {
    if (!waiting) return undefined;
    wait.current += 1;
    open.current = true;
    setChecking(false);
    let lastRead = 0;
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastRead < 5000) return;
      lastRead = Date.now();
      latest.current.check(true);
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      open.current = false;
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [waiting]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setTimeout(() => setCooldown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const resend = async () => {
    if (cooldown > 0) return;
    setNote('');
    // Before the request, so a double tap cannot get through.
    setCooldown(60);
    try {
      const data = await resendVerificationEmail();
      if (data?.email_verified === true) {
        setCooldown(0);
        await check();
        return;
      }
      const sent = data?.verificationSent !== false;
      setLinkSent((was) => was || sent);
      if (data?.mailRefused) setMailRefused(true);
      else {
        setNote(sent
          ? 'Sent. Check your inbox, and your spam folder.'
          : 'That one did not go out either. Nothing is wrong with your account, and the link is still worth asking for.');
      }
    } catch (err) {
      // Most likely never sent; if it was, the server's own one-a-minute limit answers the next tap.
      if (err?.isNetworkError && !err.isTimeout && !err.isBadReply) setCooldown(0);
      setNote(userMessage(err, err?.status === 429
        ? 'That is a lot of emails. Try again later.'
        : 'Could not send it just now. Try again shortly.'));
    }
  };

  const said = note || (mailRefused ? REFUSED_NOTE : '');
  const sendButton = (className, label) => (
    <button type="button" onClick={resend} disabled={cooldown > 0 || mailRefused} className={className}>
      {mailRefused && refusedLabel ? refusedLabel : cooldown > 0 ? `Try again in ${cooldown}s` : label}
    </button>
  );
  const screen = waiting && (
    <AuthShell
      hero={(
        <>
          <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
          <h1 className="auth-h1">Confirm your email</h1>
          <p className="auth-sub" style={{ maxWidth: 'none' }}>
            {linkSent
              ? `We sent a link to ${email}. ${goal ? `Open it${goal}.` : 'Open it and you are in.'}`
              : `The link to ${email} did not go out. Ask for it below${goal}.`}
          </p>
        </>
      )}
      actions={linkSent ? (
        <button type="button" onClick={() => check()} disabled={checking} className="auth-primary">
          {checking ? 'Checking' : 'I opened the link, continue'}
        </button>
      ) : sendButton('auth-primary', 'Send the link')}
    >
      {said && <p role="status" className="auth-hint" style={{ margin: '0 0 12px' }}>{withSupportAddress(said)}</p>}
      {linkSent && sendButton('auth-secondary', 'Send the link again')}
      {account && (
        <button
          type="button"
          onClick={() => finish(account)}
          className="auth-textbtn"
          style={{ display: 'block', margin: '14px auto 0' }}
        >
          Continue for now, confirm later
        </button>
      )}
      <p className="auth-foot">
        Signed up before?
        <button type="button" className="auth-textbtn" onClick={() => { setWaiting(false); onSignIn(); }}>Sign in</button>
      </p>
    </AuthShell>
  );
  return { start, screen };
}
