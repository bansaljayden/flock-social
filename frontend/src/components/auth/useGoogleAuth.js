import { useRef } from 'react';
import { useGoogleLogin } from '@react-oauth/google';
import { googleLogin, googleLoginWithToken, userMessage } from '../../services/api';
import { inAppBrowser } from '../../lib/inAppBrowser';

export const isNativeIos = () =>
  typeof window !== 'undefined' &&
  window.Capacitor?.isNativePlatform?.() &&
  window.Capacitor?.getPlatform?.() === 'ios';

const iosClientId = () => process.env.REACT_APP_GOOGLE_IOS_CLIENT_ID || '';
const serverClientId = () => process.env.REACT_APP_GOOGLE_CLIENT_ID || '';

// Inlined at build time, so the hook order never changes between renders.
export const WEB_GOOGLE_CONFIGURED = Boolean(process.env.REACT_APP_GOOGLE_CLIENT_ID);
const useWebGoogleLogin = WEB_GOOGLE_CONFIGURED ? useGoogleLogin : () => null;

export const isGoogleSignInAvailable = () =>
  (isNativeIos() ? Boolean(iosClientId() && serverClientId()) : true);

let initKey = null;
let initPromise = null;

async function nativeGoogleIdToken() {
  const { SocialLogin } = await import('@capgo/capacitor-social-login');
  const key = `${iosClientId()}|${serverClientId()}`;
  if (initKey !== key) {
    initKey = key;
    initPromise = SocialLogin.initialize({
      google: {
        iOSClientId: iosClientId(),
        // The web client id: the audience the server checks.
        iOSServerClientId: serverClientId(),
        // 'offline' would return only a serverAuthCode, which our backend does not take.
        mode: 'online',
      },
    }).catch((err) => {
      initKey = null;
      throw err;
    });
  }
  await initPromise;
  // Skips the restore, so Google's sheet shows and mints a new token.
  const res = await SocialLogin.login({ provider: 'google', options: { forcePrompt: true } });
  const idToken = res?.result?.idToken;
  if (!idToken) throw new Error('Google sign-in did not return a token');
  return idToken;
}

const isCancellation = (err) =>
  err?.code === 'USER_CANCELLED' || /cancel/i.test(String(err?.message || ''));

// When it is not the server's own sentence.
const didNotFinish = (reconfirm) => (reconfirm
  ? "Google sign-in didn't finish. Try again."
  : "Google sign-in didn't finish. Try again, or use email.");

export const GOOGLE_WEB_LOAD_FAILED = "Google sign-in didn't load. Check your connection, then tap Continue with Google again.";
export const GOOGLE_WEB_DID_NOT_OPEN = "Google's sign-in window didn't open. If your browser blocked it, allow pop-ups for this site, then tap Continue with Google again.";
export const googleBlockedInside = (app, reconfirm) => `Google doesn't allow sign-in inside ${app}. ${reconfirm
  ? 'Open this page in your browser to use it.'
  : 'Use your email here, or open this page in your browser.'}`;
const webGoogleReady = () => typeof window !== 'undefined' && Boolean(window.google?.accounts?.oauth2);

// A new Google account with no birth year is answered 403 {needsDob, dobGranularity:'year'}.
export const GOOGLE_RESUME_LIFETIME_MS = 5 * 60 * 1000;

const isYearAsk = (err) => Boolean(err?.data?.needsDob && err.data.dobGranularity === 'year');

const makeResume = (first, reopen, intent, since = Date.now()) => {
  let post = first;
  let heldAt = since;
  let used = false;
  return async (dob, dobGranularity) => {
    if (used) throw Object.assign(new Error('Google sign-in timed out'), { expired: true });
    if (Date.now() - heldAt > GOOGLE_RESUME_LIFETIME_MS) {
      if (!reopen) {
        used = true;
        throw Object.assign(new Error('Google sign-in timed out'), { expired: true });
      }
      try {
        post = await reopen();
      } catch (err) {
        // Nothing was sent, so the handle stays good.
        if (isCancellation(err)) throw Object.assign(new Error('Google sign-in was cancelled'), { cancelled: true });
        used = true;
        throw err;
      }
      heldAt = Date.now();
    }
    used = true;
    try {
      return await post(dob, dobGranularity, intent);
    } catch (err) {
      // Kept only when the request provably never reached Flock.
      if (err?.isOffline || err?.isCaptivePortal) used = false;
      else if (isYearAsk(err)) err.resume = makeResume(post, reopen, intent, heldAt);
      throw err;
    }
  };
};

// Only the sign-in screen's own tap, with the server saying an account may be made.
const isCreatableNoAccount = (err, intent) => intent === 'signin'
  && Boolean(err?.data?.noAccount && err.data.canCreate);

// A real change of mind is quick; reading a refusal and closing it is not.
export const GOOGLE_SLOW_DISMISS_MS = 3000;
export const GOOGLE_BLOCKED_HINT = "Google didn't let you in? School accounts are often blocked. Use Apple, email, or a personal Google account.";

const granularityArg = (dobGranularity) => (dobGranularity ? [{ dobGranularity }] : []);

/** onError is called with (message, error, resume?). */
export default function useGoogleAuth({ onSuccess, onError, setBusy, reconfirm, intent, onSlowDismiss }) {
  const handlers = useRef({});
  handlers.current = { onSuccess, onError, setBusy, reconfirm, onSlowDismiss };
  // Set at the tap: the web popup answers long after the render that started it.
  const intentRef = useRef(undefined);

  // Set at the tap, for the same reason.
  const dobRef = useRef(undefined);
  // 'year' when dobRef is derived from a birth year, so the server can refuse to write it onto an
  // existing row.
  const dobGranularityRef = useRef(undefined);
  const runningRef = useRef(false);

  const loginOpts = (dobGranularity, postIntent) => {
    const opts = {
      ...granularityArg(dobGranularity)[0],
      ...(handlers.current.reconfirm ? { reconfirm: true } : {}),
      ...(postIntent ? { intent: postIntent } : {}),
    };
    return Object.keys(opts).length ? [opts] : [];
  };

  const exchange = async (post, reopen) => {
    const { onSuccess: ok, onError: fail, setBusy: busy } = handlers.current;
    const tapIntent = intentRef.current;
    busy?.(true);
    try {
      const data = await post(dobRef.current, dobGranularityRef.current, tapIntent);
      ok?.(data.user);
    } catch (err) {
      const message = userMessage(err, didNotFinish(handlers.current.reconfirm));
      if (isYearAsk(err)) fail?.(message, err, makeResume(post, reopen, tapIntent));
      else if (isCreatableNoAccount(err, tapIntent)) fail?.(message, err, makeResume(post, reopen, 'create'));
      else fail?.(message, err);
    } finally {
      busy?.(false);
    }
  };

  // For the tap and for a held sign-in's new sheet.
  const nativePost = (idToken) => (dob, dobGranularity, postIntent) => googleLogin(idToken, dob,
    ...loginOpts(dobGranularity, postIntent));

  const reopenNative = async () => {
    if (runningRef.current) throw Object.assign(new Error('Google sign-in was cancelled'), { code: 'USER_CANCELLED' });
    runningRef.current = true;
    try {
      return nativePost(await nativeGoogleIdToken());
    } finally {
      runningRef.current = false;
    }
  };

  const startWebGoogle = useWebGoogleLogin({
    onSuccess: (tokenResponse) =>
      exchange((dob, dobGranularity, postIntent) => googleLoginWithToken(tokenResponse.access_token, dob,
        ...loginOpts(dobGranularity, postIntent))),
    // An OAuth error code is a detail for the console.
    onError: (response) => {
      console.warn('[flock] Google sign-in did not finish:', response?.error || response);
      handlers.current.onError?.(didNotFinish(handlers.current.reconfirm));
    },
    // The popup was blocked, or the person closed it.
    onNonOAuthError: (problem) => {
      if (problem?.type === 'popup_closed') return;
      console.warn('[flock] Google sign-in window:', problem?.type || problem);
      handlers.current.onError?.(problem?.type === 'popup_failed_to_open'
        ? GOOGLE_WEB_DID_NOT_OPEN
        : didNotFinish(handlers.current.reconfirm));
    },
  });
  const startWeb = startWebGoogle || (() => handlers.current.onError?.('Google sign-in is not set up in this build.'));

  return (options) => {
    dobRef.current = options?.dob || undefined;
    dobGranularityRef.current = options?.dobGranularity || undefined;
    intentRef.current = options?.intent || intent || undefined;

    if (!isNativeIos()) {
      const app = inAppBrowser();
      if (app) {
        handlers.current.onError?.(googleBlockedInside(app, handlers.current.reconfirm));
        return;
      }
      if (startWebGoogle && !webGoogleReady()) {
        handlers.current.onError?.(GOOGLE_WEB_LOAD_FAILED);
        return;
      }
      startWeb();
      return;
    }

    (async () => {
      // The native sheet is a separate window, so a second tap can land under it.
      if (runningRef.current) return;
      runningRef.current = true;
      const { onError: fail, setBusy: busy } = handlers.current;
      try {
        let idToken;
        busy?.(true);
        const openedAt = Date.now();
        try {
          idToken = await nativeGoogleIdToken();
        } catch (err) {
          // A dismissed sheet is not a failure to report.
          if (isCancellation(err)) {
            if (Date.now() - openedAt > GOOGLE_SLOW_DISMISS_MS) handlers.current.onSlowDismiss?.();
          } else {
            fail?.(userMessage(err, didNotFinish(handlers.current.reconfirm)), err);
          }
          return;
        } finally {
          busy?.(false);
        }
        await exchange(nativePost(idToken), reopenNative);
      } finally {
        runningRef.current = false;
      }
    })();
  };
}
