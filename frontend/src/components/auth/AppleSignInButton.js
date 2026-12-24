import React, { useEffect, useState } from 'react';
import { appleLogin, getAppleNonce, userMessage } from '../../services/api';

// Sign in with Apple, posted to /api/auth/apple.

const isNativeIos = () =>
  typeof window !== 'undefined' &&
  window.Capacitor?.isNativePlatform?.() &&
  window.Capacitor?.getPlatform?.() === 'ios';

// Apple opens the popup only for the return URLs registered on this Services ID:
// /auth/apple/callback on the apex and on www.
export const APPLE_WEB_CLIENT_ID = 'com.flockcorp.flock.web';
export const APPLE_JS_SRC = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';
export const APPLE_WEB_HOSTS = ['flockcorp.com', 'www.flockcorp.com'];
export const appleWebRedirectURI = (host) => `https://${host}/auth/apple/callback`;

const appleWebHost = () => {
  if (typeof window === 'undefined' || isNativeIos()) return null;
  const host = String(window.location?.hostname || '').toLowerCase();
  return APPLE_WEB_HOSTS.includes(host) ? host : null;
};

export const isAppleSignInAvailable = () => Boolean(isNativeIos() || appleWebHost());

// Each one names the fix.
const APPLE_WEB_LOAD_FAILED = "Apple sign-in didn't load. Check your connection, then tap Continue with Apple again.";
const APPLE_WEB_DID_NOT_OPEN = "Apple's sign-in window didn't open. If your browser blocked it, allow pop-ups for this site, then tap Continue with Apple again.";
const APPLE_WEB_NOT_FINISHED = "Apple sign-in didn't finish. Tap Continue with Apple again.";

// Marked so userMessage (services/api.js) lets them through to the screen.
const webError = (message) => Object.assign(new Error(message), { userFacing: true });

const APPLE_DID_NOT_FINISH = "Apple sign-in didn't finish. Try again, or use email.";
const APPLE_RECONFIRM_DID_NOT_FINISH = "Apple sign-in didn't finish. Try again.";

const APPLE_NO_ICLOUD = "Apple sign-in didn't finish. Make sure you're signed in to iCloud in Settings, or use email.";
const APPLE_RECONFIRM_NO_ICLOUD = "Apple sign-in didn't finish. Make sure you're signed in to iCloud in Settings, then try again.";
const isAppleError1000 = (err) => /error 1000\b/.test(String(err?.message || ''));

const didNotFinishLine = (err, reconfirm) => {
  if (isAppleError1000(err)) return reconfirm ? APPLE_RECONFIRM_NO_ICLOUD : APPLE_NO_ICLOUD;
  return reconfirm ? APPLE_RECONFIRM_DID_NOT_FINISH : APPLE_DID_NOT_FINISH;
};

// Apple delivers the name once per Apple ID, on the first sheet that completes, and never again.
let lastDelivered = null;

// The website's nonce is spent only by a sign-in that completes, so it comes back with them.
export const APPLE_CODE_LIFETIME_MS = 5 * 60 * 1000;

export class AppleResumeExpiredError extends Error {
  constructor() {
    super('Apple sign-in timed out');
    this.name = 'AppleResumeExpiredError';
    this.expired = true;
  }
}

const APPLE_WEB_DISMISSALS = ['popup_closed_by_user', 'user_cancelled_authorize', 'user_trigger_new_signin_flow'];
const isCancelled = (err) => APPLE_WEB_DISMISSALS.includes(err?.error)
  || /cancel|1001/i.test(String(err?.message || err));

// Apple's JS rejects with { error: '<code>' } and no message.
const failureMessage = (err, fallback) => {
  if (err && !err.message && err.error) return APPLE_WEB_DID_NOT_OPEN;
  return userMessage(err, fallback);
};

const openNativeSheet = async () => {
  const { SignInWithApple } = await import('@capacitor-community/apple-sign-in');
  const result = await SignInWithApple.authorize({
    clientId: 'com.flockcorp.flock',
    redirectURI: 'https://api.flockcorp.com/api/auth/apple',
    scopes: 'email name',
  });
  const r = result?.response;
  if (!r?.identityToken) throw new Error('Apple sign-in was cancelled');
  // Only on the first-ever authorization for the Apple ID.
  const delivered = (r.givenName || r.familyName)
    ? { givenName: r.givenName || '', familyName: r.familyName || '' }
    : undefined;
  if (delivered) lastDelivered = r.user ? { user: r.user, fullName: delivered } : null;
  const remembered = lastDelivered && r.user && lastDelivered.user === r.user
    ? lastDelivered.fullName
    : undefined;
  return { identityToken: r.identityToken, fullName: delivered || remembered, authorizationCode: r.authorizationCode };
};

// Fetched once per page and only on the two hosts above.
let appleJsLoading = null;
const loadAppleJs = () => {
  if (window.AppleID?.auth) return Promise.resolve(window.AppleID);
  if (!appleJsLoading) {
    appleJsLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = APPLE_JS_SRC;
      script.async = true;
      script.onload = () => (window.AppleID?.auth ? resolve(window.AppleID) : reject(webError(APPLE_WEB_LOAD_FAILED)));
      script.onerror = () => { script.remove(); reject(webError(APPLE_WEB_LOAD_FAILED)); };
      document.head.appendChild(script);
    });
    appleJsLoading.catch(() => { appleJsLoading = null; });
  }
  return appleJsLoading;
};

// A website token without a server-issued nonce is refused, so a token lifted from elsewhere cannot
// be used here. Fetched when the person reaches for the button, not on page load: the route allows
// ten a minute per address, and a school shares one. The server keeps one ten minutes.
const NONCE_FRESH_MS = 9 * 60 * 1000;
let heldNonce = null; // { value, at }
let nonceFetching = null;

const freshNonce = () => (heldNonce && Date.now() - heldNonce.at < NONCE_FRESH_MS ? heldNonce : null);

const fetchNonce = () => {
  if (!nonceFetching) {
    nonceFetching = getAppleNonce()
      .then((data) => {
        if (!data?.nonce) throw webError(APPLE_WEB_NOT_FINISHED);
        heldNonce = { value: data.nonce, at: Date.now() };
        return heldNonce;
      })
      .finally(() => { nonceFetching = null; });
  }
  return nonceFetching;
};

export const warmAppleWeb = () => {
  if (!appleWebHost()) return;
  loadAppleJs().catch(() => {});
  if (!freshNonce()) fetchNonce().catch(() => {});
};

const randomState = () => {
  const bytes = new Uint8Array(16);
  if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

// Read off the identity token, so the website keeps the app's one-delivery name rule.
const appleSubOf = (idToken) => {
  try {
    const part = String(idToken).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
    return JSON.parse(window.atob(padded)).sub || null;
  } catch {
    return null;
  }
};

const openWebAppleSheet = async () => {
  const host = appleWebHost();
  if (!host) throw new Error('Sign in with Apple is not available on this page.');
  let AppleID = window.AppleID?.auth ? window.AppleID : null;
  let nonce = freshNonce();
  if (!AppleID || !nonce) {
    [AppleID, nonce] = await Promise.all([loadAppleJs(), nonce || fetchNonce()]);
  }
  // This popup has the nonce now.
  heldNonce = null;
  const state = randomState();
  let response;
  try {
    AppleID.auth.init({
      clientId: APPLE_WEB_CLIENT_ID,
      scope: 'name email',
      redirectURI: appleWebRedirectURI(host),
      state,
      nonce: nonce.value,
      usePopup: true,
    });
    response = await AppleID.auth.signIn();
  } catch (err) {
    // The nonce was never used, so it stays for the next tap unless a newer one is waiting.
    if (!heldNonce) heldNonce = nonce;
    throw err;
  }
  const auth = response?.authorization || {};
  // The state has to come back with Apple's answer.
  if (!auth.id_token || auth.state !== state) throw webError(APPLE_WEB_NOT_FINISHED);
  const n = response.user?.name;
  const delivered = (n?.firstName || n?.lastName)
    ? { givenName: n.firstName || '', familyName: n.lastName || '' }
    : undefined;
  const user = appleSubOf(auth.id_token);
  if (delivered) lastDelivered = user ? { user, fullName: delivered } : null;
  const remembered = lastDelivered && user && lastDelivered.user === user
    ? lastDelivered.fullName
    : undefined;
  return {
    identityToken: auth.id_token,
    fullName: delivered || remembered,
    authorizationCode: auth.code,
    nonce: nonce.value,
  };
};

const openAppleSheet = () => (isNativeIos() ? openNativeSheet() : openWebAppleSheet());

// Only when there is something to send.
const loginOpts = (held, extra) => {
  const opts = { ...extra, ...(held?.nonce ? { nonce: held.nonce } : {}) };
  return Object.keys(opts).length ? [opts] : [];
};

const isYearAsk = (err) => Boolean(err?.data?.needsDob && err.data.dobGranularity === 'year');

// One use, memory only; past the code's few minutes this opens Apple's sheet itself.
const makeResume = (first, intent, since = Date.now()) => {
  let held = first;
  let heldAt = since;
  let used = false;
  return async (dob, dobGranularity) => {
    // One use: the server would refuse a spent credential anyway.
    if (used) throw new AppleResumeExpiredError();
    if (Date.now() - heldAt > APPLE_CODE_LIFETIME_MS) {
      try {
        held = await openAppleSheet();
      } catch (err) {
        if (isCancelled(err)) throw Object.assign(new Error('Apple sign-in was cancelled'), { cancelled: true });
        used = true;
        throw err;
      }
      heldAt = Date.now();
    }
    used = true;
    let data;
    try {
      data = await appleLogin(held.identityToken, held.fullName, held.authorizationCode, dob,
        ...loginOpts(held, {
          ...(dobGranularity ? { dobGranularity } : {}),
          ...(intent ? { intent } : {}),
        }));
    } catch (err) {
      // Kept only when the request provably never reached Flock.
      if (err?.isOffline || err?.isCaptivePortal) used = false;
      else if (isYearAsk(err)) err.resume = makeResume(held, intent, heldAt);
      throw err;
    }
    // Forget the name, as after a first-tap success.
    lastDelivered = null;
    return data;
  };
};

// `dob` is for account CREATION: the server requires a date of birth for new accounts.
const AppleSignInButton = ({ onSuccess, onError, dob, dobGranularity, beforeAuthorize, className = 'auth-provider', style, reconfirm, intent }) => {
  const [busy, setBusy] = useState(false);
  const onWebsite = !isNativeIos() && Boolean(appleWebHost());

  // Apple's CDN, so it costs the sign-in meter nothing; the nonce waits for intent.
  useEffect(() => {
    if (onWebsite) loadAppleJs().catch(() => {});
  }, [onWebsite]);

  if (!isAppleSignInAvailable()) return null;

  const handleClick = async () => {
    if (busy) return;
    if (beforeAuthorize && beforeAuthorize() === false) return;
    setBusy(true);
    let held = null;
    try {
      // Called before anything is awaited, so the popup opens inside this tap.
      held = await openAppleSheet();
      const data = await appleLogin(held.identityToken, held.fullName, held.authorizationCode, dob,
        ...loginOpts(held, {
          ...(dobGranularity ? { dobGranularity } : {}),
          ...(reconfirm ? { reconfirm: true } : {}),
          ...(intent ? { intent } : {}),
        }));
      // The account carries the name now, and nothing else on this device should receive it.
      lastDelivered = null;
      onSuccess?.(data.user);
    } catch (err) {
      // User-cancelled flows stay quiet.
      let resume;
      if (held && isYearAsk(err)) resume = makeResume(held, intent);
      else if (held && intent === 'signin' && err?.data?.noAccount && err.data.canCreate) resume = makeResume(held, 'create');
      held = null;
      if (resume && onWebsite) fetchNonce().catch(() => {});
      if (isCancelled(err)) return;
      // Only for a real failure, so a dismissed sheet is not logged as one.
      onError?.(failureMessage(err, didNotFinishLine(err, reconfirm)), err, resume);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={className}
      onClick={handleClick}
      onPointerEnter={onWebsite ? warmAppleWeb : undefined}
      onPointerDown={onWebsite ? warmAppleWeb : undefined}
      onTouchStart={onWebsite ? warmAppleWeb : undefined}
      onFocus={onWebsite ? warmAppleWeb : undefined}
      disabled={busy}
      style={{ ...style, color: '#000000' }}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ marginTop: '-2px' }}>
        <path d="M17.05 12.54c-.02-2.2 1.8-3.26 1.88-3.31-1.02-1.5-2.62-1.7-3.19-1.72-1.36-.14-2.65.8-3.34.8-.69 0-1.75-.78-2.87-.76-1.48.02-2.84.86-3.6 2.18-1.53 2.66-.39 6.6 1.1 8.76.73 1.06 1.6 2.24 2.74 2.2 1.1-.05 1.52-.71 2.85-.71 1.33 0 1.7.71 2.87.69 1.18-.02 1.93-1.07 2.65-2.13.84-1.22 1.18-2.4 1.2-2.46-.03-.01-2.28-.88-2.3-3.48zM14.9 5.6c.6-.74 1.01-1.76.9-2.78-.87.04-1.93.58-2.56 1.31-.56.65-1.05 1.69-.92 2.68.97.08 1.97-.49 2.58-1.21z" />
      </svg>
      {busy ? 'Signing in…' : 'Continue with Apple'}
    </button>
  );
};

export default AppleSignInButton;

// Tests only: module state is per page in the browser.
export const __resetAppleWebForTests = () => {
  lastDelivered = null;
  appleJsLoading = null;
  heldNonce = null;
  nonceFetching = null;
};
