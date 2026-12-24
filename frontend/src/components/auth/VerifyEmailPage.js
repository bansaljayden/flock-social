import React, { useEffect, useState } from 'react';
import request, { isLoggedIn, userMessage } from '../../services/api';
import AuthShell, { AuthError } from './AuthShell';

export const VERIFY_PATH = '/verify-email';

const TOKEN_RE = /^[0-9a-f]{32}\.[A-Za-z0-9_-]{20,128}$/;

export function readVerifyToken() {
  if (typeof window === 'undefined') return '';
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token');
  const fromQuery = new URLSearchParams(window.location.search).get('token');
  return String(fromHash || fromQuery || '').trim();
}

// So a device that never saw the sign-up still opens on the venue sign-in.
export function readVenueFlag() {
  if (typeof window === 'undefined') return false;
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('venue');
  const fromQuery = new URLSearchParams(window.location.search).get('venue');
  return (fromHash || fromQuery) === '1';
}

// A replace: Back must not land on a page whose token is spent.
function landOn(outcome, forVenue) {
  // Only with no session: a signed-in browser may hold a different account.
  const venue = forVenue && !isLoggedIn();
  window.location.replace(`/?email_verified=${outcome}${venue ? '&venue=true' : ''}`);
}

// Asking for the account clears a session the server no longer takes.
async function landAfterAnswer(outcome, forVenue) {
  if (forVenue && isLoggedIn()) {
    try { await request('/api/auth/me'); } catch { /* a dead session is gone from storage by now */ }
  }
  landOn(outcome, forVenue);
}

const VerifyEmailPage = () => {
  // Captured at mount, BEFORE the address bar is cleaned below.
  const [token] = useState(readVerifyToken);
  const [forVenue] = useState(readVenueFlag);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { document.title = 'Confirm your email | Flock'; }, []);

  // Out of history, screenshots and the URL analytics would report.
  useEffect(() => {
    if (window.location.hash || window.location.search) {
      window.history.replaceState({}, '', VERIFY_PATH);
    }
  }, []);

  // A link a mail app cut in half goes straight to its answer.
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
      // A 400 is the server's verdict on the link.
      if (err && err.status === 400) {
        await landAfterAnswer(err.data && err.data.reason === 'expired' ? 'expired' : 'invalid', forVenue);
        return;
      }
      // The wire, not the link: pressing again is the whole fix.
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
      actions={(
        <button type="button" className="auth-primary" onClick={confirm} disabled={sending}>
          {sending ? 'Confirming…' : 'Confirm my email'}
        </button>
      )}
    >
      {/* Somebody who never signed up must not press the button: it would confirm a squatted
          address. */}
      <p className="auth-sub" style={{ margin: '0 0 20px', maxWidth: 'none' }}>
        If you did not sign up for Flock, close this page and nothing will happen.
      </p>
      <AuthError>{error}</AuthError>
    </AuthShell>
  );
};

export default VerifyEmailPage;
