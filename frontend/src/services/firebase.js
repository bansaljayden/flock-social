// Nothing the SDK does can happen before the OS has already said yes or the user has just
// tapped an Enable button, so none of it belongs in first paint.
import { registerDeviceToken, unregisterDeviceToken, unregisterAllTokens, getToken as getAuthToken, handOverPushTokenForSignOut } from './api';
// Which sign-in that token belongs to, so a renewal is not a new session. See
// readSessionKey below.
import { signInKey } from '../lib/sessionIdentity';
import { withinWindow } from '../lib/withinWindow';
import { startPushNavigation, handleNotificationData, clearPendingNavigation } from './pushNavigation';
// The socket needs to know which device it is speaking for, so the backend can
// suppress a push on THIS device without silencing the account. The token is
// pushed to it from here rather than read from localStorage over there, for the
// same reason the auth token is read through api.js above: this module owns
// PUSH_TOKEN_KEY, and a second reader of a key nobody renames in step is how a
// rename silently unsubscribes everybody. services/socket.js carries the whole
// explanation of what the server does with it.
import { setDevicePushToken } from './socket';

const firebaseConfig = {
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY,
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID,
  messagingSenderId: process.env.REACT_APP_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.REACT_APP_FIREBASE_APP_ID,
};

// Persisted so a logout in a page load that never re-registered still knows which token
// belongs to THIS device.
const PUSH_TOKEN_KEY = 'flock_push_token';

let messaging = null;
let swRegistration = null;
// The FCM token this device is currently registered with, so logout can
// unregister exactly this device instead of every device on the account.
let currentPushToken = null;

// Web foreground listeners that are waiting for this device to have push at
// all. See onForegroundMessage for why they wait.
const pendingForegroundAttaches = new Set();

function flushForegroundAttaches() {
  for (const attach of [...pendingForegroundAttaches]) {
    pendingForegroundAttaches.delete(attach);
    attach();
  }
}

function rememberPushToken(token) {
  currentPushToken = token;
  // A token exists, so this device has permission and a foreground listener
  // can finally do something. Anything that was holding off attaches now.
  if (token) flushForegroundAttaches();
  try {
    if (token) localStorage.setItem(PUSH_TOKEN_KEY, token);
    else localStorage.removeItem(PUSH_TOKEN_KEY);
  } catch (err) { /* private mode */ }
  // Every path that changes this device's identity goes through here: first registration,
  // a rotated token from the tokenReceived listener, and logout clearing it.
  try { setDevicePushToken(token); } catch (err) { /* socket not up yet */ }
  // And the one place the notification row has to hear from.
  try { window.dispatchEvent(new CustomEvent('flock-push-token-changed')); } catch (err) { /* no window */ }
}

function knownPushToken() {
  if (currentPushToken) return currentPushToken;
  try { return localStorage.getItem(PUSH_TOKEN_KEY); } catch (err) { return null; }
}

// All three need the network.
const TOKEN_DELETE_OWED_KEY = 'flock_push_token_delete_owed';

function markTokenDeleteOwed(owed) {
  try {
    if (owed) localStorage.setItem(TOKEN_DELETE_OWED_KEY, '1');
    else localStorage.removeItem(TOKEN_DELETE_OWED_KEY);
  } catch (err) { /* private mode */ }
}

function tokenDeleteOwed() {
  try { return localStorage.getItem(TOKEN_DELETE_OWED_KEY) === '1'; } catch (err) { return false; }
}

// Whether there is a Firebase project to register a token with at all.
function hasFirebaseConfig() {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);
}

// One in-flight download, shared by every caller.
let sdkPromise = null;

function loadMessagingSdk() {
  if (!sdkPromise) {
    sdkPromise = Promise.all([
      import('firebase/app'),
      import('firebase/messaging'),
    ]).catch((err) => {
      // A failed chunk fetch must not poison the module for the rest of the page load.
      sdkPromise = null;
      throw err;
    });
  }
  return sdkPromise;
}

async function getFirebaseMessaging() {
  if (messaging) return messaging;

  // Don't initialize if config is missing
  if (!hasFirebaseConfig()) {
    return null;
  }

  try {
    const [{ initializeApp }, { getMessaging }] = await loadMessagingSdk();
    const app = initializeApp(firebaseConfig);
    messaging = getMessaging(app);
    return messaging;
  } catch (err) {
    console.warn('[Firebase] Failed to initialize:', err.message);
    return null;
  }
}

// postMessage is kept purely to upgrade a worker registered by an older build.
function serviceWorkerUrl() {
  const params = new URLSearchParams();
  params.set('apiKey', firebaseConfig.apiKey || '');
  params.set('authDomain', firebaseConfig.authDomain || '');
  params.set('projectId', firebaseConfig.projectId || '');
  params.set('messagingSenderId', firebaseConfig.messagingSenderId || '');
  params.set('appId', firebaseConfig.appId || '');
  return `/firebase-messaging-sw.js?${params.toString()}`;
}

async function registerServiceWorker() {
  if (swRegistration) return swRegistration;
  if (!('serviceWorker' in navigator)) return null;
  if (!firebaseConfig.apiKey || !firebaseConfig.messagingSenderId) return null;

  try {
    swRegistration = await navigator.serviceWorker.register(serviceWorkerUrl());

    // Belt and braces for a worker installed by a build that predates the
    // query-string config.
    const post = (worker) => {
      if (worker) worker.postMessage({ type: 'FIREBASE_CONFIG', config: firebaseConfig });
    };
    post(swRegistration.active);
    navigator.serviceWorker.ready.then((reg) => post(reg.active)).catch(() => {});

    return swRegistration;
  } catch (err) {
    console.warn('[Firebase] Service worker registration failed:', err.message);
    return null;
  }
}

const isNativeApp = () =>
  typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;

// This device's clock, as an IANA zone name.
function deviceTimezone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.length > 0 && zone.length <= 64 ? zone : undefined;
  } catch (err) {
    return undefined;
  }
}

// How long the phone gets to answer a question that draws nothing.
export const PERMISSION_WINDOW_MS = 5000;
export const TOKEN_WINDOW_MS = 30000;

// Web Notification/service-worker APIs don't exist in the WKWebView — this branch
// replaces them entirely on device.
async function completeNativeRegistration(FirebaseMessaging) {
  followPhoneToken(FirebaseMessaging);
  const session = readSessionKey();
  const changesBefore = tokenChanges;
  const { token } = await withinWindow(FirebaseMessaging.getToken(), TOKEN_WINDOW_MS);
  if (!token) return null;
  phoneToken = token;
  const platform = window.Capacitor.getPlatform() === 'android' ? 'android' : 'ios';
  await registerDeviceToken(token, platform, deviceTimezone());
  // Another sign-in took over while this was out: its own registration settles it.
  if (readSessionKey() !== session) return null;
  // The phone's token changed while this was out. Ask again.
  if (tokenChanges !== changesBefore) return completeNativeRegistration(FirebaseMessaging);
  // Registered to the session signed in now, so no earlier sign-out still owes
  // this token's deletion (see TOKEN_DELETE_OWED_KEY).
  markTokenDeleteOwed(false);
  rememberPushToken(token);
  markSessionRegistered();
  localStorage.removeItem('flock_notif_denied');
  return token;
}

// Firebase names this phone's token at launch, when the first one is ready and whenever
// it changes. Without this the backend keeps a dead one until the next launch.
let tokenRotationSubscribed = false;
function followPhoneToken(FirebaseMessaging) {
  if (tokenRotationSubscribed) return;
  tokenRotationSubscribed = true;
  FirebaseMessaging.addListener('tokenReceived', (event) => {
    if (!event?.token || event.token === phoneToken) return;
    if (phoneToken) tokenChanges += 1;
    phoneToken = event.token;
    if (phoneToken !== knownPushToken()) rememberPushToken(null);
    startOver();
  }).catch(() => { tokenRotationSubscribed = false; });
}

// The asking half. Only ever reached from something the user just tapped.
async function requestNativePermission() {
  try {
    const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
    const perm = await FirebaseMessaging.requestPermissions();
    if (perm.receive !== 'granted') {
      localStorage.setItem('flock_notif_denied', 'true');
      return null;
    }
    return await completeNativeRegistration(FirebaseMessaging);
  } catch (err) {
    console.warn('[Push] Native registration failed:', err.message);
    return null;
  }
}

// checkPermissions, never requestPermissions: this reports what the OS already decided
// and draws nothing.
async function syncNativeRegistration() {
  try {
    const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
    const perm = await withinWindow(FirebaseMessaging.checkPermissions(), PERMISSION_WINDOW_MS);
    if (perm?.receive !== 'granted') return null;
    return await completeNativeRegistration(FirebaseMessaging);
  } catch (err) {
    console.warn('[Push] Native re-registration failed:', err.message);
    return null;
  }
}

// The registering half on web, for a browser that has already granted.
async function completeWebRegistration(m) {
  const vapidKey = process.env.REACT_APP_FIREBASE_VAPID_KEY;
  if (!vapidKey) {
    console.warn('[Firebase] VAPID key not set');
    return null;
  }

  // Register service worker for background notifications
  const sw = await registerServiceWorker();

  const tokenOptions = { vapidKey };
  if (sw) tokenOptions.serviceWorkerRegistration = sw;

  // Free: `m` only exists because getFirebaseMessaging awaited this same
  // promise, so it is already resolved by the time anything reaches here.
  const [, { getToken }] = await loadMessagingSdk();
  const session = readSessionKey();
  const changesBefore = tokenChanges;
  const token = await getToken(m, tokenOptions);
  if (token) {
    phoneToken = token;
    await registerDeviceToken(token, 'web', deviceTimezone());
    // As on the phone (completeNativeRegistration).
    if (readSessionKey() !== session) return null;
    if (tokenChanges !== changesBefore) return completeWebRegistration(m);
    rememberPushToken(token);
    markSessionRegistered();
    localStorage.removeItem('flock_notif_denied');
    return token;
  }
  return null;
}

// Nothing on a startup path may call it.
export async function requestNotificationPermission() {
  try {
    if (isNativeApp()) return await requestNativePermission();

    if (!hasFirebaseConfig()) return null;

    // Check if already denied. Don't ask again.
    if (Notification.permission === 'denied') {
      return null;
    }

    // START the SDK download and ask in the SAME synchronous turn.
    const loading = getFirebaseMessaging();

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      localStorage.setItem('flock_notif_denied', 'true');
      return null;
    }

    const m = await loading;
    if (!m) return null;

    return await completeWebRegistration(m);
  } catch (err) {
    console.warn('[Firebase] Token registration failed:', err.message);
    return null;
  }
}

// Register this device IF the OS has already said yes, and never ask if it has not.
export async function syncPushRegistration() {
  try {
    if (isNativeApp()) return await syncNativeRegistration();
    // Permission first, config second, SDK last.
    if (getNotificationStatus() !== 'granted') return null;
    if (!hasFirebaseConfig()) return null;
    const m = await getFirebaseMessaging();
    if (!m) return null;
    return await completeWebRegistration(m);
  } catch (err) {
    console.warn('[Firebase] Token registration failed:', err.message);
    return null;
  }
}

// What the OS actually thinks, asked without asking the user.
export async function readNotificationPermission() {
  if (!isNativeApp()) return getNotificationStatus();
  try {
    const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
    const perm = await withinWindow(FirebaseMessaging.checkPermissions(), PERMISSION_WINDOW_MS);
    if (perm?.receive === 'granted') {
      // Keeps the synchronous reader honest for the rest of the page load.
      localStorage.removeItem('flock_notif_denied');
      return 'granted';
    }
    if (perm?.receive === 'denied') {
      localStorage.setItem('flock_notif_denied', 'true');
      return 'denied';
    }
    return 'default';
  } catch (err) {
    return getNotificationStatus();
  }
}

// Registration is a property of the SESSION, not of one mount.
let handledSession = null;
let attempts = 0;
let syncInFlight = false;
const MAX_ATTEMPTS = 5;
// Counts a deletion that landed and a new token from Firebase, so a registration
// that was out meanwhile knows the token it sent may be dead.
let tokenChanges = 0;
// The token this device has, whether or not the server has answered for it yet.
let phoneToken = null;
// Starts the watcher's poll again once it has stopped (startPushSessionWatcher).
let resumePoll = () => {};

function readAuthToken() {
  try { return getAuthToken() || null; } catch (err) { return null; }
}

// signInKey (lib/sessionIdentity.js) names the account and the moment it signed in, which
// a renewal keeps and a sign-out, a new sign-in or an account switch does not.
function readSessionKey() {
  const token = readAuthToken();
  if (!token) return null;
  return signInKey(token) || token;
}

// Any successful registration settles this session, wherever it came from —
// the watcher, the mount effect, or the Enable button in settings.
function markSessionRegistered() {
  handledSession = readSessionKey();
  attempts = 0;
}

async function syncPushForSession() {
  const session = readSessionKey();

  if (!session) {
    // Signed out. Arm for whoever signs in next.
    handledSession = null;
    attempts = 0;
    return;
  }
  if (handledSession === session || syncInFlight) return;

  syncInFlight = true;
  try {
    // This line ran about two seconds after signup, over an empty home screen, and drew
    // the OS notification prompt there.
    const token = await syncPushRegistration();
    if (token) {
      handledSession = session;
      attempts = 0;
      return;
    }
    // No token, for one of two very different reasons.
    const status = await readNotificationPermission();
    attempts += 1;
    if (status !== 'granted' || attempts >= MAX_ATTEMPTS) {
      handledSession = session;
    }
  } catch (err) {
    attempts += 1;
    if (attempts >= MAX_ATTEMPTS) handledSession = session;
  } finally {
    syncInFlight = false;
  }
}

// Coming back to the tab or regaining connectivity re-arms it — but only when permission
// is already settled in our favour, so nobody is prompted twice.
let rearmInFlight = false;
async function rearmIfUnresolved() {
  if (currentPushToken || rearmInFlight) return;
  rearmInFlight = true;
  try {
    await rearmIfUnresolvedInner();
  } finally {
    rearmInFlight = false;
  }
}

async function rearmIfUnresolvedInner() {
  let status = getNotificationStatus();
  if (status === 'denied' && isNativeApp()) {
    // The sticky marker says denied, but the person may have turned notifications on in
    // Settings since.
    try { status = await readNotificationPermission(); } catch (_) { /* keep the marker's answer */ }
  }
  if (status === 'denied' || status === 'unsupported') return;
  startOver();
}

// Registers the session signed in now, with a full set of tries.
function startOver() {
  handledSession = null;
  attempts = 0;
  syncPushForSession();
  resumePoll();
}

// `sessionBefore` is the session that signed out, which its own sign-out must never
// register again.
function tokenDeletionLanded(sessionBefore) {
  tokenChanges += 1;
  phoneToken = null;
  markTokenDeleteOwed(false);
  const session = readSessionKey();
  if (!session || session === sessionBefore) return;
  rememberPushToken(null);
  startOver();
}

// If somebody signs in while the deletion is out, their session registers again once it
// lands, so it gets a fresh token rather than keeping the one just deleted.
let owedDeleteInFlight = false;
function settleOwedTokenDelete() {
  if (owedDeleteInFlight || !isNativeApp() || !tokenDeleteOwed() || readAuthToken()) return;
  owedDeleteInFlight = true;
  const deletion = import('@capacitor-firebase/messaging')
    .then(({ FirebaseMessaging }) => FirebaseMessaging.deleteToken())
    .then(() => tokenDeletionLanded(null));
  // The window only lets the next attempt start. A deletion that lands after
  // it still runs the line above.
  withinWindow(deletion, TOKEN_WINDOW_MS)
    .catch(() => { /* still owed; the next launch, focus or reconnect tries again */ })
    .finally(() => { owedDeleteInFlight = false; });
}

let watcherStarted = false;

export function startPushSessionWatcher() {
  if (watcherStarted || typeof window === 'undefined') return;
  watcherStarted = true;

  // This module is imported by App.js and two screens, so it is in the boot chunk and
  // this runs on every cold start.
  let pollId = null;
  // The comment above says who that is: every signed-in web user, and the overwhelming
  // majority of them have never granted notification permission.
  const settled = () => handledSession !== null && handledSession === readSessionKey();
  const stopPoll = () => { if (pollId !== null) { clearInterval(pollId); pollId = null; } };

  const tick = () => { syncPushForSession(); if (settled()) stopPoll(); };
  const startPoll = () => { if (pollId === null && !settled()) pollId = setInterval(tick, 2000); };
  resumePoll = startPoll;
  const retry = () => { settleOwedTokenDelete(); rearmIfUnresolved(); syncPushForSession(); if (settled()) stopPoll(); else startPoll(); };

  settleOwedTokenDelete();
  tick();
  startPoll();
  window.addEventListener('focus', retry);
  window.addEventListener('online', retry);
  window.addEventListener('storage', retry); // another tab signed in or out
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') retry();
  });
}

/**
 * Removes THIS device's token only, so signing out of a laptop does not kill
 * notifications on the phone.
 */
export function unregisterPushToken() {
  const sessionBefore = readSessionKey();
  handledSession = null;
  attempts = 0;
  // Nothing else tells this module about a sign-in made without leaving the app.
  resumePoll();
  const token = knownPushToken() || phoneToken;
  try { handOverPushTokenForSignOut(token); } catch (err) { /* a sign-out never fails on this */ }
  rememberPushToken(null);

  // The account-wide path is for a device that lost track of a token it had. On one that was
  // never granted permission it would drop the token on the person's phone instead, so the
  // permission decides.
  const everRegistered = !!token || getNotificationStatus() === 'granted';
  const request = token
    ? unregisterDeviceToken(token).catch(() => {})
    : everRegistered
      ? unregisterAllTokens(isNativeApp() ? (window.Capacitor.getPlatform() === 'android' ? 'android' : 'ios') : 'web').catch(() => {})
      : Promise.resolve();

  // Drop the token on the device too, so the next account on this device gets
  // a fresh one rather than inheriting the previous user's subscription.
  Promise.resolve().then(async () => {
    try {
      if (isNativeApp()) {
        // Owed from here until a deletion lands (TOKEN_DELETE_OWED_KEY). This
        // runs after api.js's sign-out sweep, so the note survives it.
        if (token) markTokenDeleteOwed(true);
        const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
        await FirebaseMessaging.deleteToken();
        tokenDeletionLanded(sessionBefore);
        return;
      }
      // The server side row is removed by the request above either way, and that is the
      // half that stops the pushes.
      if (!sdkPromise) return;
      const m = await getFirebaseMessaging();
      if (!m) return;
      const [, { deleteToken }] = await loadMessagingSdk();
      await deleteToken(m);
      tokenDeletionLanded(sessionBefore);
    } catch (err) {
      // On the device the deletion stays owed and is retried while signed out
      // (settleOwedTokenDelete). The server-side row goes with either request.
    }
  });

  return request;
}

// Listen for foreground messages
export function onForegroundMessage(callback) {
  if (isNativeApp()) {
    let cancelled = false;
    let remove = () => {};
    import('@capacitor-firebase/messaging')
      .then(({ FirebaseMessaging }) =>
        FirebaseMessaging.addListener('notificationReceived', (event) => {
          const n = event?.notification || {};
          callback({ title: n.title || '', body: n.body || '', data: n.data || {} });
        })
      )
      .then((handle) => {
        if (cancelled) { handle.remove(); return; }
        remove = () => handle.remove();
      })
      .catch(() => {});
    return () => { cancelled = true; remove(); };
  }

  let cancelled = false;
  let remove = () => {};

  const attach = () => {
    (async () => {
      const m = await getFirebaseMessaging();
      if (!m || cancelled) return;
      const [, { onMessage }] = await loadMessagingSdk();
      const stop = onMessage(m, (payload) => {
        callback({
          title: payload.notification?.title || '',
          body: payload.notification?.body || '',
          data: payload.data || {},
        });
      });
      if (cancelled) { stop(); return; }
      remove = stop;
    })().catch(() => {});
  };

  // The wait is not a refusal.
  if (knownPushToken() || getNotificationStatus() === 'granted') attach();
  else pendingForegroundAttaches.add(attach);

  return () => {
    cancelled = true;
    pendingForegroundAttaches.delete(attach);
    remove();
  };
}

// Check current notification permission status
export function getNotificationStatus() {
  if (isNativeApp()) {
    // The web Notification API doesn't exist in the WKWebView; report from
    // our own denial marker so the settings UI stays truthful.
    return localStorage.getItem('flock_notif_denied') === 'true' ? 'denied' : 'default';
  }
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission; // 'granted', 'denied', or 'default'
}

// A granted permission AND a token this device registered.
export function pushSetupStatus(permission) {
  return permission === 'granted' && !knownPushToken() ? 'default' : permission;
}

// Re-exported so App.js has a single import for "take me to the thing the
// notification was about".
export { onPushNavigate, peekPendingNavigation, watchPendingNavigation, safetyIntentIsFor, noteSafetyStandDown, safetyAlarmWasStoodDown, standDownCovers } from './pushNavigation';

/**
 * A sign-out takes this account's notifications with it: every one this device is still
 * showing, and any tap waiting in the push router's queue.
 */
export function forgetDeliveredNotifications() {
  clearPendingNavigation();
  try {
    if (isNativeApp()) {
      import('@capacitor-firebase/messaging')
        .then(({ FirebaseMessaging }) => FirebaseMessaging.removeAllDeliveredNotifications())
        .catch(() => { /* nothing left to clear */ });
      return;
    }
    // The web's copies belong to the service worker that showed them.
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.getRegistration()
      .then((reg) => (reg && typeof reg.getNotifications === 'function' ? reg.getNotifications() : []))
      .then((shown) => (shown || []).forEach((n) => { try { n.close(); } catch (err) { /* already gone */ } }))
      .catch(() => { /* nothing left to clear */ });
  } catch (err) { /* a sign-out never fails on this */ }
}

// Both are safe to run at import time and both are no-ops outside a browser.
startPushNavigation();
startPushSessionWatcher();
// Seed the socket from storage on a cold start.
try { setDevicePushToken(knownPushToken()); } catch (err) { /* private mode */ }

export function routeNotification(data) {
  handleNotificationData(data);
}
