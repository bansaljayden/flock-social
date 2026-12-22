import React, { useEffect, useState } from 'react';
import request, { isLoggedIn, userMessage } from '../../services/api';
import AuthShell, { AuthError } from './AuthShell';

/* Confirm your email — where the link in the signup email lands. */

export const VERIFY_PATH = '/verify-email';

const TOKEN_RE = /^[0-9a-f]{32}\.[A-Za-z0-9_-]{20,128}$/;

export function readVerifyToken() {
  if (typeof window === 'undefined') return '';
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token');
  const fromQuery = new URLSearchParams(window.location.search).get('token');
  return String(fromHash || fromQuery || '').trim();
}

// A venue sign-up's link carries venue=1, so a device that never saw the sign-up
// still opens on the venue sign-in.
export function readVenueFlag() {
  if (typeof window === 'undefined') return false;
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('venue');
  const fromQuery = new URLSearchParams(window.location.search).get('venue');
  return (fromHash || fromQuery) === '1';
}

// A replace, not an assign: Back from the result must not land on a page whose
// token has already been spent.
function landOn(outcome, forVenue) {
  // The flag is for a browser with no session, where it opens the venue sign-in. A browser that
  // is signed in may hold a different account, which stays in the mode it is in.
  const venue = forVenue && !isLoggedIn();
  window.location.replace(`/?email_verified=${outcome}${venue ? '&venue=true' : ''}`);
}

// A stored session the server no longer takes is no session. Asking for the account clears
// one, so a venue link opened over it still lands on the venue sign-in.
async function landAfterAnswer(outcome, forVenue) {
  if (forVenue && isLoggedIn()) {
    try { await request('/api/auth/me'); } catch { /* a dead session is gone from storage by now */ }
  }
  landOn(outcome, forVenue);
}

const VerifyEmailPage = () => {
  // Captured once, at mount, BEFORE the address bar is cleaned below.
  const [token] = useState(readVerifyToken);
  const [forVenue] = useState(readVenueFlag);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { document.title = 'Confirm your email | Flock'; }, []);

  // Take the credential out of the address bar: out of history, out of any
  // screenshot of this page, and out of the URL analytics would report.
  useEffect(() => {
    if (window.location.hash || window.location.search) {
      window.history.replaceState({}, '', VERIFY_PATH);
    }
  }, []);

  // A link a mail app cut in half cannot be confirmed by pressing anything, so
  // it goes straight to the answer the button would have got.
  useEffect(() => {
    if (!TOKEN_RE.test(token)) landOn('invalid', forVenue);
  }, [token, forVenue]);

  const confirm = async () => {
    setError('');
    setSending(true);
    try {
      await request('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
    } catch (err) {
      // A 400 is the server's verdict on the link, and it names which one.
      if (err && err.status === 400) {
        await landAfterAnswer(err.data && err.data.reason === 'expired' ? 'expired' : 'invalid', forVenue);
        return;
      }
      // Anything else is the wire, not the link. Stay, so pressing the button
      // again is the whole fix.
      setError(userMessage(err, 'Flock could not be reached. Try again in a moment.'));
      setSending(false);
      return;
    }
    await landAfterAnswer('1', forVenue);
  };

  return (
    <AuthShell
      hero={(
        <>
          <img className="auth-mark" src="/logo192.png" alt="" aria-hidden="true" />
          <h1 className="auth-h1">Confirm your email</h1>
        </>
      )}
      /* In the actions bar, where every auth screen keeps its one filled
         button; the error stays in the sheet above it. */
      actions={(
        <button type="button" className="auth-primary" onClick={confirm} disabled={sending}>
          {sending ? 'Confirming…' : 'Confirm my email'}
        </button>
      )}
    >
      {/* The one line kept: somebody who never signed up must not press the
          button, because pressing it is what confirms a squatted address. */}
      <p className="auth-sub" style={{ margin: '0 0 20px', maxWidth: 'none' }}>
        If you did not sign up for Flock, close this page and nothing will happen.
      </p>
      <AuthError>{error}</AuthError>
    </AuthShell>
  );
};

export default VerifyEmailPage;
