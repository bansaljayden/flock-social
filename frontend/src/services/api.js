// Consent, read live on every capture.
import {
  hasAnalyticsConsent,
  holdConsentAtSignOut,
  restoreConsentFor,
  announceConsentChange,
  readConsent,
  forgetConsent,
  analyticsFollowsAccount,
  accountAnalyticsCanRun,
  startAccountAnalytics,
  stopAccountAnalytics,
} from './analyticsConsent';
import { lsGet, lsSet, lsRemove } from '../lib/storage';
// Which sign-in a token belongs to (lib/sessionIdentity.js): a renewal keeps
// it, a sign-out or an account switch does not.
import { tokenClaims, sameSignIn } from '../lib/sessionIdentity';
// The one "is this the app" answer (lib/nativeShell.js), for the RevenueCat
// half of sign-out. Already in the entry chunk through index.js, so free here.
import { isNativeShell } from '../lib/nativeShell';
// The flock chat's half-written messages, held in memory for the session.
import { clearFlockDrafts } from '../lib/flockDrafts';
// A Google photo link in a reply is read as no avatar (lib/avatarImage.js,
// GOOGLE'S PHOTO HOST IS NOT AN AVATAR). See parseBody.
import { withoutGooglePhotoLinks } from '../lib/avatarImage';

// api.flockcorp.com, not the up.railway.app domain, since 2026-08-27: school
// and work network filters block *.railway.app wholesale while allowing this
// brand's own domain, which took the entire app down on exactly the machines
// students use (a school laptop). Same Railway service behind both
// names; the old domain stays valid so builds shipped before the flip keep
// working. The Apple sign-in redirectURI deliberately still uses the railway
// domain because that exact URI is registered in the Apple portal.
const BASE_URL = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';

// Analytics — a tracking failure must never break a real request.
let posthogPromise = null;
function withPostHog(fn) {
  if (!process.env.REACT_APP_POSTHOG_KEY) return;
  /* Read live rather than captured once at module scope: somebody who accepts mid-session
     gets analytics from the next event, with no reload. */
  if (analyticsFollowsAccount()) {
    const gate = accountAnalyticsGate();
    if (gate === 'drop') return;
    if (gate === 'hold') {
      if (heldForAccount.length < HELD_FOR_ACCOUNT_MAX) heldForAccount.push(fn);
      return;
    }
  } else if (!hasAnalyticsConsent()) {
    return;
  }
  runWithPostHog(fn);
}

function runWithPostHog(fn) {
  if (!posthogPromise) {
    posthogPromise = import('posthog-js').then((m) => m.default).catch(() => null);
  }
  posthogPromise.then((posthog) => {
    if (!posthog) return;
    try { fn(posthog); } catch (_) { /* analytics only */ }
  });
}

function track(event, props) {
  withPostHog((posthog) => posthog.capture(event, props));
}

/*
   A step finishing is half a funnel.

     * Half the funnel happened to people with no account and to venue owners,
       and neither was recorded. The guest invite page (website/GuestInvite.js)
       is how this product spreads and went dark after invite_link_opened; the
       venue and Roost surfaces, which are the whole revenue story, had no
       instrumentation at all. A guest answering an invite is the SAME step as
       a member answering one, so it is the same event name with `surface`
       naming the door, not a second name that would split every answer rate
       in two.

     * a budget amount. The server does not hand a person's number to their own
       friends (backend/routes/budget.js); it is not going to a vendor either.
*/
// Cleared by the sign-out wipe, so it never outlives the session it names.
let signedInUserId = null;

function rememberSignedInUser(user) {
  if (user?.id === undefined || user?.id === null) return;
  const account = String(user.id);
  // A different account than the one this page was following: whatever was
  // known, held or started for the last one ends before this one is read.
  if (analyticsFollowsAccount() && signedInUserId !== null && signedInUserId !== account) {
    endAccountAnalytics();
  }
  signedInUserId = account;
  // Anyone else finds the question unanswered and is asked.
  restoreConsentFor(signedInUserId);
  // In the app: read this account's own setting, once, before anything is
  // sent for it (ACCOUNT ANALYTICS below).
  if (analyticsFollowsAccount() && accountAnalyticsCanRun()) {
    loadAccountChoice(signedInUserId).catch(() => { /* unknown stays unknown, and sends nothing */ });
  }
}

function identifyUser(user) {
  if (!user?.id) return;
  rememberSignedInUser(user);
  // In the app the account is named when its own setting starts analytics
  // (applyAccountChoice below), and never before that answer is known.
  if (analyticsFollowsAccount()) return;
  withPostHog((posthog) => posthog.identify(String(user.id)));
}

/* THE IDENTIFY A SIGN-IN COULD NOT MAKE, on the website.
*/
export function identifySignedInUser() {
  const id = signedInUserId;
  if (!id) return;
  withPostHog((posthog) => posthog.identify(id));
}

/*
   The app asks no analytics question on screen. Signed-in product analytics,
   the screen views and the short list of events in this file, tied to the
   account number, is part of the service a person agrees to at signup, and
   the account can switch it off in Settings ("Share usage analytics"). The
   answer lives on the server (users.analytics_opt_out, migration 111), so a
   sign-out, a reinstall or another phone cannot lose it.

     * the answer is on: PostHog is started (index.js, with NOTHING stored on
       the device unless this browser holds an explicit yes from the
       website's bar), the account is named by its number, then the held
       captures go, then everything after them.
*/
const ACCOUNT_ANALYTICS_PATH = '/api/users/me/analytics';
const HELD_FOR_ACCOUNT_MAX = 50;
// { account, optOut } once the server has answered for the signed-in account.
let accountChoice = null;
// { account, promise } while that answer is being read.
let accountChoiceRead = null;
// An account whose off tap this page could not save.
let pageOffAccount = null;
// Where the SDK is for that account: 'off' | 'starting' | 'running' | 'unavailable'.
let accountAnalytics = 'off';
// Bumped by every stop, so a start that resolves after one is ignored.
let accountAnalyticsRun = 0;
let heldForAccount = [];

function accountAnalyticsGate() {
  if (!accountAnalyticsCanRun() || !getToken()) return 'drop';
  const choice = accountChoice;
  if (!choice || choice.account !== signedInUserId) return 'hold';
  if (choice.optOut !== false) return 'drop';
  if (accountAnalytics === 'running') return 'send';
  return accountAnalytics === 'starting' ? 'hold' : 'drop';
}

// The one read, or the one-time move of a device "no" onto the account.
// Resolves the account's optOut; only an explicit false turns analytics on.
async function fetchAccountChoice() {
  if (readConsent() === 'no') {
    const data = await request(ACCOUNT_ANALYTICS_PATH, {
      method: 'PUT',
      body: JSON.stringify({ optOut: true }),
    });
    forgetConsent();
    return data?.optOut !== false;
  }
  const data = await request(ACCOUNT_ANALYTICS_PATH);
  return data?.optOut !== false;
}

function loadAccountChoice(account, { fresh = false } = {}) {
  if (!fresh && accountChoice && accountChoice.account === account) {
    return Promise.resolve(accountChoice.optOut);
  }
  if (accountChoiceRead && accountChoiceRead.account === account) return accountChoiceRead.promise;
  const read = { account, promise: fetchAccountChoice() };
  accountChoiceRead = read;
  read.promise.then(
    (optOut) => {
      if (accountChoiceRead !== read) return; // superseded: a sign-out, a switch, a newer answer
      accountChoiceRead = null;
      applyAccountChoice(account, optOut);
    },
    () => { if (accountChoiceRead === read) accountChoiceRead = null; },
  );
  return read.promise;
}

function applyAccountChoice(account, optOut) {
  if (!analyticsFollowsAccount() || account !== signedInUserId) return;
  accountChoice = { account, optOut: optOut !== false };
  if (accountChoice.optOut || pageOffAccount === account) {
    stopAccountAnalyticsHere();
    return;
  }
  if (accountAnalytics === 'running' || accountAnalytics === 'starting') return;
  accountAnalytics = 'starting';
  const run = accountAnalyticsRun;
  startAccountAnalytics().then((running) => {
    if (run !== accountAnalyticsRun || accountAnalytics !== 'starting') return;
    if (!running) {
      // This build or origin reports nothing. Held captures have nowhere to go.
      accountAnalytics = 'unavailable';
      heldForAccount = [];
      return;
    }
    accountAnalytics = 'running';
    // Named before the held captures go, so they and everything after are the account's,
    // by its number and nothing else.
    runWithPostHog((posthog) => posthog.identify(account));
    const held = heldForAccount;
    heldForAccount = [];
    held.forEach((fn) => runWithPostHog(fn));
  });
}

function stopAccountAnalyticsHere() {
  accountAnalyticsRun += 1;
  heldForAccount = [];
  accountAnalytics = 'off';
  // index.js: reset PostHog and turn capture off, storing nothing. A no-op
  // when it never started on this page.
  stopAccountAnalytics();
}

// A session ending, or a different account signing in.
function endAccountAnalytics() {
  accountChoice = null;
  accountChoiceRead = null;
  stopAccountAnalyticsHere();
}

/** The signed-in account's answer as this page last read it, or null while it
 *  is not known. The Settings switch draws from it before its own read lands. */
export function knownAnalyticsChoice() {
  if (!accountChoice || accountChoice.account !== signedInUserId) return null;
  return { optOut: accountChoice.optOut };
}

/** GET /api/users/me/analytics -> { optOut }. */
export async function getAnalyticsChoice() {
  const account = signedInUserId;
  if (account && analyticsFollowsAccount()) {
    return { optOut: await loadAccountChoice(account, { fresh: true }) };
  }
  const data = await request(ACCOUNT_ANALYTICS_PATH);
  return { optOut: data?.optOut !== false };
}

/** PUT /api/users/me/analytics { optOut } -> { optOut }, the Settings switch. */
export async function setAnalyticsChoice(optOut) {
  const off = optOut === true;
  const account = signedInUserId;
  if (account && analyticsFollowsAccount()) {
    // Dropping the read here means only this request's answer is applied.
    if (accountChoiceRead && accountChoiceRead.account === account) accountChoiceRead = null;
    if (off) accountChoice = { account, optOut: true };
  }
  if (off && analyticsFollowsAccount()) stopAccountAnalyticsHere();
  let data;
  try {
    data = await request(ACCOUNT_ANALYTICS_PATH, {
      method: 'PUT',
      body: JSON.stringify({ optOut: off }),
    });
  } catch (err) {
    if (off && account) pageOffAccount = account;
    throw err;
  }
  const serverOff = data?.optOut !== false;
  if (!serverOff && pageOffAccount === account) pageOffAccount = null;
  forgetConsent();
  if (account && account === signedInUserId && analyticsFollowsAccount()) {
    // Newer than any read still in flight, so that read's answer is dropped.
    if (accountChoiceRead && accountChoiceRead.account === account) accountChoiceRead = null;
    applyAccountChoice(account, serverOff);
  }
  return { optOut: serverOff };
}

function getToken() {
  // isLoggedIn() calls this at boot; a storage that throws must read as
  // signed out, not as a blank screen.
  return lsGet('flockToken');
}

// THE SECOND HALF OF A SESSION. The access token above lives a day; the
// refresh credential kept here is what renews it (renewSession below, POST
// /api/auth/refresh, backend/services/refreshTokens.js), so nobody is signed
// out a day after signing in. It is stored the way the access token is, next
// to it, under a flock* key, so every sign-out path that wipes one wipes the
// other (clearLocalSession's sweep). It is only ever sent to /api/auth/refresh
// and to /api/auth/logout, never on an ordinary request.
//
// AN ACCEPTED COST, WRITTEN DOWN SO NOBODY MISTAKES IT FOR AN OVERSIGHT. A
// script that runs in this page and reads storage used to get an access token
// good for a day at most. Next to it now is a credential that renews for up to
// sixty days of idleness. The alternative, an httpOnly cookie, does not reach
// the app that launches: the iOS shell calls api.flockcorp.com from
// capacitor://localhost, a different site, and WKWebView does not send
// third-party cookies. Flock sets no auth cookie at all (see the sign-out note
// below). What bounds the damage instead: the credential rotates on every use
// and the server ends the whole sign-in the moment a spent one, or a second
// answer to one, is presented (backend/services/refreshTokens.js), so a stolen
// copy lasts only until the real device next renews, about daily while it is
// in use. A sign-out, a password change or "sign out everywhere" ends it at
// once, and the page runs under a script-src CSP (vercel.json, and the meta
// tag in public/index.html for the shell). Weakening any of these reopens it.
const REFRESH_TOKEN_KEY = 'flockRefreshToken';
// When THIS device received the access token it holds, by its own clock.
const TOKEN_RECEIVED_KEY = 'flockTokenReceivedAt';

function getRefreshToken() {
  return lsGet(REFRESH_TOKEN_KEY);
}

// What the stored token says about itself: its payload, decoded and NOT verified.
function storedTokenClaims() {
  try {
    const token = getToken();
    if (typeof token !== 'string') return null;
    const payload = token.split('.')[1];
    if (!payload) return null;
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
    return claims && typeof claims === 'object' ? claims : null;
  } catch (_) {
    return null;
  }
}

// See holdInviteHandoff below for the one thing that difference decides.
let sessionSeenLive = false;

function setToken(token) {
  localStorage.setItem('flockToken', token);
  lsSet(TOKEN_RECEIVED_KEY, String(Date.now()));
  sessionSeenLive = true;
  sessionExpiryAnnounced = false; // fresh session, the expiry notice may fire again someday
}

function setRefreshToken(value) {
  if (typeof value === 'string' && value) lsSet(REFRESH_TOKEN_KEY, value);
  else lsRemove(REFRESH_TOKEN_KEY);
}

/*
 * Every tab of a browser shares one stored session, and getToken() reads it
 * fresh on every call. So when somebody signed out in one tab and signed in as
 * a different account, every other open tab kept the first account's screens
 * (its name, its plans, its bill) and sent its next request with the second
 * account's token. "Mark as paid" on the first person's share settled the
 * second person's, and a vote, an RSVP, a budget answer or a settings switch
 * landed on the wrong account the same way. The socket then re-dialled as the
 * new account (socket.js treats a new token as an account switch) and the
 * second person's messages streamed into the first person's screen.
 */
function accountOf(token) {
  const claims = tokenClaims(token);
  return claims && claims.userId !== undefined && claims.userId !== null ? String(claims.userId) : null;
}
let tabAccount = accountOf(getToken());
let accountSwitchAnnounced = false;

function announceAccountSwitch() {
  if (accountSwitchAnnounced || typeof window === 'undefined') return;
  accountSwitchAnnounced = true;
  window.dispatchEvent(new CustomEvent('flock-account-switched'));
}

// True while the stored session is still the account this page load serves.
export function storedSessionIsThisTabs(token = getToken()) {
  return !tabAccount || accountOf(token) === tabAccount;
}

function accountSwitchedError() {
  const err = new Error('This tab was signed in to another account. It is reloading to match.');
  err.accountSwitched = true;
  return err;
}
// A request made for an account that signed out on this tab while it waited
// for a renewal, with another account signed in since (request() below).
function sessionEndedError() {
  const err = new Error('That was for the account that signed out, so it was not sent.');
  err.sessionEnded = true;
  return err;
}

// The SOS alert and "Share location with contacts" ask the phone for a fix
// first, which can take seconds; a sign-out and another sign-in in that time
// sent the first person's alert or position from the second person's account.
export function currentAccount() {
  return accountOf(getToken());
}

// The sign-in doors are never refused: they mint a session of their own, and
// the tab that signs in becomes that account's (storeSession below).
const SIGN_IN_DOORS = ['/api/auth/login', '/api/auth/signup', '/api/auth/google', '/api/auth/apple'];

// Throws, and tells the page, when another tab has moved the stored session to
// a different account (or signed it out) under this one.
function refuseIfAccountMoved(token = getToken()) {
  if (storedSessionIsThisTabs(token)) return;
  announceAccountSwitch();
  throw accountSwitchedError();
}

// What a sign-in, a sign-up and a password change answer with, stored as one
// thing: the access token and the refresh credential that renews it.
function storeSession(data) {
  setToken(data.token);
  setRefreshToken(data && data.refreshToken);
  endedSessionToken = null;
  // This tab signed in, so this tab is that account's now.
  tabAccount = accountOf(data.token);
  accountSwitchAnnounced = false;
  scheduleRenewal();
}

/**
 * SIGN-OUT — what leaves the device, and what stays.
 *
 * Flock's audience is 13-22 and borrowed phones are normal, so everything the
 * signed-in account wrote to this device has to go when they sign out. It used
 * to be three keys (flockToken, flockUserMode, flockVenueOnboardingComplete),
 * which left the previous user's last known location, pinned venues, interests
 * and deleted-DM list sitting there for whoever signed in next.
 *
 *     flock_analytics_consent    the answer to the website's analytics bar.
 */
const KEEP_ON_SIGN_OUT = new Set([
  'flock-theme',
  'flock-theme-mode',
  'flock_map_type',
  'flock_notif_denied',
]);

function sweepStore(store) {
  if (!store) return;
  // Snapshot the names first: removing while iterating a live Storage
  // re-indexes it and silently skips keys.
  const keys = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key && key.startsWith('flock') && !KEEP_ON_SIGN_OUT.has(key)) keys.push(key);
  }
  keys.forEach((key) => {
    try { store.removeItem(key); } catch (_) { /* see below */ }
  });
}

/**
 * On iOS, "Continue with Google" runs Google's own SDK through
 * @capgo/capacitor-social-login (see components/auth/useGoogleAuth.js for why
 * the web GIS popup cannot work inside the WebView). GIDSignIn keeps its own
 * session in the iOS keychain, which is a store this file's sweep cannot see
 * and the server cannot reach. So the wipe above could clear every flock* key
 * perfectly and the previous user would still be ONE TAP from signing back in:
 * hand the phone over, tap Continue with Google, and the native sheet
 * completes against the account that is still authenticated, with no password.
 *
 *  1. NATIVE iOS ONLY. The guard is read off the injected window.Capacitor
 *     global rather than by importing @capacitor/core, the same way
 *     useGoogleAuth.js and AppleSignInButton.js decide it — the web bundle
 *     must not pull the native runtime in. It is duplicated here rather than
 *     imported from useGoogleAuth.js on purpose: that module imports THIS one,
 *     and it also imports React and @react-oauth/google, none of which belong
 *     in the dependency graph of the API client.
 */
function endNativeGoogleSession() {
  try {
    const native =
      typeof window !== 'undefined' &&
      window.Capacitor?.isNativePlatform?.() &&
      window.Capacitor?.getPlatform?.() === 'ios';
    if (!native) return;
    import('@capgo/capacitor-social-login')
      .then((m) => m.SocialLogin?.logout({ provider: 'google' }))
      .catch(() => { /* see rule 3: sign-out has already happened */ });
  } catch (_) { /* same */ }
}

/** The store's copy of who is signed in, the same layer down for purchases. */
function endNativePurchasesSession() {
  try {
    if (process.env.REACT_APP_PURCHASES !== 'off') {
      if (!isNativeShell()) return;
      import('./purchases')
        .then((m) => m.endPurchasesSession())
        .catch(() => { /* the local wipe has already happened */ });
    }
  } catch (_) { /* same */ }
}

/** Wipe this device's copy of the signed-in account. */
// Set by the standalone /reset-password page on its way to /app, read and cleared by
// LoginScreen.
export const RESET_DONE_KEY = 'flock_password_reset_done';

/**
 * A stash written before the token ran out is that session's and goes with it.
 *
 * website/GuestInvite.js writes flock_pending_invite, and keeps the guest
 * identity it names under flock_guest_<link token>, seconds before it sends
 * somebody to /app or /signup to join a plan. When that browser still holds a
 * token that expired days ago (24h, and nothing renews it), the boot's first
 * request answers 401 and the sweep used to take the invite with it. The
 * person signed in and landed on the Nest with nothing said about the plan
 * they had just tapped Join on, and the answer they gave as a guest could no
 * longer be retired by the join, so they were counted twice.
 */
const INVITE_HANDOFF_KEY = 'flock_pending_invite';
// A friend's code from the /add/ page, waiting for the same sign-in (lib/friendCode.js).
const FRIEND_CODE_HANDOFF_KEY = 'flock_pending_friend_code';

function holdInviteHandoff() {
  const held = [];
  try {
    const store = window.localStorage;
    // exp is in seconds, a stash's `at` in milliseconds. A missing or
    // unreadable `at` is not after anything, so against a readable exp it goes.
    const exp = Number(storedTokenClaims()?.exp);
    const writtenAfterExpiry = (stash) => !Number.isFinite(exp) || Number(stash?.at) > exp * 1000;
    const friendRaw = store.getItem(FRIEND_CODE_HANDOFF_KEY);
    if (friendRaw !== null) {
      let friend = null;
      try { friend = JSON.parse(friendRaw); } catch (_) { /* unreadable: friendCode.js forgets it on read */ }
      if (writtenAfterExpiry(friend)) held.push([FRIEND_CODE_HANDOFF_KEY, friendRaw]);
    }
    const raw = store.getItem(INVITE_HANDOFF_KEY);
    if (raw === null) return held;
    let stash = null;
    try { stash = JSON.parse(raw); } catch (_) { /* unreadable: inviteHandoff forgets it on read */ }
    if (!writtenAfterExpiry(stash)) return held;
    held.push([INVITE_HANDOFF_KEY, raw]);
    const linkToken = stash?.token;
    // The same length bounds inviteHandoff.js and the guest routes put on a
    // link token, so a malformed stash cannot name some unrelated key.
    if (typeof linkToken === 'string' && linkToken.length >= 8 && linkToken.length <= 64) {
      const guestKey = `flock_guest_${linkToken}`;
      const guest = store.getItem(guestKey);
      if (guest !== null) held.push([guestKey, guest]);
    }
  } catch (_) { /* storage blocked: nothing to hold */ }
  return held;
}

export function clearLocalSession({ keepInviteHandoff = false } = {}) {
  // The opt out stops that until a yes turns it back on (startAnalytics in index.js).
  if (analyticsFollowsAccount()) {
    endAccountAnalytics();
  } else {
    withPostHog((posthog) => {
      // true: a new device id as well, so the next person on this browser is
      // not linked to this one (index.js stopAccountAnalytics says why).
      posthog.reset(true);
      posthog.opt_out_capturing();
    });
  }
  // The answer leaves with the session, and waits in memory for this account to sign in
  // again on this page (analyticsConsent.js, WHOSE ANSWER IT IS).
  holdConsentAtSignOut(signedInUserId || storedTokenClaims()?.userId);
  signedInUserId = null;
  // Signed out here, so the next sign-in in this tab decides whose it is.
  tabAccount = null;
  accountSwitchAnnounced = false;
  const held = keepInviteHandoff ? holdInviteHandoff() : [];
  try { sweepStore(window.localStorage); } catch (_) { /* storage blocked */ }
  try { sweepStore(window.sessionStorage); } catch (_) { /* storage blocked */ }
  // The lists read at boot for this session (primeBootReads) are memory, not
  // storage, and belong to it all the same.
  dropBootReads();
  // An event because that module imports this one.
  try { window.dispatchEvent(new CustomEvent('flock-session-cleared')); } catch (_) { /* no window */ }
  held.forEach(([key, value]) => {
    try { window.localStorage.setItem(key, value); } catch (_) { /* storage blocked */ }
  });
  clearFlockDrafts();
  // No answer is in force now, so on the website the bar opens again, for
  // whoever signs in next. The app has no bar and nothing listening.
  announceConsentChange();
  // LAST, and after the storage sweep has already run, so nothing this touches
  // can come between a user tapping Log out and their data leaving the device.
  endNativeGoogleSession();
  endNativePurchasesSession();
}

/** Network reliability — read before changing request(). */
const DEFAULT_TIMEOUT_MS = 15000;
const UPLOAD_TIMEOUT_MS = 90000; // uploads on weak signal are slow, not stuck
const AI_TIMEOUT_MS = 75000; // Birdie can legitimately think for a while
// Not a byte cap, deliberately.
const MAX_REQUEST_MS = 5 * 60 * 1000;
const RETRYABLE_STATUSES = [502, 503, 504];
const RETRY_DELAYS_MS = [800, 2000];

// App.js's OfflineGate exists partly for a browser or WebView whose onLine
// reads false while the network works, and its Try again button sends a raw
// probe to prove it. That proof used to stay inside the gate: the probe
// succeeded, the gate went away, and every request() here still refused at the
// first line of its loop with "You're offline", with nothing on screen left to
// explain why. The gate reports a successful probe here now (markReachable),
// and the device counts as online until the browser itself reports a change of
// state, 'online' or 'offline', which is newer evidence than the probe. While
// it holds, a request that really cannot get out fails as "Couldn't reach
// Flock", which is the honest sentence for a network the device cannot vouch
// for either way.
let reachableDespiteOnLine = false;
let forgetsReachableOnChange = false;

export function markReachable() {
  reachableDespiteOnLine = true;
  if (forgetsReachableOnChange || typeof window === 'undefined') return;
  forgetsReachableOnChange = true;
  const forget = () => { reachableDespiteOnLine = false; };
  window.addEventListener('online', forget);
  window.addEventListener('offline', forget);
}

// The one answer to "does this device know it has no network", exported so the gate
// starts from the same answer request() acts on and the two cannot disagree about it.
export function isOffline() {
  // Per spec, false means definitely offline; true just means "maybe".
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return false;
  return !reachableDespiteOnLine;
}

function connectionError() {
  if (isOffline()) {
    const err = new Error("You're offline. This will work again once you're back on signal.");
    err.isOffline = true;
    err.isNetworkError = true;
    return err;
  }
  const err = new Error("Couldn't reach Flock. Give it a second and try again.");
  err.isNetworkError = true;
  return err;
}

function timeoutError() {
  const err = new Error('That took too long. Check your signal and try again.');
  err.isTimeout = true;
  err.isNetworkError = true;
  return err;
}

// Venue wifi with a sign-in page.
function captivePortalError() {
  const err = new Error('This network is blocking Flock. If this wifi has a sign-in page, open it, or switch to cellular data.');
  err.isNetworkError = true;
  err.isCaptivePortal = true;
  return err;
}

// A 2xx whose JSON body could not be read: the connection died mid-download,
// after the status line arrived. For a GET this is just a network blip and is
// retried like one. For a write it is genuinely ambiguous — the server most
// likely committed before the reply was lost — so the copy tells the user to
// check before firing the same write again, instead of inviting a double-post
// with a plain "try again".
function badReplyError(method) {
  const err = new Error(method === 'GET'
    ? "Couldn't reach Flock. Give it a second and try again."
    : 'Your signal dropped mid-reply. That may have gone through, so check before trying it again.');
  err.isNetworkError = true;
  err.isBadReply = true;
  return err;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Distinguishes "the body said null" from "the body could not be read at
// all". On an error status the difference is cosmetic (the status code is the
// signal); on a 2xx it is the difference between returning data and returning
// a lie, so request() checks for this sentinel before handing data back.
const PARSE_FAILED = Symbol('flock-parse-failed');

/** fetch() settles the moment the status line and headers arrive. */
async function readBodyText(res, onProgress) {
  const stream = res.body;
  if (!stream || typeof stream.getReader !== 'function' || typeof TextDecoder === 'undefined') {
    return res.text();
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || !value.length) continue;
    onProgress();
    // stream: true so a multi-byte character split across two chunks is not
    // decoded into a replacement character.
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

async function parseBody(res, onProgress) {
  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  let text;
  try {
    text = await readBodyText(res, onProgress);
  } catch (e) {
    // An abort is the deadline firing and has to reach the caller as a timeout.
    if (e && e.name === 'AbortError') throw e;
    return PARSE_FAILED;
  }
  if (!contentType.includes('application/json')) return text;
  // A body that dies mid-download, or a proxy error page mislabeled as JSON, must not
  // surface as a SyntaxError.
  try {
    return /googleusercontent\.com/i.test(text)
      ? JSON.parse(text, withoutGooglePhotoLinks)
      : JSON.parse(text);
  } catch (_) {
    return PARSE_FAILED;
  }
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  let timer = null;
  // The absolute deadline is fixed when the request starts and is never rearmed.
  const hardDeadline = Date.now() + Math.max(timeoutMs, MAX_REQUEST_MS);
  const arm = () => {
    if (timer) clearTimeout(timer);
    const remaining = Math.min(timeoutMs, hardDeadline - Date.now());
    if (remaining <= 0) {
      controller.abort();
      return;
    }
    timer = setTimeout(() => controller.abort(), remaining);
  };
  arm();
  /* Linking the two controllers is what LiveDemo's fetchOnce already does. */
  let unlinkCaller = null;
  const callerSignal = options && options.signal;
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else {
      const onCallerAbort = () => controller.abort();
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      unlinkCaller = () => callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    arm(); // the headers landed; the body gets its own window
    const data = await parseBody(res, arm);
    return { res, data };
  } catch (e) {
    // Both failure modes become errors with copy a person can act on.
    if (e && e.name === 'AbortError' && callerSignal && callerSignal.aborted) throw e;
    if (e && e.name === 'AbortError') throw timeoutError();
    throw connectionError();
  } finally {
    if (timer) clearTimeout(timer);
    if (unlinkCaller) unlinkCaller();
  }
}

// Guard a 2xx before it is returned as data.
function badResponseGuard(res, data, method) {
  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) return captivePortalError();
  if (data === PARSE_FAILED) return badReplyError(method);
  return null;
}

// '/api/auth/logout' covers '/api/auth/logout-all' too: a 401 while telling
// the server we are leaving is not an expired session needing a notice — we
// are signing out on this device either way, and announcing "your session
// expired" over a sign-out the user asked for is a lie with a toast on it.
const AUTH_FLOW_PREFIXES = ['/api/auth/login', '/api/auth/signup', '/api/auth/google', '/api/auth/apple', '/api/auth/logout'];
let sessionExpiryAnnounced = false;
// The wipe below runs first, so App.js's teardown (endSession, on
// 'flock-session-expired') reached logout() with no token and never told the
// server anything, and this device's push row stayed registered to the
// account. POST /api/auth/logout accepts a token that has only run out
// (backend/middleware/auth.js authenticateAllowExpired), so this is enough for
// it to delete the row. Taken and cleared by that logout(), and cleared by the
// next sign-in, so it can never ride along with a later session's sign-out.
let endedSessionToken = null;
const SESSION_EXPIRED_COPY = 'Your session expired. Sign in again to pick up where you left off.';

function handleSessionExpiry(endpoint, hadToken, data) {
  if (!hadToken) return false;
  if (AUTH_FLOW_PREFIXES.some((p) => endpoint.startsWith(p))) return false;
  if (data && typeof data === 'object' && data.reauthRequired) return false;
  // The session that died is this tab's; the one in storage now is not, and the wipe
  // below would sign that tab out.
  if (!storedSessionIsThisTabs()) {
    announceAccountSwitch();
    return true;
  }
  // Kept for the sign-out App.js runs on the event below (see
  // endedSessionToken), which the wipe would otherwise leave with no token.
  endedSessionToken = getToken();
  // A dead token is a sign-out, so it clears what a sign-out clears.
  clearLocalSession({ keepInviteHandoff: !sessionSeenLive });
  if (typeof window !== 'undefined' && !sessionExpiryAnnounced) {
    sessionExpiryAnnounced = true;
    window.dispatchEvent(new CustomEvent('flock-session-expired'));
    window.dispatchEvent(new CustomEvent('flock-toast', {
      detail: { message: SESSION_EXPIRED_COPY, type: 'info' },
    }));
  }
  return true;
}

/**
 * Renewing the session — read before changing anything about the token.
 *
 * The access token lives 24 hours and nothing used to renew it, so every user
 * was signed out a day after signing in: in the middle of a chat, when the
 * server's socket recheck found the token expired, or at the next launch,
 * when GET /api/auth/me answered 401. A sign-in now also returns a refresh
 * credential, and POST /api/auth/refresh trades it for a new access token and
 * a new credential (backend/services/refreshTokens.js has the server's rules).
 *
 * The renewed token is the SAME sign-in (lib/sessionIdentity.js): same account,
 * same auth_time. 'flock-token-refreshed' tells services/socket.js to re-dial
 * with it, keeping every room, before the server's recheck finds the old one
 * expired.
 */
const RENEW_AHEAD_S = 6 * 60 * 60;
// A floor under how often a renewal is attempted ahead of time.
const RENEW_MIN_GAP_MS = 60 * 1000;
const RENEW_RETRY_MS = 60 * 1000;
const RENEW_PATH = '/api/auth/refresh';
// The longest the renewal timer is set for in one go.
const RENEW_TIMER_CAP_MS = 6 * 60 * 60 * 1000;

function tokenLifeLeft(token) {
  const claims = tokenClaims(token);
  if (!claims || !Number.isFinite(claims.exp)) return null;
  const receivedAt = Number(lsGet(TOKEN_RECEIVED_KEY));
  if (Number.isFinite(claims.iat) && Number.isFinite(receivedAt) && receivedAt > 0) {
    return (claims.exp - claims.iat) - (Date.now() - receivedAt) / 1000;
  }
  return claims.exp - Date.now() / 1000;
}

// Calls that must never renew first. The sign-in doors mint their own
// session. Sign-out runs beside the local wipe (logout() below), and a renewal
// landing after the wipe would write a session back onto a device that was
// just signed out. Sign out everywhere is deliberately NOT here: it needs a
// live token to reach the server at all, and it wipes nothing until it has
// its answer.
const NO_RENEW_PREFIXES = ['/api/auth/login', '/api/auth/signup', '/api/auth/google', '/api/auth/apple', RENEW_PATH];
function mayRenewBefore(endpoint) {
  if (endpoint === '/api/auth/logout') return false;
  return !NO_RENEW_PREFIXES.some((p) => endpoint.startsWith(p));
}

// For App.js: whether this device can renew a session at all. A session
// signed in before refresh credentials existed cannot, and ends as it did.
export function hasRenewableSession() {
  return !!getToken() && !!getRefreshToken();
}

let renewing = null;
let lastRenewAttempt = 0;

// Renew now, sharing the one renewal already in flight if there is one.
export function renewSession() {
  if (!renewing) {
    renewing = performRenewal().finally(() => { renewing = null; });
  }
  return renewing;
}

async function performRenewal() {
  const sent = getRefreshToken();
  if (!sent) return 'dead';
  lastRenewAttempt = Date.now();
  if (isOffline()) throw connectionError();
  const { res, data } = await fetchWithTimeout(`${BASE_URL}${RENEW_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: sent }),
  }, DEFAULT_TIMEOUT_MS);

  // Another tab's answer is as good as this one; a wipe is final.
  if (getRefreshToken() !== sent) return getToken() ? 'ok' : 'gone';

  if (res.ok) {
    const guardErr = badResponseGuard(res, data, 'POST');
    if (guardErr) throw guardErr;
    if (!data || typeof data.token !== 'string' || typeof data.refreshToken !== 'string') {
      throw badReplyError('POST');
    }
    setToken(data.token);
    setRefreshToken(data.refreshToken);
    scheduleRenewal();
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('flock-token-refreshed'));
    return 'ok';
  }
  const unreadable = res.status === 400 && data && data !== PARSE_FAILED && typeof data === 'object';
  if (res.status === 401 || res.status === 403 || unreadable) {
    // Refused for good: revoked, replayed, expired, from before a password
    // change, or a ban. Keeping it would only mean asking again.
    setRefreshToken(null);
    return 'dead';
  }
  // A 5xx, a 429 or a gateway page. The credential may be perfectly good.
  throw buildHttpError(res, data === PARSE_FAILED ? null : data, RENEW_PATH, false);
}

// Whether a renewal ahead of time is due right now.
function renewalIsDue() {
  const token = getToken();
  if (!token || !getRefreshToken()) return false;
  const left = tokenLifeLeft(token);
  if (left === null || left > RENEW_AHEAD_S) return false;
  return left <= 0 || Date.now() - lastRenewAttempt >= RENEW_MIN_GAP_MS;
}

// Renew ahead of time if the token is due. Never ends a session itself; see
// rule 4 above for the one case it throws.
async function renewIfDue() {
  if (!renewalIsDue()) return;
  const left = tokenLifeLeft(getToken());
  try {
    await renewSession();
  } catch (err) {
    if (left <= 0) throw err;
  }
}

// The promise rejects only where renewIfDue does, for a token that has already run out.
export function ensureFreshSession() {
  return renewalIsDue() ? renewIfDue() : null;
}

// After a 401 "Token expired": the token to send the request again with, or null when
// there is none and the 401 stands.
async function renewAfterExpiry(sentToken) {
  // Another tab, or a renewal this tab ran meanwhile, may already hold a
  // newer token for this same sign-in.
  const current = getToken();
  if (current && current !== sentToken) return sameSignIn(current, sentToken) ? current : null;
  if (!getRefreshToken()) return null;
  const outcome = await renewSession();
  if (outcome === 'gone') throw signedOutError();
  if (outcome !== 'ok') return null;
  const next = getToken();
  return next && sameSignIn(next, sentToken) ? next : null;
}

// A 401, because it is one, but not sessionExpired: the sign-out already happened on
// purpose and must not be announced as an expiry.
function signedOutError() {
  const err = new Error('You signed out.');
  err.status = 401;
  err.signedOut = true;
  return err;
}

let renewTimer = null;

// Keep a timer set for the moment the token becomes due. `delayMs` overrides
// the wait, for a retry after a failed attempt.
function scheduleRenewal(delayMs) {
  if (typeof window === 'undefined') return;
  if (renewTimer) {
    clearTimeout(renewTimer);
    renewTimer = null;
  }
  const token = getToken();
  if (!token || !getRefreshToken()) return;
  let wait = delayMs;
  if (wait === undefined) {
    const left = tokenLifeLeft(token);
    if (left === null) return;
    wait = Math.max(RENEW_MIN_GAP_MS, (left - RENEW_AHEAD_S) * 1000);
  }
  renewTimer = setTimeout(() => {
    renewTimer = null;
    renewIfDue().then(() => scheduleRenewal(), () => scheduleRenewal(RENEW_RETRY_MS));
  }, Math.min(wait, RENEW_TIMER_CAP_MS));
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const nudgeRenewal = () => { renewIfDue().catch(() => { /* the next request or nudge tries again */ }); };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') nudgeRenewal();
  });
  window.addEventListener('online', nudgeRenewal);
  // Another tab renewed, or signed in or out.
  window.addEventListener('storage', (e) => {
    if (e.key !== null && e.key !== 'flockToken') return;
    // Another account signed in there, or the session was signed out there:
    // this tab is showing an account that is no longer the stored one.
    if (!storedSessionIsThisTabs()) {
      announceAccountSwitch();
      return;
    }
    scheduleRenewal();
    if (e.key === 'flockToken' && e.newValue && e.oldValue && e.newValue !== e.oldValue
      && sameSignIn(e.newValue, e.oldValue)) {
      window.dispatchEvent(new CustomEvent('flock-token-refreshed'));
    }
  });
  // A session already on this device when the app loads.
  scheduleRenewal();
}

function buildHttpError(res, data, endpoint, hadToken) {
  let message = data && typeof data === 'object'
    ? (data.error || data.errors?.[0]?.msg)
    : data;
  // A gateway 502/503/504 body is an HTML error page, not display copy.
  if (typeof message === 'string' && message.trim().startsWith('<')) message = null;
  // Every unhandled 500 in the backend answers with the literal "Server error"
  // (the catch block every route shares). That is an internal
  // placeholder, not a sentence written for a person, so it is dropped the same
  // way the gateway HTML is, and the honest fallback at the bottom speaks
  // instead. Only the exact catch-all string is matched: a 500 that carries a
  // real hand-written sentence (venue search says "hit a problem on our side")
  // keeps it.
  if (res.status === 500 && message === 'Server error') message = null;
  // The same goes for the other internal wordings a server failure carries.
  if (res.status >= 500 && typeof message === 'string'
      && (/^Failed to\b/.test(message) || message === 'Internal server error')) message = null;
  // A path this build calls that the server no longer has. The iOS bundle is
  // fixed at build time while the API deploys on every push, so an older app
  // can ask for a route that has moved; "Route not found" is the server's
  // word for that, and the person's way out is an update.
  if (res.status === 404 && message === 'Route not found') {
    message = 'This part of Flock needs an update. Update the app and try again.';
  }
  // express-validator's own default for a check that names no message.
  const invalidDefault = typeof message === 'string' && /^Invalid value\.?$/.test(message);
  if (invalidDefault) message = null;
  const expired = res.status === 401 && handleSessionExpiry(endpoint, hadToken, data);
  if (expired) {
    message = SESSION_EXPIRED_COPY;
  } else if (RETRYABLE_STATUSES.includes(res.status) && !message) {
    // A gateway status with nothing usable of its own gets the generic line.
    message = "Flock's servers are having a moment. Try again in a minute.";
  }
  // 'UPGRADE_REQUIRED' from the Birdie free-tier meter) and err.status. The
  // message alone is display copy and not a stable contract.
  const err = new Error(message
    || (invalidDefault ? "That didn't look right. Check it and try again." : 'Something went wrong on our end. Try again.'));
  err.status = res.status;
  // Whether err.message is a sentence written for this person (the server's own, or one
  // chosen above for the case) rather than a generic line.
  err.userFacing = Boolean(message);
  if (expired) err.sessionExpired = true;
  if (data && typeof data === 'object') {
    err.code = data.code;
    err.data = data;
  }
  return err;
}

export function userMessage(err, fallback) {
  const fromHere = Boolean(err) && (err.userFacing === true || err.isNetworkError === true || err.sessionExpired === true);
  if (fromHere && typeof err.message === 'string' && err.message) return err.message;
  if (err) console.warn('[flock] error kept off the screen:', err && err.message ? err.message : err);
  return fallback;
}

async function request(endpoint, options = {}) {
  const { timeout, retry, account, ...fetchOptions } = options;
  // Captured with nobody signed in, there is nobody to send it for.
  if (account === null) throw sessionEndedError();
  // Nothing goes out from a tab whose account another tab has replaced, not even a
  // renewal (see WHOSE TAB THIS IS).
  const signingIn = SIGN_IN_DOORS.some((p) => endpoint.startsWith(p));
  if (!signingIn) refuseIfAccountMoved();
  const madeFor = signingIn ? null : (account !== undefined ? String(account) : accountOf(getToken()));
  // Renew first when the token is nearly out (see RENEWING THE SESSION above),
  // so the request goes out on a live one instead of earning a 401.
  const mayRenew = mayRenewBefore(endpoint);
  if (mayRenew && renewalIsDue()) await renewIfDue();
  let token = getToken();
  if (!signingIn) refuseIfAccountMoved(token);
  if (madeFor && accountOf(token) !== madeFor) throw sessionEndedError();
  const headers = {
    'Content-Type': 'application/json',
    ...fetchOptions.headers,
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const method = (fetchOptions.method || 'GET').toUpperCase();
  // Reads only (see the reliability note above), and even a GET can opt out
  // with retry: false when it has server-side effects (the NFC check-in tap).
  const canRetry = method === 'GET' && retry !== false;
  const timeoutMs = timeout || DEFAULT_TIMEOUT_MS;
  // One renewal per request after a 401 "Token expired", and the request sent once more
  // on the renewed token.
  let renewedAfterExpiry = false;

  let attempt = 0;
  for (;;) {
    // Fail fast when the device knows it has no network. The alternative is
    // a spinner that runs the full timeout for a request that cannot succeed.
    if (isOffline()) throw connectionError();

    let res;
    let data;
    try {
      // The body is read inside the deadline, not after it.
      ({ res, data } = await fetchWithTimeout(`${BASE_URL}${endpoint}`, { ...fetchOptions, headers }, timeoutMs));
    } catch (err) {
      // Timeouts are excluded on purpose: one already cost the full 15s, and a stalled
      // connection is not a blip.
      if (canRetry && !err.isOffline && !err.isTimeout && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt] * (0.75 + Math.random() * 0.5));
        attempt += 1;
        continue;
      }
      throw err;
    }
    if (madeFor && accountOf(getToken()) !== madeFor) throw sessionEndedError();

    if (canRetry && RETRYABLE_STATUSES.includes(res.status) && attempt < RETRY_DELAYS_MS.length) {
      await sleep(RETRY_DELAYS_MS[attempt] * (0.75 + Math.random() * 0.5));
      attempt += 1;
      continue;
    }

    // The access token ran out between the check above and the server (or this device
    // could not renew ahead of time).
    if (res.status === 401 && token && mayRenew && !renewedAfterExpiry
      && data && data !== PARSE_FAILED && data.error === 'Token expired') {
      renewedAfterExpiry = true;
      const next = await renewAfterExpiry(token);
      if (madeFor && accountOf(next || getToken()) !== madeFor) throw sessionEndedError();
      if (next) {
        token = next;
        headers['Authorization'] = `Bearer ${token}`;
        continue;
      }
    }

    if (!res.ok) throw buildHttpError(res, data === PARSE_FAILED ? null : data, endpoint, !!token);

    const guardErr = badResponseGuard(res, data, method);
    if (guardErr) {
      // A truncated body on a GET is a blip worth one more shot. A captive
      // portal is not: it answers the retry with the same login page.
      if (guardErr.isBadReply && canRetry && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt] * (0.75 + Math.random() * 0.5));
        attempt += 1;
        continue;
      }
      throw guardErr;
    }
    if (token) sessionSeenLive = true;
    return data;
  }
}

// Auth Re-send the signup confirmation link.
export async function resendVerificationEmail() {
  return request('/api/auth/resend-verification', { method: 'POST' });
}

/*
   The reason is a status bucket, never the server's message.

   403 on these routes is the age gate (backend/routes/auth.js UNDERAGE_MSG).
*/
const AUTH_FAILURE_BY_STATUS = { 400: 'invalid', 401: 'rejected', 404: 'no_account', 409: 'conflict', 429: 'rate_limited' };

function authFailureIsRecordable(err) {
  if (!err) return false;
  if (err.data && err.data.needsDob) return false;
  return err.status !== 403;
}

function authFailureReason(err) {
  if (!err) return 'other';
  if (err.isOffline) return 'offline';
  if (err.isTimeout) return 'timeout';
  if (err.isCaptivePortal) return 'captive_portal';
  if (err.isNetworkError) return 'network';
  if (err.status >= 500) return 'server';
  // The sign-in screen's "No Flock account yet" answer is a 409, but it means
  // what a 404 means here: nobody has this account yet, not a clash with one.
  if (err.data && err.data.noAccount) return 'no_account';
  return AUTH_FAILURE_BY_STATUS[err.status] || 'other';
}

export async function signup(name, email, password, dateOfBirth) {
  const body = { name, email, password };
  // Send DOB only when provided so the backend's server-side age gate (>= 13)
  // can compute and enforce age. Field name + ISO format match POST /api/auth/signup.
  if (dateOfBirth) body.date_of_birth = dateOfBirth;
  let data;
  try {
    data = await request('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (authFailureIsRecordable(err)) track('signup_failed', { method: 'email', reason: authFailureReason(err) });
    throw err;
  }
  storeSession(data);
  identifyUser(data.user);
  track('signup', { method: 'email' });
  return data;
}

// Add report/block helpers next to the auth client so they share the request() wrapper.
// Contract mirrors backend/routes/moderation.js exactly.
export async function reportContent({ contentType, contentId, reportedUserId, reason, details }) {
  return request('/api/reports', {
    method: 'POST',
    body: JSON.stringify({
      content_type: contentType,
      content_id: contentId,
      reported_user_id: reportedUserId,
      reason,
      details: details || undefined,
    }),
  });
}

export async function blockUser(userId) {
  return request(`/api/blocks/${userId}`, { method: 'POST' });
}

export async function unblockUser(userId) {
  return request(`/api/blocks/${userId}`, { method: 'DELETE' });
}

export async function getBlockedUsers() {
  return request('/api/blocks');
}

// Permanently delete the signed-in user's account (Apple Guideline 5.1.1(v)).
export async function deleteAccount(password) {
  const data = await request('/api/users/me', {
    method: 'DELETE',
    ...(password ? { body: JSON.stringify({ password }) } : {}),
  });
  // The caller (App.js) still runs endSession() afterwards for the UI teardown.
  clearLocalSession();
  return data;
}

//   retry: false. It is a GET with a server-side effect. Every call spends one
//   of the owner's export slots (exportRequests.record), so the automatic
//   502/503/504 retry would burn three of them on one tap. routes/checkin.js
//   sets the same flag for the same reason, and the note on canRetry in
//   request() names exactly this case.
export async function exportMyData(password) {
  return request('/api/users/export', {
    retry: false,
    timeout: 30000,
    ...(password ? { headers: { 'x-export-password': password } } : {}),
  });
}

export async function login(email, password, dateOfBirth, opts) {
  // dateOfBirth: only for legacy accounts created before DOB was required —
  // the backend answers 403 {needsDob: true} and the login screen retries
  // with the collected date.
  const body = { email, password };
  if (dateOfBirth) body.date_of_birth = dateOfBirth;
  if (dateOfBirth && opts?.dobGranularity === 'year') body.dob_granularity = 'year';
  let data;
  try {
    data = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (authFailureIsRecordable(err)) track('login_failed', { method: 'email', reason: authFailureReason(err) });
    throw err;
  }
  storeSession(data);
  identifyUser(data.user);
  track('login', { method: 'email' });
  return data;
}

// It also goes to the server as `reconfirm: true`, which refuses to CREATE an
// account for an Apple ID or Google account that has none (403 noAccount).
const reconfirmField = (opts) => (opts?.reconfirm ? { reconfirm: true } : {});

// opts.intent, on the same three calls: which screen the tap came from. The
// sign-in screen sends 'signin', and the server then refuses to make an
// account for a credential that has none (409 {noAccount, canCreate}), writes
// nothing, and lets the same credential come back with 'create' once the
// person has said that is what they want (LoginScreen.js, NO FLOCK ACCOUNT
// YET). Before this, a Continue with Apple on the sign-in screen with Hide My
// Email made a second, empty account for somebody whose account was made
// with Google, and opened it as if it were theirs. The sign-up screen sends
// 'create'. The delete and export dialogs send none: reconfirm already
// refuses to create. Anything but those two words is not sent, so a call
// without it is the request it always was.
const intentField = (opts) => (opts?.intent === 'signin' || opts?.intent === 'create' ? { intent: opts.intent } : {});

// Custom-button flow: useGoogleLogin yields an OAuth access token, verified
// server-side (tokeninfo aud check + userinfo). Same backend route.
export async function googleLoginWithToken(accessToken, dateOfBirth, opts) {
  const body = { access_token: accessToken, ...reconfirmField(opts), ...intentField(opts) };
  if (dateOfBirth) body.date_of_birth = dateOfBirth;
  // See login() for dobGranularity.
  if (dateOfBirth && opts?.dobGranularity === 'year') body.dob_granularity = 'year';
  let data;
  try {
    data = await request('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (!opts?.reconfirm && authFailureIsRecordable(err)) track('login_failed', { method: 'google', reason: authFailureReason(err) });
    throw err;
  }
  storeSession(data);
  if (opts?.reconfirm) return data;
  identifyUser(data.user);
  track('login', { method: 'google' });
  return data;
}

export async function googleLogin(credential, dateOfBirth, opts) {
  const body = { credential, ...reconfirmField(opts), ...intentField(opts) };
  // Pass DOB on consumer sign-up so the backend age gate (>= 13) fires for new
  // OAuth accounts too, matching email signup. Existing-user logins omit it.
  if (dateOfBirth) body.date_of_birth = dateOfBirth;
  // See login() for dobGranularity.
  if (dateOfBirth && opts?.dobGranularity === 'year') body.dob_granularity = 'year';
  let data;
  try {
    data = await request('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    // See googleLoginWithToken for opts.reconfirm.
    if (!opts?.reconfirm && authFailureIsRecordable(err)) track('login_failed', { method: 'google', reason: authFailureReason(err) });
    throw err;
  }
  storeSession(data);
  if (opts?.reconfirm) return data;
  identifyUser(data.user);
  track('login', { method: 'google' });
  return data;
}

// A single-use nonce for Sign in with Apple on the website (backend POST
// /api/auth/apple/nonce, ten minutes, spent by the sign-in that uses it). The
// website's button hands it to Apple's popup and sends it back beside the
// identity token as opts.nonce below; the server refuses a website token that
// arrives without one. The iPhone app's native sheet does not use it.
export async function getAppleNonce() {
  return request('/api/auth/apple/nonce', { method: 'POST', body: '{}' });
}

// Sign in with Apple: the iPhone app's native sheet, or Apple's JS popup on
// flockcorp.com (components/auth/AppleSignInButton.js). Either hands us Apple's
// signed identityToken; the backend verifies it against Apple's JWKS and issues
// our JWT (backend/routes/auth.js POST /apple). fullName only arrives on the
// very FIRST authorization for an Apple ID, so pass it through when present.
export async function appleLogin(identityToken, fullName, authorizationCode, dateOfBirth, opts) {
  const body = { identityToken, ...reconfirmField(opts), ...intentField(opts) };
  if (fullName) body.fullName = fullName;
  if (authorizationCode) body.authorizationCode = authorizationCode;
  if (opts?.nonce) body.nonce = opts.nonce;
  if (dateOfBirth) body.date_of_birth = dateOfBirth; // required server-side for NEW accounts (age gate)
  // See login() for dobGranularity.
  if (dateOfBirth && opts?.dobGranularity === 'year') body.dob_granularity = 'year';
  let data;
  try {
    data = await request('/api/auth/apple', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    // See googleLoginWithToken for opts.reconfirm.
    if (!opts?.reconfirm && authFailureIsRecordable(err)) track('login_failed', { method: 'apple', reason: authFailureReason(err) });
    throw err;
  }
  storeSession(data);
  if (opts?.reconfirm) return data;
  identifyUser(data.user);
  track('login', { method: 'apple' });
  return data;
}

// Venue intelligence: the owner's own model-powered forecast + the
// competitor strip view. Real computation, replaces the old demo numbers.
export async function getVenueIntelligence() {
  return request('/api/venue-dashboard/intelligence');
}
export async function getVenueStrip() {
  return request('/api/venue-dashboard/strip');
}

// The owner's live 0-100 number.
export async function getVenueBusyNow() {
  return request('/api/venue-dashboard/busy-now');
}
export async function updateVenueBusyNow(percent) {
  return request('/api/venue-dashboard/busy-now', { method: 'POST', body: JSON.stringify({ percent }) });
}
export async function clearVenueBusyNow() {
  return request('/api/venue-dashboard/busy-now', { method: 'DELETE' });
}

// Deterministic weekly summary — SQL aggregates over the venue's own rows,
// nothing modelled, nothing invented.
export async function getVenueThisWeek() {
  return request('/api/venue-dashboard/this-week');
}

// Roost's T0 insight cards (components/VenueInsightCards.js).
export async function getVenueAdvisorCards() {
  return request('/api/venue/advisor/cards', { timeout: AI_TIMEOUT_MS });
}

// Roost, the venue advisor's chat surface (components/VenueAdvisorChat.js).
export async function getAdvisorQuestions() {
  return request('/api/venue/advisor/questions');
}

// Do not add a free-text parameter here; free text has its own door below.
const ADVISOR_ANSWER_MODES = ['refusal', 'template', 'phrased', 'advice', 'small_talk'];
function advisorAnswerMode(data) {
  const mode = data && data.mode;
  return ADVISOR_ANSWER_MODES.includes(mode) ? mode : 'unknown';
}

function advisorVia(opts) {
  return opts && opts.via === 'follow_up' ? { via: 'follow_up' } : {};
}

export async function askAdvisor(intentId, opts = {}) {
  const data = await request('/api/venue/advisor/ask', {
    method: 'POST',
    body: JSON.stringify({ intentId }),
    // Roost is charged before it runs and never refunds, so a client that gives up early
    // does not save money, it throws the answer away.
    timeout: AI_TIMEOUT_MS,
  });
  // Which chip, because the intent id is a fixed key from a registry in this repo and not
  // anything a person typed.
  track('roost_question_asked', { kind: 'chip', intent: String(intentId || 'unknown').slice(0, 64), answer: advisorAnswerMode(data), ...advisorVia(opts) });
  return data;
}

// The typed path. One question, answered as exactly one of three things, and
// the response says which: a grounded answer built from this venue's facts, a
// labeled piece of general operating advice, or a refusal naming what is
// missing. ADVISOR_FREETEXT_ENABLED gates it on the server and defaults ON, so
// /questions reports freeText true on an ordinary deploy; the component still
// asks, because the answer decides whether the field it always draws is live or
// drawn quiet with the reason under it.
export async function askAdvisorQuestion(question, opts = {}) {
  const previous = opts && opts.previous && typeof opts.previous === 'object' ? opts.previous : null;
  const data = await request('/api/venue/advisor/question', {
    method: 'POST',
    body: JSON.stringify(previous ? { question, previous } : { question }),
    // Two sequential model calls at up to 30 s each; see askAdvisor.
    timeout: AI_TIMEOUT_MS,
  });
  // NOT the question, and not the answer text either.
  track('roost_question_asked', { kind: 'typed', answer: advisorAnswerMode(data), ...advisorVia(opts) });
  return data;
}

// Recorded beside Birdie's answer under /api/ai, because the advisor route
// has no write path. POST /api/venue/advisor/question refuses with
// ROOST_CONSENT_REQUIRED until it is given; GET /questions reports it as
// `aiConsent`.
export async function grantRoostConsent() {
  return request('/api/ai/roost-consent', { method: 'POST' });
}
export async function withdrawRoostConsent() {
  return request('/api/ai/roost-consent', { method: 'DELETE' });
}

// Shareable guest invite link for a flock (guests RSVP + vote, no account).
export async function createFlockInviteLink(flockId, regenerate = false, { quiet = false } = {}) {
  const data = await request(`/api/flocks/${flockId}/invite-link`, {
    method: 'POST',
    body: JSON.stringify({ regenerate }),
  });
  if (!quiet) track('invite_link_created', { regenerate });
  return data;
}

// The invite page's primary action, and the only authenticated route on the
// guest surface. Answers { flockId, flockName, joined }, where `joined: false`
// means the caller was already a member and should simply be taken to the chat.
export async function joinFlockByInviteToken(token, guestToken) {
  // Optional, and never load-bearing: the server hides on a UUID match and quietly
  // ignores anything else.
  const data = await request(`/api/guest/${encodeURIComponent(token)}/join`, {
    method: 'POST',
    ...(guestToken ? { body: JSON.stringify({ guestToken }) } : {}),
  });
  track('invite_link_joined', { already_member: data?.joined === false });
  return data;
}

export async function getCurrentUser() {
  const data = await request('/api/auth/me');
  rememberSignedInUser(data && (data.user || data));
  return data;
}

// POST /api/auth/logout requires the bearer token, takes this device's push
// token as { pushToken } and its refresh credential as { refreshToken } when
// there are ones, and answers { message }. The access-token half is advisory
// (access tokens carry no per-session id, so revoking one would have to bump
// token_version and sign the user out of their laptop too) — but the call is
// made anyway, because the client's job is to declare the session over. The
// other two halves are not advisory: the server retires this sign-in's refresh
// credentials, so nothing left anywhere can renew the session, and deletes
// this device's push registration in the same request, so the next DM or SOS
// for the account does not ring a phone sitting on the sign-in screen.
const LOGOUT_TIMEOUT_MS = 4000;

// Held for the one logout() that follows and cleared by it, so it can never ride along
// with a later session's sign-out.
let signOutPushToken = null;
export function handOverPushTokenForSignOut(token) {
  signOutPushToken = typeof token === 'string' && token.length >= 8 && token.length <= 1024 ? token : null;
}

export async function logout() {
  // Carrying on would retire the other account's refresh credential on the server and
  // wipe its session from this browser, signing out the tab that just signed in.
  if (!storedSessionIsThisTabs()) {
    announceAccountSwitch();
    return;
  }
  const storedToken = getToken();
  const token = storedToken || endedSessionToken;
  endedSessionToken = null;
  const refreshToken = getRefreshToken();
  const pushToken = signOutPushToken;
  signOutPushToken = null;
  const body = {
    ...(pushToken ? { pushToken } : {}),
    ...(refreshToken ? { refreshToken } : {}),
  };
  // Issued before the wipe so it carries a live credential, with the header pinned
  // explicitly so the order of these two lines can never quietly become load-bearing.
  const told = token
    ? request('/api/auth/logout', {
      method: 'POST',
      timeout: LOGOUT_TIMEOUT_MS,
      headers: { Authorization: `Bearer ${token}` },
      ...(Object.keys(body).length > 0 ? { body: JSON.stringify(body) } : {}),
    }).catch(() => null)
    : null;
  // The token that session died holding (endedSessionToken) rides along only so the
  // server can drop the push row; it is not a live session.
  clearLocalSession({ keepInviteHandoff: !storedToken && !sessionSeenLive });
  if (told) await told;
}

// Flock Pro — { isPremium, paywallEnabled, birdie: { limit, used, remaining } }.
export async function getEntitlements() {
  return request('/api/entitlements');
}

// The Pro and Roost billing calls below refuse without asking the server in a
// build that does not sell them (lib/purchasesBuild.js). Nothing in that build
// calls them; this keeps the routes out of it as well. With
// REACT_APP_PURCHASES=off that is every one of them. The App Store build
// (iap) sells Flock Pro through Apple only, so it keeps the two it needs, the
// status read (the You tab's Flock Pro row asks it whether a subscriber's Pro
// came from the App Store, to offer Apple's Manage) and the sync after an App
// Store purchase, and refuses Stripe's checkout, cancel, resume, portal and
// confirm calls and all of Roost's.
function purchasesOffInThisBuild() {
  const err = new Error('This is not available in the app.');
  err.code = 'PURCHASES_OFF';
  return Promise.reject(err);
}

// Flock Pro bought on the web (backend/routes/pro.js). Stripe is the checkout,
// RevenueCat stays the one record of who is Pro, so /status and /api/entitlements
// agree once the purchase has been told to RevenueCat.
//
// GET /api/pro/status -> { isPremium, checkoutAvailable, plans, trialDays,
// taxAdded, canManageWeb, hasWebSubscription, cancelAtPeriodEnd, periodEnd }.
export async function getProStatus() {
  if (!(process.env.REACT_APP_PURCHASES !== 'off')) return purchasesOffInThisBuild();
  return request('/api/pro/status');
}

// POST /api/pro/sync -> { isPremium }. After an App Store purchase or restore:
// the server asks RevenueCat for this account's state and writes it, so a
// purchase whose webhook never arrived is still put right. A 503 means "not
// yet"; the caller keeps polling /api/entitlements either way.
export async function syncProFromStore() {
  if (!(process.env.REACT_APP_PURCHASES !== 'off')) return purchasesOffInThisBuild();
  return request('/api/pro/sync', { method: 'POST', retry: false });
}

// POST /api/pro/checkout { plan } -> { url } of a Stripe hosted checkout.
// 409 ALREADY_PRO / ALREADY_SUBSCRIBED and 503 CHECKOUT_OFF arrive as
// err.code. retry: false because a replay would open a second session.
export async function startProCheckout(plan, options = {}) {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  const body = { plan };
  if (options.from) body.from = options.from;
  if (options.from === 'forecast' && options.place) body.place = options.place;
  if (options.code) body.code = options.code;
  return request('/api/pro/checkout', {
    method: 'POST',
    body: JSON.stringify(body),
    retry: false,
  });
}

// POST /api/pro/cancel and /resume -> { cancelAtPeriodEnd, periodEnd }. Flock's
// own buttons for a web subscription, since Stripe's portal is for adults.
export async function cancelProSubscription() {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/pro/cancel', { method: 'POST', retry: false });
}

export async function resumeProSubscription() {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/pro/resume', { method: 'POST', retry: false });
}

// POST /api/pro/portal -> { url } of the Stripe customer portal, where a web
// subscriber cancels or changes their card. 404 NO_WEB_SUBSCRIPTION when this
// account never bought on the web.
export async function openProPortal() {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/pro/portal', { method: 'POST', retry: false });
}

// POST /api/pro/confirm { sessionId } after Stripe sends the buyer back to
// /app?pro=success&session_id=cs_... -> { complete, isPremium }.
export async function confirmProCheckout(sessionId) {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/pro/confirm', {
    method: 'POST',
    body: JSON.stringify({ sessionId }),
    retry: false,
  });
}

// Roost bought on the web by a verified venue (backend/routes/venueBilling.js).
//
// GET /api/venue-billing/status -> { billingEnabled, checkoutAvailable, plans,
// trialDays, taxAdded, verified, tier, source, status, expiresAt, canManage }.
export async function getVenueBillingStatus() {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/venue-billing/status');
}

// POST /api/venue-billing/checkout { plan } -> { url }. 409 VENUE_NOT_VERIFIED,
// ALREADY_SUBSCRIBED, PLAN_ALREADY_GRANTED and 503 CHECKOUT_OFF arrive as
// err.code. retry: false because a replay would open a second session.
export async function startVenueCheckout(plan) {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/venue-billing/checkout', {
    method: 'POST',
    body: JSON.stringify({ plan }),
    retry: false,
  });
}

// POST /api/venue-billing/portal -> { url } of the Stripe customer portal.
export async function openVenuePortal() {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/venue-billing/portal', { method: 'POST', retry: false });
}

// POST /api/venue-billing/confirm { sessionId } after Stripe sends the owner
// back to /app?venue_billing=success&session_id=cs_... -> { complete, tier }.
export async function confirmVenueCheckout(sessionId) {
  if (!(process.env.REACT_APP_PURCHASES !== 'off' && process.env.REACT_APP_PURCHASES !== 'iap')) return purchasesOffInThisBuild();
  return request('/api/venue-billing/confirm', {
    method: 'POST',
    body: JSON.stringify({ sessionId }),
    retry: false,
  });
}

// THE B2B SURFACE HAD NO INSTRUMENTATION AT ALL, and it is the revenue story.
export async function checkVenueClaim(placeId) {
  return request(`/api/venue-profile/claim?placeId=${encodeURIComponent(placeId)}`);
}

export async function createVenueProfile(data) {
  const created = await request('/api/venue-profile', { method: 'POST', body: JSON.stringify(data) });
  // The request field is `googlePlaceId` (the onboarding state in App.js and
  // the validator in backend/routes/venueProfile.js both use that spelling);
  // `google_place_id` is the COLUMN. Reading the column name off the request
  // body would have made this property false for every owner who did claim a
  // real place, which is a chart that says the opposite of the truth.
  const claimed = data && (data.googlePlaceId || data.google_place_id);
  track('venue_profile_created', { has_place: !!claimed });
  return created;
}

export async function getVenueProfile() {
  return request('/api/venue-profile');
}

export async function updateVenueProfile(data) {
  return request('/api/venue-profile', { method: 'PUT', body: JSON.stringify(data) });
}

// The owner's half of verification.
export async function requestVenueVerification() {
  const data = await request('/api/venue-profile/request-verification', { method: 'POST' });
  // The button that did not exist until 2026-08-21. Whether it is ever pressed
  // is how anyone finds out if the dead end is really closed.
  track('venue_verification_requested', {});
  return data;
}

// Venue dashboard CRUD
export async function getVenuePromotions() {
  return request('/api/venue-dashboard/promotions');
}
export async function createVenuePromotion(data) {
  return request('/api/venue-dashboard/promotions', { method: 'POST', body: JSON.stringify(data) });
}
export async function updateVenuePromotion(id, data) {
  return request(`/api/venue-dashboard/promotions/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}
export async function deleteVenuePromotion(id) {
  return request(`/api/venue-dashboard/promotions/${id}`, { method: 'DELETE' });
}

export async function getVenueEvents() {
  return request('/api/venue-dashboard/events');
}
export async function createVenueEvent(data) {
  return request('/api/venue-dashboard/events', { method: 'POST', body: JSON.stringify(data) });
}
export async function updateVenueEvent(id, data) {
  return request(`/api/venue-dashboard/events/${id}`, { method: 'PUT', body: JSON.stringify(data) });
}
export async function deleteVenueEvent(id) {
  return request(`/api/venue-dashboard/events/${id}`, { method: 'DELETE' });
}

export async function getIncomingFlocks() {
  return request('/api/venue-dashboard/incoming-flocks');
}

// `before` is the previous page's nextBefore, for the page below it.
export async function getVenueReviews(before) {
  return request(`/api/venue-dashboard/reviews${before ? `?before=${encodeURIComponent(before)}` : ''}`);
}
export async function replyToReview(id, reply) {
  return request(`/api/venue-dashboard/reviews/${id}/reply`, { method: 'POST', body: JSON.stringify({ reply }) });
}
export async function submitVenueReview(googlePlaceId, rating, text) {
  return request('/api/venue-dashboard/submit-review', { method: 'POST', body: JSON.stringify({ googlePlaceId, rating, text }) });
}
export async function getPublicReviews(placeId) {
  return request(`/api/venue-dashboard/public-reviews/${encodeURIComponent(placeId)}`);
}
export async function getPublicPromotions(placeId) {
  return request(`/api/venue-dashboard/public-promotions/${encodeURIComponent(placeId)}`);
}
// A verified venue's upcoming events, soonest first, for the venue card's "Happening
// here" list.
export async function getPublicEvents(placeId) {
  return request(`/api/venue-dashboard/public-events/${encodeURIComponent(placeId)}`);
}

export function isLoggedIn() {
  return !!getToken();
}

// `phone` rides the same PUT. It is the ONLY way a number reaches the account
// (signup deliberately does not accept one), and without a number on file the
// phone-discovery switch has nothing to hash, so this is what makes that switch
// reachable at all. An untouched field is spelled `undefined` and falls out of
// JSON.stringify, so it never rewrites the stored value.
export async function updateProfile({ name, email, phone, bio, current_password, new_password }) {
  const data = await request('/api/users/profile', {
    method: 'PUT',
    body: JSON.stringify({ name, email, phone, bio, current_password, new_password }),
  });
  // A password change bumps token_version and the server mints a replacement session in
  // the same answer.
  if (data && typeof data.token === 'string' && data.token) storeSession(data);
  return data;
}

// POST /api/auth/logout-all bumps token_version: every device is signed out,
// this one included. Built and tested long before anything called it.
export async function logoutAll({ account } = {}) {
  return request('/api/auth/logout-all', { method: 'POST', ...(account !== undefined ? { account } : {}) });
}

// GET /api/auth/me (what `getCurrentUser` reads, and what the app's `authUser`
// is) does not select that column, so a Settings switch drawn from `authUser`
// would read Off for somebody who is findable. This is the read that tells the
// truth about it.
export async function getUserProfile() {
  return request('/api/users/profile');
}

// The person card behind a tap on someone's face: id, name, photo, bio.
export async function getUserCard(id) {
  return request(`/api/users/${id}/card`);
}

// Flocks
export async function getFlocks() {
  return request('/api/flocks');
}

export async function getFlock(id) {
  return request(`/api/flocks/${id}`);
}

export async function createFlock({ name, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, event_time, invited_user_ids, budget_enabled, budget_context, ghost_mode_enabled }) {
  const data = await request('/api/flocks', {
    method: 'POST',
    body: JSON.stringify({ name, venue_name, venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url, event_time, invited_user_ids, budget_enabled, budget_context, ghost_mode_enabled }),
  });
  track('flock_created', { has_venue: !!venue_name, invited_count: invited_user_ids?.length || 0 });
  return data;
}

export async function deleteFlock(id) {
  return request(`/api/flocks/${id}`, { method: 'DELETE' });
}

// Completed and cancelled flocks, newest first.
export async function getFlockHistory() {
  return request('/api/flocks/history');
}

// "Do it again": clone a finished flock into a fresh one.
export async function rerunFlock(id, { event_time } = {}) {
  const data = await request(`/api/flocks/${id}/rerun`, {
    method: 'POST',
    body: JSON.stringify({ event_time }),
  });
  track('flock_rerun', {});
  return data;
}

// The nullish stripping is not cosmetic. backend/routes/flocks.js validates
// with express-validator v7, whose .optional() skips `undefined` only — it
// does NOT skip `null`. Sending `venue_latitude: null` (which the old App.js
// code did on every venue with no coordinates) fails isFloat() and the whole
// request comes back 400 with nothing saved. Omit the key instead.
function withoutNullish(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}

// venue: { name, addr, place_id, lat, lng, rating, photo_url }
// Resolves to the updated flock row. Throws on any non-2xx.
export async function saveFlockVenue(flockId, venue = {}) {
  return request(`/api/flocks/${flockId}`, {
    method: 'PUT',
    body: JSON.stringify(withoutNullish({
      venue_name: venue.name,
      venue_address: venue.addr,
      venue_id: venue.place_id,
      venue_latitude: venue.lat,
      venue_longitude: venue.lng,
      venue_rating: venue.rating,
      venue_photo_url: venue.photo_url,
      status: venue.status,
    })),
  });
}

// Set or change a flock's time. Same PUT /api/flocks/:id, same creator-only
// rule; `eventTime` must be ISO 8601 or the server answers 400.
export async function setFlockEventTime(flockId, eventTime) {
  return request(`/api/flocks/${flockId}`, {
    method: 'PUT',
    body: JSON.stringify({ event_time: eventTime }),
  });
}

/* Shared pins: anyone in the thread can pin, up to three, and everyone sees them. */
export async function pinFlockMessage(flockId, messageId) {
  const data = await request(`/api/flocks/${flockId}/pins`, {
    method: 'POST',
    body: JSON.stringify({ message_id: messageId }),
  });
  return Array.isArray(data?.pins) ? data.pins : [];
}

export async function unpinFlockMessage(flockId, messageId) {
  const data = await request(`/api/flocks/${flockId}/pins/${messageId}`, { method: 'DELETE' });
  return Array.isArray(data?.pins) ? data.pins : [];
}

// Move a flock through its lifecycle. Statuses match the server's enum
// exactly; anything else is rejected here rather than spending a round trip.
const FLOCK_STATUSES = ['planning', 'confirmed', 'completed', 'cancelled'];

// "Nurturing friendship, one flock at a time" is the promise on the landing page, and
// this is the event that tests it.
export async function setFlockStatus(flockId, status) {
  if (!FLOCK_STATUSES.includes(status)) {
    throw new Error(`Unknown flock status: ${status}`);
  }
  const data = await request(`/api/flocks/${flockId}`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  });
  track('flock_status_set', { status });
  return data;
}

export async function leaveFlock(id) {
  return request(`/api/flocks/${id}/leave`, { method: 'POST' });
}

// A count and nothing else.
export async function inviteToFlock(flockId, userIds) {
  const data = await request(`/api/flocks/${flockId}/invite`, {
    method: 'POST',
    body: JSON.stringify({ user_ids: userIds }),
  });
  track('invite_sent', { count: Array.isArray(userIds) ? userIds.length : 0 });
  return data;
}

// Does an invited person ever answer?
export async function acceptFlockInvite(flockId, guestTokens) {
  const carried = Array.isArray(guestTokens) ? guestTokens.filter((t) => typeof t === 'string' && t) : [];
  const data = await request(`/api/flocks/${flockId}/join`, {
    method: 'POST',
    ...(carried.length > 0 ? { body: JSON.stringify({ guestTokens: carried }) } : {}),
  });
  track('flock_rsvp', { response: 'yes', surface: 'member' });
  return data;
}

export async function declineFlockInvite(flockId) {
  const data = await request(`/api/flocks/${flockId}/decline`, { method: 'POST' });
  track('flock_rsvp', { response: 'no', surface: 'member' });
  return data;
}

// This is the only measurement behind the reliability score, and the whole anti-flake
// claim rests on it.
export async function submitAttendance(flockId, attendance) {
  const data = await request(`/api/flocks/${flockId}/attendance`, {
    method: 'POST',
    body: JSON.stringify({ attendance }),
  });
  const marks = Array.isArray(attendance) ? attendance : [];
  track('attendance_marked', { party_size: marks.length, attended: marks.filter((m) => m && m.attended).length });
  return data;
}

export async function getAdminAnalytics() {
  return request('/api/admin/analytics');
}

// Admin only, gated server side by requireAdmin on the whole admin router, so this is the
// only reader and there is no client-side check worth writing here.
export async function getAdminCosts() {
  return request('/api/admin/costs');
}

// Server validates the id against costModel.RECONCILED, the amount, and the date; the
// response carries the merged block the panel then re-renders.
export async function saveAdminReconciled({ id, usdPerMonth, asOf, note }) {
  return request('/api/admin/costs/reconciled', {
    method: 'POST',
    body: JSON.stringify({ id, usdPerMonth, asOf, note }),
  });
}

// The owner's money hub (the admin Overview tab).
export async function getAdminMoneyHub({ refresh = false } = {}) {
  return request(`/api/admin/money${refresh ? '?refresh=1' : ''}`, { timeout: 45000 });
}

// The expense list (migration 080): the bills costModel.js does not carry.
export async function createAdminExpense(expense) {
  return request('/api/admin/expenses', {
    method: 'POST',
    body: JSON.stringify(expense),
  });
}

export async function updateAdminExpense(id, expense) {
  return request(`/api/admin/expenses/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(expense),
  });
}

export async function deleteAdminExpense(id) {
  return request(`/api/admin/expenses/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// The expense list as CSV text, with the file name to save it under.
export async function exportAdminExpenses() {
  return request('/api/admin/expenses/export');
}

// A pasted list, all or nothing: the server checks every row before it writes
// any, and a bill already on the list is updated rather than added twice.
export async function importAdminExpenses(expenses) {
  return request('/api/admin/expenses/import', {
    method: 'POST',
    body: JSON.stringify({ expenses }),
  });
}

// A receipt the owner's Gmail forwarded from a vendor the expense list has never seen
// waits on the hub, counted nowhere (backend/services/ receiptInbox.js).
export async function confirmAdminEmailReceipt(id, { kind } = {}) {
  return request(`/api/admin/email-receipts/${encodeURIComponent(id)}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ kind }),
  });
}

export async function dismissAdminEmailReceipt(id) {
  return request(`/api/admin/email-receipts/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

// Admin access keys (backend/middleware/adminKeys.js): the keys a tool on the owner's
// computer uses for the admin routes.
export async function getAdminKeys() {
  return request('/api/admin/keys');
}

export async function revokeAdminKey(id) {
  return request(`/api/admin/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// Venue votes — member votes carry voter identities, guest-link votes are
// folded in as guest_count only.
export async function getFlockVotes(flockId) {
  return request(`/api/flocks/${flockId}/votes`);
}

// Does the mechanic the product is named for get used?
export async function voteForVenue(flockId, venueName, venueId) {
  const data = await request(`/api/flocks/${flockId}/vote`, {
    method: 'POST',
    body: JSON.stringify({ venue_name: venueName, venue_id: venueId || undefined }),
  });
  track('venue_vote_cast', { surface: 'member' });
  return data;
}

export async function clearVenueVote(flockId) {
  return request(`/api/flocks/${flockId}/vote`, { method: 'DELETE' });
}

// Messages. `before` is the same message-id cursor the DM read uses; see the
// note on getDMs.
export async function getMessages(flockId, { before } = {}) {
  const q = before ? `?before=${encodeURIComponent(before)}` : '';
  return request(`/api/flocks/${flockId}/messages${q}`);
}

// One message's reactions, as the server holds them for this reader.
export async function getFlockMessageReactions(flockId, messageId) {
  const before = Number(messageId) + 1;
  const data = await request(`/api/flocks/${flockId}/messages?before=${encodeURIComponent(before)}&limit=1`);
  const row = (data?.messages || []).find((m) => Number(m.id) === Number(messageId));
  return row ? (Array.isArray(row.reactions) ? row.reactions : []) : null;
}

// The full-size original behind a history thumbnail. History withholds
// image_url when a thumb exists (routes/messages.js documents the saving);
// these are the membership-gated reads that return it when a person actually
// asks for the photo, so full quality is one tap away instead of gone.
export async function getFlockMessageImage(flockId, messageId) {
  return request(`/api/flocks/${flockId}/messages/${messageId}/image`);
}

export async function getDmMessageImage(messageId) {
  return request(`/api/dm/messages/${messageId}/image`);
}

// Unsend. Sender-only on the server (the UPDATE's own predicate), a
// tombstone rather than a delete so reported messages stay evidence.
export async function unsendFlockMessage(flockId, messageId) {
  return request(`/api/flocks/${flockId}/messages/${messageId}`, { method: 'DELETE' });
}

export async function unsendDm(messageId) {
  return request(`/api/dm/messages/${messageId}`, { method: 'DELETE' });
}

// Advance this member's flock read cursor (migration 056). Monotonic on the
// server, so calling with a stale id is a harmless no-op.
export async function markFlockRead(flockId, lastMessageId) {
  return request(`/api/flocks/${flockId}/read`, {
    method: 'PUT',
    body: JSON.stringify({ lastMessageId }),
  });
}

// Two calls that look alike and mean different things, so it is worth being as
// blunt here as backend/routes/messages.js is at the routes themselves.
//
// These are the FALLBACK. The socket pair (sendFlockOpen / sendDmOpen in
// services/socket.js) is the normal path, and App.js reaches for these only
// when the emit answers false, which is the same shape pinDmVenue and the DM
// reaction helpers already use. Both routes are idempotent: the flock one takes
// GREATEST of the watermark, and the DM one's predicate is `opened_at IS NULL`,
// so a repeat opens nothing and says so with an empty list.
export async function markFlockOpened(flockId, lastMessageId) {
  return request(`/api/flocks/${flockId}/opened`, {
    method: 'PUT',
    body: JSON.stringify({ lastMessageId }),
  });
}

// A message carries text, an image, or both.
const MESSAGE_KINDS = ['text', 'image', 'venue'];
function messageKind(opts) {
  const kind = opts && opts.message_type;
  if (MESSAGE_KINDS.includes(kind)) return kind;
  return opts && opts.image_url ? 'image' : 'text';
}

/*
   sendMessage() and sendDM() below are the HTTP FALLBACK. App.js emits over
   the socket first and only reaches these two when `socket.connected` is false
   or the emit itself returned false, so a capture that lived only in here
   fired on the bad-network path and nowhere else. `flock_message_sent` and
   `dm_sent` therefore read on a dashboard as message volume while measuring
   how often the websocket was down, which is the one number that moves in the
   opposite direction from the thing the name promises.
*/
export function trackFlockMessageSent(opts) {
  track('flock_message_sent', { kind: messageKind(opts), transport: 'socket' });
}

export function trackDmSent(opts) {
  track('dm_sent', { kind: messageKind(opts), transport: 'socket' });
}

export async function sendMessage(flockId, text, opts = {}) {
  const sent = await request(`/api/flocks/${flockId}/messages`, {
    method: 'POST',
    // A message carrying a photo IS an upload: the image travels in the body as a data:
    // URL.
    timeout: opts.image_url ? UPLOAD_TIMEOUT_MS : undefined,
    body: JSON.stringify({
      message_text: text || '',
      message_type: opts.message_type || 'text',
      venue_data: opts.venue_data || undefined,
      image_url: opts.image_url || undefined,
      thumb_url: opts.thumb_url || undefined,
      reply_to_id: opts.reply_to_id || undefined,
      // The socket twin's echo token, the same on both transports: the reply and the
      // sender's other devices carry it back, and App.js settles the one bubble that sent
      // it.
      client_id: opts.client_id || undefined,
    }),
  });
  track('flock_message_sent', { kind: messageKind(opts), transport: 'http' });
  return sent;
}

export async function addReaction(messageId, emoji) {
  return request(`/api/messages/${messageId}/react`, {
    method: 'POST',
    body: JSON.stringify({ emoji }),
  });
}

// The other half. POST is add-only (ON CONFLICT DO NOTHING server side), so
// without this a reaction on a flock message could never be taken back: tap a
// heart by accident and it was permanent. DMs have had both halves since they
// shipped, so the same gesture behaved two different ways in the same app.
export async function removeReaction(messageId, emoji) {
  return request(`/api/messages/${messageId}/react/${encodeURIComponent(emoji)}`, {
    method: 'DELETE',
  });
}

// DMs
export async function getDMConversations() {
  return request('/api/dm');
}

/**
 * THE TWO LISTS THE FIRST SCREEN DRAWS, ASKED FOR BESIDE /api/auth/me.
 */
const BOOT_READ_TTL_MS = 10000;
// Each loader takes its read once, at its first call, which is the one at mount; every
// later call (a refresh, a retry, the way back to the app) reads fresh.
const BOOT_READERS = {
  flocks: getFlocks,
  dms: getDMConversations,
  userStats: getUserStats,
  pendingRequests: getPendingRequests,
  myAvailability: getMyAvailability,
  friendsAvailability: getFriendsAvailability,
  entitlements: getEntitlements,
  profile: getUserProfile,
  blocks: getBlockedUsers,
  trustedContacts: getTrustedContacts,
};
let bootReads = null;

export function primeBootReads() {
  bootReads = null;
  const token = getToken();
  if (!token) return;
  const reads = {};
  Object.keys(BOOT_READERS).forEach((key) => {
    const promise = BOOT_READERS[key]();
    // Held, not awaited: a read nobody ends up taking (a boot refused with a 403, a
    // session that ends first) must not surface as an unhandled rejection.
    promise.catch(() => {});
    reads[key] = promise;
  });
  bootReads = { at: Date.now(), token, reads };
}

export function takeBootRead(key) {
  const held = bootReads;
  if (!held || !held.reads[key]) return null;
  const promise = held.reads[key];
  delete held.reads[key];
  if (Date.now() - held.at > BOOT_READ_TTL_MS || getToken() !== held.token) return null;
  return promise.catch((err) => (err && err.status ? Promise.reject(err) : BOOT_READERS[key]()));
}

export function dropBootReads() {
  bootReads = null;
}

// `before` is a message-id cursor: the route answers with the newest rows
// STRICTLY OLDER than it. It has been implemented, ordered on the cursor column
// and commented at length in backend/routes/messages.js since the query
// reliability round, and nothing has ever sent it, so every DM thread in the
// app was the newest 50 messages with no way back past them, however long the
// conversation. Same cursor on the flock-message twin below.
export async function getDMs(userId, { before } = {}) {
  const q = before ? `?before=${encodeURIComponent(before)}` : '';
  return request(`/api/dm/${userId}${q}`);
}

// The DM twin already forwarded `image_url`; the rest of the body is normalised to match
// sendMessage above so the two transports and the two surfaces cannot drift.
export async function sendDM(userId, text, opts = {}) {
  const sent = await request(`/api/dm/${userId}`, {
    method: 'POST',
    timeout: opts.image_url ? UPLOAD_TIMEOUT_MS : undefined,
    body: JSON.stringify({
      message_text: text || '',
      message_type: opts.message_type || 'text',
      venue_data: opts.venue_data || undefined,
      image_url: opts.image_url || undefined,
      thumb_url: opts.thumb_url || undefined,
      reply_to_id: opts.reply_to_id || undefined,
      // See sendMessage above.
      client_id: opts.client_id || undefined,
    }),
  });
  track('dm_sent', { kind: messageKind(opts), transport: 'http' });
  return sent;
}

// PUT /api/dm/:messageId/read has existed and been hardened for rounds with no
// caller at all, which is why a DM that arrived while its thread was OPEN stayed
// unread in the database forever: GET /api/dm/:userId marks read as a side
// effect of fetching history, so it can only ever cover what was already there
// when the screen opened. The badge came back on the next reload for a message
// the user had watched land. App.js calls this per arriving message now.
export async function markDmRead(messageId) {
  return request(`/api/dm/${messageId}/read`, { method: 'PUT' });
}

// The DM half of the opened receipt.
export async function markDmOpened(userId, lastMessageId) {
  return request(`/api/dm/${userId}/opened`, {
    method: 'PUT',
    body: JSON.stringify(lastMessageId == null ? {} : { lastMessageId }),
  });
}

export async function addDmReaction(dmId, emoji) {
  return request(`/api/dm/messages/${dmId}/react`, { method: 'POST', body: JSON.stringify({ emoji }) });
}

export async function removeDmReaction(dmId, emoji) {
  return request(`/api/dm/messages/${dmId}/react/${encodeURIComponent(emoji)}`, { method: 'DELETE' });
}

// PUT /api/dm/:userId/pinned-venue has existed since the pin shipped and no
// client ever called it: the pin went over the socket or nowhere. This is the
// fallback App.js uses when the socket answers false.
export async function pinDmVenue(userId, v) {
  return request(`/api/dm/${userId}/pinned-venue`, {
    method: 'PUT',
    body: JSON.stringify({
      venue_name: v.name,
      venue_address: v.addr || undefined,
      venue_id: v.place_id || undefined,
      venue_rating: Number.isFinite(v.rating) ? v.rating : undefined,
      venue_photo_url: v.photo_url || undefined,
    }),
  });
}

/* dm_pinned_venues upserts on the pair, so a pin could be replaced forever and never
   cleared. */
export async function unpinDmVenue(userId) {
  return request(`/api/dm/${userId}/pinned-venue`, { method: 'DELETE' });
}

export async function getDmVenueVotes(userId) {
  return request(`/api/dm/${userId}/venue-votes`);
}

// A DM venue vote is the same funnel step as a flock vote, cast through a third
// door. voteForVenue reports surface: 'member' and the guest page reports
// surface: 'guest'; this is surface: 'dm'. The venue name and the place id that
// ride in the body stay OUT of the event for the reason voteForVenue names: an
// identified event carrying the venue is a record of where a specific teenager
// is going tonight. App.js casts DM votes over the socket (socket.js
// dmVoteVenue) and this REST helper is the unused fallback, so trackDmVenueVote
// below is what the socket cast site calls; both report the one venue_vote_cast
// the funnel counts.
export async function voteDmVenue(userId, venueName, venueId) {
  const data = await request(`/api/dm/${userId}/venue-votes`, { method: 'POST', body: JSON.stringify({ venue_name: venueName, venue_id: venueId }) });
  track('venue_vote_cast', { surface: 'dm' });
  return data;
}

// The socket-path tracker for a DM venue vote, the same shape sendDM and
// trackDmSent have. App.js emits dm_vote_venue over the websocket and never
// calls voteDmVenue above, so a capture that lived only in that REST helper
// would never fire, which is exactly the flock_message_sent mistake. Called at
// the moment a vote is cast, never on an unvote.
export function trackDmVenueVote() {
  track('venue_vote_cast', { surface: 'dm' });
}

export async function getDmPinnedVenue(userId) {
  return request(`/api/dm/${userId}/pinned-venue`);
}

// Resolve relative photo URLs to full backend URLs
function resolvePhotoUrl(url) {
  if (url && url.startsWith('/api/')) return `${BASE_URL}${url}`;
  return url;
}

// Venues
export async function searchVenues(query, location, { signal } = {}) {
  let endpoint = `/api/venues/search?query=${encodeURIComponent(query)}`;
  if (location) endpoint += `&location=${encodeURIComponent(location)}`;
  // retry: false. This is a GET, but every call bills a paid Google Places
  // request server-side (backend/routes/venues.js), so the automatic
  // 502/503/504 retry would spend two more paid searches on one flaky tap. A
  // failed search surfaces its error once and the user decides whether to try
  // again, the same reason exportMyData and the NFC check-in opt out.
  const data = await request(endpoint, signal ? { retry: false, signal } : { retry: false });
  if (data.venues) {
    data.venues = data.venues.map(v => ({ ...v, photo_url: resolvePhotoUrl(v.photo_url) }));
  }
  return data;
}

// A place tapped on the Discover map (a glyph the basemap draws from street
// zoom) turned into a Google place id, so it opens like a search result.
// retry: false for the same reason as searchVenues: an uncached lookup spends a
// unit of the caller's Places allowance, so a flaky tap fails once and the
// person taps again if they want to.
export async function resolveMapPlace({ name, lat, lng }) {
  const qs = `name=${encodeURIComponent(name)}&lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`;
  return request(`/api/venues/resolve-poi?${qs}`, { retry: false });
}

export async function getVenueDetails(placeId) {
  // retry: false, same reason as searchVenues: /api/venues/details is a paid
  // Google Places Details call, so an automatic retry buys a duplicate bill,
  // not a better answer.
  const data = await request(`/api/venues/details?place_id=${encodeURIComponent(placeId)}`, { retry: false });
  if (data.venue && data.venue.photos) {
    data.venue.photos = data.venue.photos.map(url => resolvePhotoUrl(url));
  }
  // photo_url as well as photos. searchVenues resolves this key and this one
  // did not, so a venue opened from its detail sheet was the one surface in the
  // app holding a RELATIVE proxy path, which renders as a broken image against
  // the web origin rather than the API origin.
  if (data.venue && data.venue.photo_url) {
    data.venue.photo_url = resolvePhotoUrl(data.venue.photo_url);
  }
  return data;
}

export async function uploadProfileImage(file, { account } = {}) {
  // `account` as request() takes it (currentAccount): a caller that waited
  // first holds the upload to the account that asked.
  if (account === null) throw sessionEndedError();
  if (isOffline()) throw connectionError();
  // The same renewal request() does, ahead of time and once after a 401 "Token expired"
  // (see RENEWING THE SESSION).
  refuseIfAccountMoved();
  const madeFor = account !== undefined ? String(account) : accountOf(getToken());
  if (renewalIsDue()) await renewIfDue();
  let token = getToken();
  // The photo would land on whichever account is stored, so a tab whose
  // account was replaced sends nothing (see WHOSE TAB THIS IS).
  refuseIfAccountMoved(token);
  if (madeFor && accountOf(token) !== madeFor) throw sessionEndedError();
  const formData = new FormData();
  formData.append('image', file);
  const send = (bearer) => fetchWithTimeout(`${BASE_URL}/api/users/upload-image`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}` },
    body: formData,
  }, UPLOAD_TIMEOUT_MS);
  let { res, data } = await send(token);
  if (madeFor && accountOf(getToken()) !== madeFor) throw sessionEndedError();
  if (res.status === 401 && token && data && data !== PARSE_FAILED && data.error === 'Token expired') {
    const next = await renewAfterExpiry(token);
    if (madeFor && accountOf(next || getToken()) !== madeFor) throw sessionEndedError();
    if (next) {
      token = next;
      ({ res, data } = await send(token));
      if (madeFor && accountOf(getToken()) !== madeFor) throw sessionEndedError();
    }
  }
  if (!res.ok) throw buildHttpError(res, data === PARSE_FAILED ? null : data, '/api/users/upload-image', !!token);
  // Same 200-but-not-JSON guard as request(): venue wifi portals intercept
  // multipart POSTs too, and never retried for the same reason as above.
  const guardErr = badResponseGuard(res, data, 'POST');
  if (guardErr) throw guardErr;
  return data;
}

export async function saveProfileImageUrl(url, { account } = {}) {
  return request('/api/users/profile-image', {
    method: 'PUT',
    ...(account !== undefined ? { account } : {}),
    body: JSON.stringify({ url }),
  });
}

export async function removeProfileImage({ account } = {}) {
  return request('/api/users/profile-image', { method: 'DELETE', ...(account !== undefined ? { account } : {}) });
}

// Users
export async function searchUsers(query) {
  return request(`/api/users/search?q=${encodeURIComponent(query)}`);
}

export async function getSuggestedUsers() {
  return request('/api/users/suggested');
}

// The device's own zone rides along so the profile streak counts this person's calendar
// days.
export async function getUserStats() {
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* no Intl zone */ }
  return request(tz ? `/api/users/stats?tz=${encodeURIComponent(tz)}` : '/api/users/stats');
}

export async function getUserSettings() {
  return request('/api/users/settings');
}

export async function updateUserSettings(partial) {
  return request('/api/users/settings', {
    method: 'PATCH',
    body: JSON.stringify(partial),
  });
}

// What a refused friend request says in place of the server's "User not found".
// routes/friends.js answers a spent probe budget (twenty requests to strangers
// an hour), a blocked pair, a banned account and a missing one with that same
// 404, on purpose: a sentence that told them apart would be the enumeration
// signal the budget exists to close. But every tap that reaches here starts
// from a person on the screen, and "User not found" about somebody you are
// looking at reads as the app being broken. This is true in every one of
// those cases and tells nobody which.
export const FRIEND_REQUEST_REFUSED = "That friend request didn't send. Try again later.";

export async function sendFriendRequest(userId, first = null) {
  let data;
  try {
    data = await request('/api/friends/request', {
      method: 'POST',
      body: JSON.stringify({ user_id: userId, ...(first ? { message: first.message, client_id: first.client_id } : {}) }),
    });
  } catch (err) {
    // Not userFacing any more, so a caller's own sentence (userMessage's
    // fallback) is what shows; a caller that reads err.message gets this one.
    if (err && err.status === 404) {
      err.message = FRIEND_REQUEST_REFUSED;
      err.userFacing = false;
    }
    throw err;
  }
  // The graph attempted. Count only, never who: the audit's finding was that
  // nothing measured whether the social graph grows at all.
  track('friend_request_sent', {});
  return data;
}

export async function getFriends() {
  return request('/api/friends');
}

export async function acceptFriendRequest(userId) {
  const data = await request('/api/friends/accept', {
    method: 'POST',
    body: JSON.stringify({ user_id: userId }),
  });
  // The graph formed. An edge exists only on accept, so sent and accepted
  // together are the funnel's two halves.
  track('friend_request_accepted', {});
  return data;
}

export async function declineFriendRequest(userId) {
  return request('/api/friends/decline', {
    method: 'POST',
    body: JSON.stringify({ user_id: userId }),
  });
}

export async function removeFriend(userId) {
  return request(`/api/friends/${userId}`, { method: 'DELETE' });
}

// Cancel on a Sent request.
export async function cancelFriendRequest(userId) {
  return request(`/api/friends/request/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

// Where the caller stands with one person: { status, requester_id }, the declined row
// masked as the server always masks it.
export async function getFriendshipStatus(userId) {
  return request(`/api/friends/status/${encodeURIComponent(userId)}`);
}

// { user: { id, name, profile_image_url }, status }, status one of none,
// outgoing, incoming, accepted or self. Read-only and charged to the same
// probe budget as add-by-code, with the same single 404 for a code that names
// nobody (routes/friends.js).
//
// retry: false. A GET, but every attempt that reaches the route is charged to
// the caller's twenty friend probes an hour, so a gateway 504 or an answer lost
// on the way back would cost up to three for one look. The sheet has its own
// Try again, which asks again on purpose.
export async function getFriendByCode(code) {
  return request(`/api/friends/by-code/${encodeURIComponent(code)}`, { retry: false });
}

export async function getPendingRequests() {
  return request('/api/friends/pending');
}

export async function getOutgoingRequests() {
  return request('/api/friends/outgoing');
}

export async function getFriendSuggestions() {
  return request('/api/friends/suggestions');
}

// { code, url, qr }: the account's code, its link for the share sheet, and what the QR
// carries, which the server decides (lib/friendCode.js friendQrText).
export async function getMyFriendCode() {
  return request('/api/friends/my-code');
}

export async function addFriendByCode(code) {
  return request('/api/friends/add-by-code', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function findFriendsByPhone(phones) {
  return request('/api/friends/find-by-phone', {
    method: 'POST',
    body: JSON.stringify({ phones }),
  });
}

// The consent switch behind find-by-phone.
export async function setPhoneDiscovery(enabled) {
  return request('/api/users/phone-discovery', {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}

// "Invites and Quick Add" in Settings: who can add this account to a flock ('everyone' or
// 'friends') and whether Flock suggests it to people who are not its friends.
export async function getPrivacySettings() {
  return request('/api/users/me/privacy');
}

export async function setPrivacySettings(changes) {
  return request('/api/users/me/privacy', {
    method: 'PUT',
    body: JSON.stringify(changes),
  });
}

// Stories
// Product decision 2026-08-14: stories will never get a UI. The backend route
// stays (it works and is tested), but no story surface ships, so this wrapper
// is intentionally uncalled. It is kept rather than deleted because the
// ROUND 22 takedown comment in backend/routes/admin.js and the purpose-string
// comment in frontend/ios/App/App/Info.plist both cite "getStories has zero
// callers" as their checkable evidence, and tests in both suites pin that
// App.js never references it. Do not wire this into App.js.
export async function getStories() {
  return request('/api/stories');
}

// Safety
export async function getTrustedContacts() {
  return request('/api/safety/contacts');
}

export async function addTrustedContact({ name, phone, email, relationship }) {
  return request('/api/safety/contacts', {
    method: 'POST',
    body: JSON.stringify({ name, phone, email, relationship }),
  });
}

export async function updateTrustedContact(id, { name, phone, email, relationship }) {
  return request(`/api/safety/contacts/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ name, phone, email, relationship }),
  });
}

export async function deleteTrustedContact(id) {
  return request(`/api/safety/contacts/${id}`, { method: 'DELETE' });
}

// Safety endpoints get double the default leash.
export async function sendEmergencyAlert({ latitude, longitude, accuracy, includeLocation, followUpTo, fresh, account }) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // fresh is set only by a deliberate press, never by the chase. After "I'm
  // OK" the server holds off an unmarked request with a fix for two minutes,
  // because an older build's untagged chase looks exactly like one; a press
  // marked fresh waits out only the one minute floor (routes/safety.js,
  // STOOD_DOWN_CHASE_HOLD_MS). Sent only when true.
  return request('/api/safety/alert', {
    method: 'POST',
    timeout: 30000,
    ...(account !== undefined ? { account } : {}),
    body: JSON.stringify({
      latitude, longitude, accuracy, includeLocation, timezone, followUpTo,
      ...(fresh === true ? { fresh: true } : {}),
    }),
  });
}

export async function cancelEmergencyAlert({ account } = {}) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return request('/api/safety/alert/cancel', {
    method: 'POST',
    timeout: 30000,
    ...(account !== undefined ? { account } : {}),
    body: JSON.stringify({ timezone }),
  });
}

export async function shareLocationWithContacts({ latitude, longitude, account }) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return request('/api/safety/share-location', {
    method: 'POST',
    timeout: 30000,
    ...(account !== undefined ? { account } : {}),
    body: JSON.stringify({ latitude, longitude, timezone }),
  });
}

// Crowd Intelligence
export async function getCrowdPrediction(placeId) {
  const now = new Date();
  const localHour = now.getHours();
  const localDay = now.getDay();
  const data = await request(`/api/crowd/${encodeURIComponent(placeId)}?localHour=${localHour}&localDay=${localDay}`);
  if (data && data.forecastAccess && data.forecastAccess.locked === true) trackMeterCapped('forecast');
  return data;
}

// `clock` is optional { localHour, localDay } for scoring a moment that is not now, which
// is what a vote for Saturday 9 PM needs.
export async function getCrowdBatch(venues, clock) {
  const now = new Date();
  const localHour = Number.isInteger(clock?.localHour) ? clock.localHour : now.getHours();
  const localDay = Number.isInteger(clock?.localDay) ? clock.localDay : now.getDay();
  return request('/api/crowd/batch', {
    method: 'POST',
    body: JSON.stringify({ venues, localHour, localDay }),
  });
}

export async function getCrowdAlternatives(placeId) {
  const now = new Date();
  return request(`/api/crowd/${encodeURIComponent(placeId)}/alternatives?localHour=${now.getHours()}&localDay=${now.getDay()}`);
}

// day_of_week / hour on a feedback row are bucket keys, and the read side
// (/api/crowd) looks them up with this same device's clock. The backend
// prefers the venue's own timezone from ml_venues, but most venues are not in
// that table, and without a hint it falls back to the server clock, which is
// UTC on Railway: a 9pm Friday report gets filed as 2am Saturday, so the
// Friday-night lookup never finds it and the Saturday lookup finds a crowd
// level from a different part of the week entirely.
//
// snake_case here on purpose: routes/feedback.js validates `local_day` and
// `local_hour`, while the crowd routes take camelCase. A caller that supplies
// its own values keeps them.
//
// The device's zone rides along too, as `time_zone`. A report on a plan
// counts until noon the day after it on the venue's clock when the reporter
// had said yes by an hour after the plan began, the plan was locked in and one
// other member had said yes by then too (routes/feedback.js, the plan window),
// and for a venue the server has no zone for, the phone of someone who was
// there is the best clock it has. The server uses it only when it fits the
// plan venue's longitude (within three hours of its solar time), for that one
// sum, and does not store it. Left off when the runtime cannot answer, or
// answers with something no zone name is; the server then keeps the old 12
// hours. 64 is the server's bound, as for push and Birdie.
export async function submitVenueFeedback(data) {
  const now = new Date();
  const body = { ...data };
  if (body.local_day == null) body.local_day = now.getDay();
  if (body.local_hour == null) body.local_hour = now.getHours();
  if (body.time_zone == null) {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof zone === 'string' && zone.length > 0 && zone.length <= 64) body.time_zone = zone;
    } catch { /* no Intl zone */ }
  }
  const res = await request('/api/feedback', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  track('crowd_feedback', { crowd_level: data.crowd_level });
  return res;
}

// Weather
export async function getWeather(lat, lon) {
  return request(`/api/weather?lat=${lat}&lon=${lon}`);
}

// Budget Matching
// Is anonymous budget matching used, or skipped past? The amount never leaves
// the device for analytics. What a 16-year-old can afford on a Friday is
// exactly the figure backend/routes/budget.js refuses to hand back to their
// own friends, and it is not going to a vendor either.
export async function submitBudget(flockId, { amount, skipped }) {
  const data = await request(`/api/budget/${flockId}/submit`, {
    method: 'POST',
    body: JSON.stringify({ amount, skipped }),
  });
  track('budget_submitted', { skipped: !!skipped });
  return data;
}

export async function getBudgetStatus(flockId) {
  return request(`/api/budget/${flockId}`);
}

// Answers { reconfirmed, count, total, deadline }.
export async function reconfirmFlock(flockId) {
  return request(`/api/flocks/${flockId}/reconfirm`, { method: 'POST' });
}

// The creator starts the budget over (POST /api/budget/:id/reset): every
// answer is deleted and the lock comes off, so the next number the group sees
// is a first publication. The only privacy-safe way off a settled number.
export async function resetBudget(flockId) {
  return request(`/api/budget/${flockId}/reset`, { method: 'POST' });
}

export async function lockBudget(flockId) {
  return request(`/api/budget/${flockId}/lock`, { method: 'POST' });
}

export async function sendBudgetReminder(flockId) {
  return request(`/api/budget/${flockId}/remind`, { method: 'POST' });
}

// Bill Splitting
export async function createBillSplit(flockId, { totalAmount, tipPercent, splitType, paidBy, customShares }) {
  return request(`/api/billing/${flockId}/create`, {
    method: 'POST',
    body: JSON.stringify({ totalAmount, tipPercent, splitType, paidBy, customShares }),
  });
}

export async function getBillSplit(flockId) {
  return request(`/api/billing/${flockId}`);
}

export async function settleShare(flockId) {
  return request(`/api/billing/${flockId}/settle`, { method: 'POST' });
}

export async function unsettleShare(flockId) {
  return request(`/api/billing/${flockId}/unsettle`, { method: 'POST' });
}

// The payer's one-tap nudge to everyone whose share is still unsettled. The
// route is payer-only, refuses a payerless, quarantined or settled bill, and
// allows one per plan an hour (429 inside that). Answers { reminded: n }.
export async function sendBillReminder(flockId) {
  return request(`/api/billing/${flockId}/remind`, { method: 'POST' });
}

export async function ghostCommit(flockId) {
  return request(`/api/billing/${flockId}/ghost-commit`, { method: 'POST' });
}

export async function getVenmoLink(flockId) {
  return request(`/api/billing/${flockId}/venmo-link`);
}

// Venmo Username
export async function updateVenmoUsername(username) {
  return request('/api/users/venmo-username', {
    method: 'PUT',
    body: JSON.stringify({ venmo_username: username }),
  });
}

// Payment Methods (multi-provider)
export async function updatePaymentMethods({ venmo_username, cashapp_cashtag, zelle_identifier }) {
  return request('/api/users/payment-methods', {
    method: 'PUT',
    body: JSON.stringify({ venmo_username, cashapp_cashtag, zelle_identifier }),
  });
}

export async function getPaymentLinks(flockId) {
  return request(`/api/billing/${flockId}/payment-links`);
}

// Express decodes the query before any route reads it, so the wire format is the only
// thing that changes here.
export async function searchEvents(location, query, options = {}) {
  let endpoint = `/api/events/search?location=${encodeURIComponent(location)}`;
  if (query) endpoint += `&query=${encodeURIComponent(query)}`;
  if (options.radius) endpoint += `&radius=${encodeURIComponent(options.radius)}`;
  if (options.category) endpoint += `&category=${encodeURIComponent(options.category)}`;
  return request(endpoint);
}

export async function getEventDetails(eventId) {
  return request(`/api/events/details?id=${encodeURIComponent(eventId)}`);
}

export async function getFeaturedEvents(location, interests = []) {
  let endpoint = `/api/events/featured?location=${encodeURIComponent(location)}`;
  if (interests.length > 0) endpoint += `&interests=${encodeURIComponent(interests.join(','))}`;
  return request(endpoint);
}

// Weather forecast (5-day)
export async function getWeatherForecast(lat, lon) {
  return request(`/api/weather/forecast?lat=${lat}&lon=${lon}`);
}

// Activity feed
export async function getActivityFeed() {
  return request('/api/flocks/activity');
}

// Is Birdie used at all, and how deep does a conversation go before it stops
// being useful? Depth is the turn count and nothing else. Not the prompt, not
// the reply, not the location the request carries: backend/routes/ai.js
// already refuses to send conversation content to PostHog and says why at
// length, and this is the same boundary from the other side.
export async function sendAiChat(messages, location, currentContext, locationAgeSec = null) {
  let data;
  const body = { messages, location, currentContext, localHour: new Date().getHours(), localDay: new Date().getDay() };
  // How old `location` is, when the app knows (lib/birdieLocation.js). The
  // server says how far a venue is only from a fix this tells it is fresh
  // (backend routes/ai.js, HOW FAR A VENUE IS); without it, no distance.
  if (location && Number.isInteger(locationAgeSec) && locationAgeSec >= 0) body.locationAgeSec = locationAgeSec;
  // A REACT_APP_PURCHASES=off build sells nothing, so it tells Birdie to leave
  // every plan, upgrade and price out of what it says. The server only ever
  // removes wording on this; it grants nothing (lib/purchasesBuild.js has why
  // the test is written out). The App Store build (iap) sells Pro in the app,
  // so it sends nothing here and Birdie may say Pro exists, as on the web;
  // Birdie's prompt names no price and no place to buy it.
  if (process.env.REACT_APP_PURCHASES === 'off') body.purchases = 'off';
  // This client asks before Birdie's first message (components/birdie/
  // BirdiePanel.js) and says so on every turn, which is what makes the server
  // hold the turn to the recorded answer. A build installed before the
  // question existed sends no flag and is served as it always was (backend
  // routes/ai.js, WHO IS HELD TO IT). Never behind a condition: a turn
  // without it skips the server's check.
  body.consentFlow = 'ask';
  // The device's own zone, so Birdie knows the date and reads "Friday at 8"
  // as 8 PM here rather than on the server's clock (backend routes/ai.js,
  // WHOSE CLOCK BIRDIE PLANS ON). Left off when the runtime cannot answer, or
  // answers with something no zone name is; the server then tells Birdie the
  // zone is unknown. It never reads another zone in its place, so the zone
  // goes only from a client whose consent copy names it, and the server
  // reads it only on a yes given to that copy (BIRDIE_CONSENT_COPY below).
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone === 'string' && zone.length > 0 && zone.length <= 64) body.timeZone = zone;
  } catch { /* no Intl zone */ }
  try {
    data = await request('/api/ai/chat', {
      method: 'POST',
      timeout: AI_TIMEOUT_MS,
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (err && err.isBadReply) err.message = 'lost that one. ask again';
    if (err && err.code === 'UPGRADE_REQUIRED') trackMeterCapped('birdie');
    throw err;
  }
  track('birdie_message', { turn: Array.isArray(messages) ? messages.length : 0 });
  return data;
}

// Birdie's permission to send personal data to Google's Gemini (backend
// routes/ai.js, migration 100). Both answer { consented, consentedAt }, and
// /chat refuses this client (it sends consentFlow, see sendAiChat) with
// BIRDIE_CONSENT_REQUIRED until the grant has landed.
export const BIRDIE_CONSENT_COPY = 2;
export async function grantBirdieConsent() {
  return request('/api/ai/consent', { method: 'POST', body: JSON.stringify({ copy: BIRDIE_CONSENT_COPY }) });
}

export async function withdrawBirdieConsent() {
  return request('/api/ai/consent', { method: 'DELETE' });
}

// Optional, because a client whose runtime cannot answer must still be able to register
// for push; services/pushHelper.js treats an unknown zone as "deliver now".
export async function registerDeviceToken(token, deviceType = 'web', timezone) {
  const body = { token, deviceType };
  if (timezone) body.timezone = timezone;
  return request('/api/notifications/register', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function unregisterDeviceToken(token) {
  return request('/api/notifications/unregister', {
    method: 'DELETE',
    body: JSON.stringify({ token }),
  });
}

export async function unregisterAllTokens(deviceType) {
  const kind = ['web', 'ios', 'android'].includes(deviceType) ? `?deviceType=${encodeURIComponent(deviceType)}` : '';
  return request(`/api/notifications/unregister-all${kind}`, { method: 'DELETE' });
}

// Sensor + check-in — hardware-driven occupancy + NFC tap pipeline
export async function getSensorCurrent(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/current`);
}

// The venue's own units and when each last reported. For the verified owner
// only; anybody else is refused.
export async function getSensorStatus(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/status`);
}

export async function getSensorHistory(placeId, hours = 24) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/history?hours=${encodeURIComponent(hours)}`);
}

// Table zones on the same sensor: every table's state and head count now, and tables in
// use by hour over the last 7 days.
export async function getSensorTables(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables`);
}

export async function getSensorTableHours(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/hours`);
}

// Table availability for the people choosing a venue, never a table's detail.
export async function getTableSummary(placeId, party) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/summary?party=${encodeURIComponent(party)}`);
}

export async function getTableSummaries(placeIds, party) {
  return request('/api/sensors/tables/summaries', {
    method: 'POST',
    body: JSON.stringify({ place_ids: placeIds, party }),
  });
}

// /tables/waits the walk-in wait for a party of 2, 4, 6 and 8 now.
export const TABLE_STATS_DAYS = 28;

export async function getSensorTableStats(placeId, days = TABLE_STATS_DAYS) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/stats?days=${encodeURIComponent(days)}`);
}

// How often the table camera looked on one day (the venue's today unless
// `day`, YYYY-MM-DD, is given), under the same owner-only plan gate.
export async function getSensorTableCameraLooks(placeId, day) {
  const q = day ? `?day=${encodeURIComponent(day)}` : '';
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/camera-looks${q}`);
}

export async function getSensorTableWaits(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/waits`);
}

export async function getSensorTableIncoming(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/incoming`);
}

export async function getSensorTableSettings(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/settings`);
}

export async function updateSensorTableSettings(placeId, settings = {}) {
  const body = {};
  if (typeof settings.show_in_app === 'boolean') body.show_in_app = settings.show_in_app;
  if (typeof settings.alerts === 'boolean') body.alerts = settings.alerts;
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/settings`, { method: 'PUT', body: JSON.stringify(body) });
}

export async function checkInManual(placeId) {
  return request(`/api/checkin/${encodeURIComponent(placeId)}`, { method: 'POST' });
}

export async function getNfcCheckin(placeId, sig) {
  // retry: false — this GET WRITES a check-in row. An automatic replay on a
  // gateway blip would record the same tap twice.
  const qs = sig ? `?sig=${encodeURIComponent(sig)}` : '';
  return request(`/api/checkin/${encodeURIComponent(placeId)}${qs}`, { retry: false });
}

// Personal calendar events — persisted per-user (CRUD, /api/calendar)
export async function getCalendarEvents(start, end) {
  const qs = start && end ? `?start=${start}&end=${end}` : '';
  return request(`/api/calendar${qs}`);
}

export async function createCalendarEvent({ title, date, venue, time, color }) {
  return request('/api/calendar', {
    method: 'POST',
    body: JSON.stringify({ title, date, venue, time, color }),
  });
}

export async function updateCalendarEvent(id, fields) {
  return request(`/api/calendar/${id}`, {
    method: 'PUT',
    body: JSON.stringify(fields),
  });
}

export async function deleteCalendarEvent(id) {
  return request(`/api/calendar/${id}`, { method: 'DELETE' });
}

// Availability Pulse — 3-tap status: down / maybe / not
export async function setAvailability({ status, note, expiresAt }) {
  const data = await request('/api/availability', {
    method: 'POST',
    body: JSON.stringify({ status, note, expires_at: expiresAt }),
  });
  // The status is clamped to the three the UI offers, so a forged body cannot invent
  // product-data categories (the nfc_tap lesson).
  track('pulse_set', { status: ['down', 'maybe', 'not'].includes(status) ? status : 'other' });
  return data;
}

export async function clearAvailability() {
  const data = await request('/api/availability', { method: 'DELETE' });
  // Tapping the lit status again clears it; that is a real answer too.
  track('pulse_set', { status: 'cleared' });
  return data;
}

export async function getMyAvailability() {
  return request('/api/availability/me');
}

export async function getFriendsAvailability() {
  return request('/api/availability/friends');
}

/*
   `tag` is the ?s= value from the URL (the acrylic table stand sends s=stand, the handout
   cards send s=card).

   src/website/TapPage.js is the caller. It reaches this module through a
   dynamic import so that the REST client is not in its chunk, so nothing below
   may assume it is being called from a signed-in session; it is usually a
   stranger who just tapped a card at a competition.
*/
const NFC_SOURCES = ['stand', 'card'];
const NFC_UNKNOWN = 'unknown';

function nfcSource(tag) {
  return NFC_SOURCES.includes(tag) ? tag : NFC_UNKNOWN;
}

/* This is the replacement, and it is one effect on currentScreen rather than a call
   scattered through the twelve places that navigate. */
const APP_SCREENS = [
  'main',
  'create',
  'detail',
  'chatDetail',
  'dmDetail',
  'addFriends',
  'profile',
  'pastFlocks',
  // Reached by setCurrentScreen since a tag tap can arrive as a universal
  // link while the app is open (2026-09-04).
  'nfcCheckin',
  'venueDashboard',
  'adminRevenue',
];

export function trackScreenView(screen) {
  track('screen_viewed', { screen: APP_SCREENS.includes(screen) ? screen : 'unknown' });
}

export function trackNfcTap(tag) {
  track('nfc_tap', { source: nfcSource(tag) });
}

export function trackNfcAction(tag, choice) {
  track('nfc_tap_action', { source: nfcSource(tag), action: choice });
}

/* No venue, no amount, no price. */
const PAYWALL_TRIGGERS = ['birdie', 'forecast', 'settings', 'pro_page'];
const METERS = ['birdie', 'forecast'];
const STORES = ['app_store', 'web'];
const PLANS = ['monthly', 'yearly'];
const cappedToday = new Set();

export function trackPaywallShown(trigger) {
  track('paywall_shown', { trigger: PAYWALL_TRIGGERS.includes(trigger) ? trigger : 'unknown' });
}

export function trackMeterCapped(meter) {
  if (!METERS.includes(meter)) return;
  const key = `${meter}:${new Date().toISOString().slice(0, 10)}`;
  if (cappedToday.has(key)) return;
  cappedToday.add(key);
  track('meter_capped', { meter });
}

export function trackPurchaseCompleted(store, plan) {
  track('purchase_completed', {
    store: STORES.includes(store) ? store : 'unknown',
    plan: PLANS.includes(plan) ? plan : 'unknown',
  });
}

/* `destination` is the resolved screen bucket and nothing else. */
const PUSH_DESTINATIONS = ['flock', 'flockInvite', 'flocks', 'dm', 'friends', 'addFriends', 'home', 'admin', 'venueTables'];
function pushDestination(screen) {
  if (!screen) return 'none';
  return PUSH_DESTINATIONS.includes(screen) ? screen : 'unknown';
}

/* This is the only thing in the product that reports a real one. */
const WEB_VITALS = ['CLS', 'FID', 'FCP', 'LCP', 'TTFB', 'INP'];
// The real page ids from index.js's PAGES table, plus 'app' for the product
// itself. Written out rather than bucketed, because a route list that folds
// six real pages into 'other' answers fewer questions than it looks like it
// does - and the whole point of collecting this is to find the slow one.
const VITAL_ROUTES = ['app', 'landing', 'guest-invite', 'privacy', 'terms',
  'guidelines', 'support', 'about', 'delete-account', 'tap', 'moderation', 'other'];

/** The analytics run in progress on this page. */
export function analyticsRunToken() {
  return accountAnalyticsRun;
}

export function trackWebVital(metric, route, run) {
  if (!metric || !WEB_VITALS.includes(metric.name)) return;
  // Measured under a run that has since ended (index.js attachWebVitals).
  if (run !== undefined && run !== accountAnalyticsRun) return;
  track('web_vital', {
    metric: metric.name,
    // CLS is a unitless score well under 1; everything else is milliseconds.
    value: metric.name === 'CLS' ? Math.round(metric.value * 1000) / 1000 : Math.round(metric.value),
    route: VITAL_ROUTES.includes(route) ? route : 'other',
  });
}

export function trackPushOpened(screen) {
  track('push_opened', { destination: pushDestination(screen) });
}

/* Why a location request failed, and nothing about where the person is. */
const LOCATION_SOURCES = ['discover', 'toggle', 'flock_share', 'dm_share', 'emergency'];

export function trackLocationError(err, source) {
  const code = Number(err && err.code);
  track('location_error', {
    code: [1, 2, 3].includes(code) ? code : 0,
    detail: String((err && err.detail) || '').slice(0, 24),
    retried: !!(err && err.retried),
    source: LOCATION_SOURCES.includes(source) ? source : 'other',
  });
}

/*
   this file is the only place a capture may appear. It reaches them through a
   dynamic import after the window has loaded, so the REST client stays out of
   the entry chunk and never competes with the chunk a visitor is waiting on.
*/
/*
   /i/<token> is how this product spreads: a link pasted into a group chat, opened by
   somebody with no account.

   website/GuestInvite.js imports none of this module at page load on purpose
   (it is the most expensive blank screen in the product and api.js must not
   be in the queue ahead of it), so it reaches these through a dynamic import
   at the moment of the tap, which is long after first paint.
*/
export function trackGuestRsvp(status) {
  track('flock_rsvp', { response: status === 'in' ? 'yes' : 'no', surface: 'guest' });
}

export function trackGuestVenueVote() {
  track('venue_vote_cast', { surface: 'guest' });
}

// The handoff out of the guest page and into an account, which is the step
// services/inviteHandoff.js finishes.
export function trackInviteHandoffStarted(destination) {
  track('invite_handoff_started', { destination: destination === '/signup' ? 'signup' : 'app' });
}

export function trackInviteLinkOpened(complete) {
  track('invite_link_opened', { complete: !!complete });
}

export function trackAppOpened(shell) {
  track('app_opened', { shell: shell === 'native' ? 'native' : 'web', signed_in: isLoggedIn() });
}

/* A password signup lands email_verified false, and joining a flock is refused until it
   is true, so this step is a wall, not a formality. */
const EMAIL_VERIFIED_OUTCOMES = ['1', 'expired', 'invalid', 'error'];
export function trackEmailVerified(outcome) {
  track('email_verified', { outcome: EMAIL_VERIFIED_OUTCOMES.includes(outcome) ? outcome : 'error' });
}

/* 'signup' or 'login', clamped; nothing about the person rides. */
const AUTH_SCREENS = ['signup', 'login'];
// The single biggest retention lever's outcome, at each of the four places the
// app asks (a plan's chat, a direct message thread, Add Friends, Settings). Both properties are clamped: the Notification API's own vocabulary
// is granted/denied/default, ours adds unsupported, and anything a future
// browser invents lands as 'other' rather than as a new category.
export function trackNotificationPermission(outcome, surface) {
  track('notification_permission', {
    outcome: ['granted', 'denied', 'default', 'unsupported'].includes(outcome) ? outcome : 'other',
    surface: ['chat_banner', 'dm', 'add_friends', 'settings'].includes(surface) ? surface : 'other',
  });
}

export function trackAuthScreen(screen) {
  track('auth_screen_viewed', { screen: AUTH_SCREENS.includes(screen) ? screen : 'unknown' });
}

export { getToken, BASE_URL };
export default request;
