import React, { useState } from 'react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import AppleSignInButton, { isAppleSignInAvailable } from './AppleSignInButton';
import useGoogleAuth, { isGoogleSignInAvailable } from './useGoogleAuth';
import { GoogleG } from './AuthShell';

/**
 * "Confirm it's you" for an Apple or Google account, inside the dialog that asked,
 * instead of "log out, sign back in, then come straight here".
 *
 * The button titles are the providers' own ("Continue with Apple", "Continue
 * with Google"). Apple's guidelines name the titles a Sign in with Apple button
 * may carry, and a custom verb is not one of them; the sentence above the
 * button says why it is there.
 */

const GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || '';

export const PROVIDER_NAMES = { apple: 'Apple', google: 'Google' };

export const canReconfirmHere = (provider) => {
  if (provider === 'apple') return isAppleSignInAvailable();
  if (provider === 'google') return Boolean(isGoogleSignInAvailable());
  return false;
};

// The auth screens' provider button, restated inline because its stylesheet
// is injected by AuthShell, which is not mounted inside the app.
const PROVIDER_BUTTON = {
  width: '100%', minHeight: '48px',
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
  border: '1px solid #747775', borderRadius: 'var(--r-md)',
  background: '#ffffff', color: '#1f1f1f',
  fontSize: 'var(--t-body)', fontWeight: '500', fontFamily: 'inherit',
  cursor: 'pointer',
};

function GoogleButton({ onUser, onFailure }) {
  const [busy, setBusy] = useState(false);
  const start = useGoogleAuth({ onSuccess: onUser, onError: onFailure, setBusy, reconfirm: true });
  return (
    <button type="button" className="hit44" onClick={() => start()} disabled={busy} style={{ ...PROVIDER_BUTTON, opacity: busy ? 0.6 : 1, cursor: busy ? 'progress' : 'pointer' }}>
      <GoogleG /> {busy ? 'Checking…' : 'Continue with Google'}
    </button>
  );
}

export default function OAuthReconfirm({ provider, expectedUserId, onConfirmed, onOtherAccount }) {
  const [error, setError] = useState('');
  const name = PROVIDER_NAMES[provider] || 'your sign-in';

  const onUser = (user) => {
    if (user && user.id != null && String(user.id) === String(expectedUserId)) {
      setError('');
      onConfirmed?.();
      return;
    }
    onOtherAccount?.();
  };

  const onFailure = (message, err) => {
    if (err?.data?.noAccount || err?.data?.needsDob) {
      setError(`That ${name} account is not the one this Flock account uses. Try again with the one you sign in with.`);
      return;
    }
    setError(message || `${name} did not confirm it. Try again.`);
  };

  return (
    <div style={{ marginTop: '10px' }}>
      {provider === 'apple' && (
        <AppleSignInButton
          onSuccess={onUser}
          onError={onFailure}
          className="hit44"
          style={PROVIDER_BUTTON}
          reconfirm
        />
      )}
      {provider === 'google' && (GOOGLE_CLIENT_ID ? (
        <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
          <GoogleButton onUser={onUser} onFailure={onFailure} />
        </GoogleOAuthProvider>
      ) : (
        // No id in this build: no provider and no Google script (useGoogleAuth
        // does not start the library without one), so the button says so.
        <GoogleButton onUser={onUser} onFailure={onFailure} />
      ))}
      {error && (
        <p role="alert" style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#EF4444', margin: '8px 0 0', lineHeight: 1.4 }}>{error}</p>
      )}
    </div>
  );
}
