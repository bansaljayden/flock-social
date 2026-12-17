// Consent, read live on every capture. See the gate in withPostHog below. The
// next three carry the answer from one session to the next sign-in of the
// same account and no other (analyticsConsent.js, WHOSE ANSWER IT IS). The
// rest are the app's: there the account's own setting decides, and the driver
// index.js registers starts and stops the SDK for it (ACCOUNT ANALYTICS below).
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
// The flock chat's half-written messages, held in memory for the session. The
// sign-out below empties them (lib/flockDrafts.js says why they cannot live in
// the chat screen, where this file could not reach them).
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

// Analytics — a tracking failure must never break a real request. Users are
// identified by their id only; no email or name goes to PostHog.
//
// posthog-js is pulled in with a dynamic import and only when a key is
// configured, so a build with analytics switched off never ships the SDK at
// all. index.js owns init() (including the guest-invite-token scrub in
// before_send); this module only reaches for the singleton, which is the same
// webpack module instance either way. Calls that land before init are dropped
// exactly as they were when this was a static import.
let posthogPromise = null;
function withPostHog(fn) {
  if (!process.env.REACT_APP_POSTHOG_KEY) return;
  /* THE CONSENT GATE HAD TWO DOORS AND ONLY ONE WAS SHUT.
     index.js stopped calling posthog.init() until somebody answers the
     banner, which is the part that governs storage and network sends. This
     function is the other door: every track() in the app comes through it,
     several of them fire before anybody has been asked (page views, the guest
     invite open), and it reached straight for import('posthog-js') on the
     first one. So the 247 KB SDK was DOWNLOADED on /app and on /i/<token>
     whatever the visitor had said, or before they had said anything.

     It did not send: init never ran, so the calls queued against a singleton
     that was never configured and went nowhere. That makes it a bytes problem
     rather than a privacy breach, but it also makes the banner slightly
     dishonest, because the answer changed nothing about whether the SDK
     arrived. On the guest invite it was 35% of the page, for a stranger on
     mobile data who has not agreed to anything.

     Read live rather than captured once at module scope: somebody who accepts
     mid-session gets analytics from the next event, with no reload.

     IN THE APP THE GATE IS THE ACCOUNT'S OWN SETTING instead of the bar's
     answer (ACCOUNT ANALYTICS below): nothing while signed out, nothing for an
     account that switched it off, and a capture made before the account's
     answer has been read is held, not sent, until it has. */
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

/* WHAT IS RECORDED, AND WHAT IS REFUSED
   Every capture in the app is in this file, and every one of them answers a
   question about whether the PRODUCT works: whether a group that starts a plan
   finishes one. The funnel is land, sign up, create a flock, invite, open the
   invite, join, RSVP, vote, agree a budget, confirm, go, come back, and each of
   those steps has exactly one event.

   THREE THINGS THAT SENTENCE USED TO LEAVE OUT, all found on 2026-08-26:

     * A step finishing is half a funnel. Every event here recorded a
       COMPLETION and nothing recorded an arrival, so no step had a
       denominator and no conversion rate was computable from any of it.
       screen_viewed is the other half, and it is one effect on App.js's
       currentScreen rather than a call at each navigation.
     * Two of the names were on the wrong side of a branch. flock_message_sent
       and dm_sent lived only in the HTTP fallback below, which App.js reaches
       only when the websocket is down, so they counted outages and read as
       message volume. Both transports report now, told apart by `transport`.
     * Half the funnel happened to people with no account and to venue owners,
       and neither was recorded. The guest invite page (website/GuestInvite.js)
       is how this product spreads and went dark after invite_link_opened; the
       venue and Roost surfaces, which are the whole revenue story, had no
       instrumentation at all. A guest answering an invite is the SAME step as
       a member answering one, so it is the same event name with `surface`
       naming the door, not a second name that would split every answer rate
       in two.

   The property rules are harder than the coverage, and they win where the two
   disagree. The audience floor is 13 (backend/utils/age.js), so a property is
   allowed only if it stays acceptable read as "this named account, at this
   minute". That rules out, permanently:

     * a venue name or a place id on a vote, a flock, or a check-in. That is
       where a specific teenager is going tonight, and an identified event
       carrying it is a location history with extra steps.
     * a budget amount. The server does not hand a person's number to their own
       friends (backend/routes/budget.js); it is not going to a vendor either.
     * message text, image bytes, a Birdie prompt, a search query. A typed query
       is a person's name or their neighbourhood about as often as it is a bar.
     * an invite token. It is a bearer credential. index.js scrubs it out of
       URLs on the way past and nothing here may put it back.
     * coordinates, an email, a phone number, a display name, a date of birth.
     * an SOS, a trusted contact, a report or a block. A count of those is worth
       less than the harm of a per-person record of a minor in trouble, and the
       moderation queue already counts them server-side where they belong.

   __tests__/analyticsPrivacy.test.js scans this file, fails the build on a
   property key that could carry any of it, and pins the event names so a new
   capture is a decision somebody made rather than a line that arrived with a
   feature.

   Adding an event: put it next to the API call it belongs to so the two cannot
   drift, keep the props a literal object (the sweep reads it), and say in a
   comment which question it answers. If it cannot be recorded without one of
   the values above, do not record it. */
// The account this page is signed in as, kept so that an identify which had to
// wait for consent can still be made once it arrives. Cleared by the sign-out
// wipe, so it never outlives the session it names.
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
  // The analytics answer the last session on this page took with it comes
  // back here, and only when this is the same account. Anyone else finds the
  // question unanswered and is asked. Before the identify that follows, so a
  // restored yes names the account and anything else sends nothing.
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
   A signed-in visitor to one of the site's own pages often signs in before
   answering the bar, and the identify at sign-in ran into the consent gate in
   withPostHog and was dropped, so everything after the yes was recorded
   against an anonymous id until the next sign-in. index.js calls this once
   PostHog has started on a yes that comes back, and it names the account
   signed in now, or does nothing when nobody is. The app does not need it: it
   names the account itself when that account's setting starts analytics. */
export function identifySignedInUser() {
  const id = signedInUserId;
  if (!id) return;
  withPostHog((posthog) => posthog.identify(id));
}

/* ACCOUNT ANALYTICS: THE APP.

   The app asks no analytics question on screen. Signed-in product analytics,
   the screen views and the short list of events in this file, tied to the
   account number, is part of the service a person agrees to at signup, and
   the account can switch it off in Settings ("Share usage analytics"). The
   answer lives on the server (users.analytics_opt_out, migration 111), so a
   sign-out, a reinstall or another phone cannot lose it.

   index.js turns this on for the app routes only, by handing
   services/analyticsConsent.js a driver. From then on, for every capture:

     * nobody signed in: nothing, ever. The sign-in and sign-up screens send
       no event at all.
     * signed in, the account's answer not read yet: HELD here, in memory, up
       to HELD_FOR_ACCOUNT_MAX, and sent only once the answer is "on" and the
       SDK is running. Never sent before the answer is known. A sign-out, an
       "off", or a different account drops what is held.
     * the answer is off: nothing, and the held captures are dropped.
     * the answer is on: PostHog is started (index.js, with NOTHING stored on
       the device unless this browser holds an explicit yes from the
       website's bar), the account is named by its number, then the held
       captures go, then everything after them.

   AN EXPLICIT "NO" LEFT ON THE DEVICE by the question the app used to ask is
   honoured: it is moved onto the account with one PUT, instead of the read,
   and then removed from the device (forgetConsent), so switching analytics
   back on later is never undone by a stale device answer on the next launch.
   Until that PUT succeeds nothing is sent, and the next read tries again. */
const ACCOUNT_ANALYTICS_PATH = '/api/users/me/analytics';
const HELD_FOR_ACCOUNT_MAX = 50;
// { account, optOut } once the server has answered for the signed-in account.
let accountChoice = null;
// { account, promise } while that answer is being read.
let accountChoiceRead = null;
// An account whose off tap this page could not save. It stays off on this page
// until Flock is opened again or an on is accepted (setAnalyticsChoice), which
// is what the switch's error line tells the person.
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
    // Named before the held captures go, so they and everything after are
    // the account's, by its number and nothing else. The page view PostHog
    // takes at init goes out just before this under a temporary id, which
    // this identify merges into the account.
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

/** GET /api/users/me/analytics -> { optOut }. Read fresh (it may have been
 *  changed on another device) and applied to this page. In the app this is
 *  the same read a launch makes, so a device "no" is moved first here too. */
export async function getAnalyticsChoice() {
  const account = signedInUserId;
  if (account && analyticsFollowsAccount()) {
    return { optOut: await loadAccountChoice(account, { fresh: true }) };
  }
  const data = await request(ACCOUNT_ANALYTICS_PATH);
  return { optOut: data?.optOut !== false };
}

/** PUT /api/users/me/analytics { optOut } -> { optOut }, the Settings switch.
 *
 *  OFF STOPS FIRST, before the request: PostHog is reset and switched off on
 *  this page at the tap, and what it held goes with it. If the request then
 *  fails, the account still says on and the switch shows that, but this page
 *  stays off for that account until Flock is opened again (pageOffAccount),
 *  because the person asked for off and the error is ours. A later read that
 *  says on, the switch's own fresh read included, does not start it again;
 *  only an on that the server accepts does. ON waits for the server and starts only once it has agreed.
 *  Either way the device answer is removed: the account holds the choice now. */
export async function setAnalyticsChoice(optOut) {
  const off = optOut === true;
  const account = signedInUserId;
  if (account && analyticsFollowsAccount()) {
    // THE TAP IS NEWER THAN ANY READ STILL IN FLIGHT. A launch or a sign-in
    // may have asked the server moments ago; if that answer ("on") landed
    // after an off tap and before the PUT did, it would start PostHog again
    // for someone who had just switched it off. Dropping the read here means
    // only this request's answer is applied.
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
// When THIS device received the access token it holds, by its own clock. The
// token's remaining life is worked out from this and the token's own lifetime
// (exp minus iat), never from exp against the device clock alone: a phone set
// hours fast would otherwise think every token was about to run out and renew
// on every request, and one set hours slow would let tokens die unrenewed.
const TOKEN_RECEIVED_KEY = 'flockTokenReceivedAt';

function getRefreshToken() {
  return lsGet(REFRESH_TOKEN_KEY);
}

// What the stored token says about itself: its payload, decoded and NOT
// verified. Only the server can say whether a token is good, and nothing here
// decides that. Two questions a session that is ending can still ask of it
// are whose it was (userId), for the analytics answer, and when it stopped
// working (exp), for the invite handoff. A boot that finds the session already
// dead has had no answer from the server to learn either from. Null for
// anything that is not a readable JWT.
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

// Whether the session in storage has been seen working in this page load: a
// token this page was just handed by a sign-in, or one a request came back OK
// with. False at every boot until the first answer, so a 401 before that is a
// stored session that was already dead when the page opened, which is a
// different event from a session ending under somebody who was using it. See
// holdInviteHandoff below for the one thing that difference decides.
let sessionSeenLive = false;

function setToken(token) {
  localStorage.setItem('flockToken', token);
  lsSet(TOKEN_RECEIVED_KEY, String(Date.now()));
  sessionSeenLive = true;
  sessionExpiryAnnounced = false; // fresh session, the expiry notice may fire again someday
}

// An empty value removes the credential rather than storing one, so a sign-in
// whose answer carried none can never leave the previous account's behind to
// be renewed into.
function setRefreshToken(value) {
  if (typeof value === 'string' && value) lsSet(REFRESH_TOKEN_KEY, value);
  else lsRemove(REFRESH_TOKEN_KEY);
}

/*
 * WHOSE TAB THIS IS.
 *
 * Every tab of a browser shares one stored session, and getToken() reads it
 * fresh on every call. So when somebody signed out in one tab and signed in as
 * a different account, every other open tab kept the first account's screens
 * (its name, its plans, its bill) and sent its next request with the second
 * account's token. "Mark as paid" on the first person's share settled the
 * second person's, and a vote, an RSVP, a budget answer or a settings switch
 * landed on the wrong account the same way. The socket then re-dialled as the
 * new account (socket.js treats a new token as an account switch) and the
 * second person's messages streamed into the first person's screen.
 *
 * So each page load is bound to the account it began with: the session stored
 * when it loaded, or the one it signed in to itself. A request (and a socket
 * connection, and an upload) whose stored token now names another account, or
 * none, is refused before anything is sent, and 'flock-account-switched' tells
 * the page, which reloads (index.js, for every page and not the app alone) so
 * the tab starts over as whoever is signed in now.
 * The storage listener further down announces the same the moment another tab
 * writes, so an idle tab does not wait for its next request to find out.
 *
 * The account, not the token string and not the sign-in: a renewal changes
 * the token for the same person (lib/sessionIdentity.js), and the same person
 * signing in again elsewhere is still the person this tab is showing.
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
// A tab that has no account yet (signed out, on the sign-in screen) is bound
// by its own sign-in, so it has nothing to compare against.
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

// The account signed in now, for a caller that has to wait before it sends.
// The SOS alert and "Share location with contacts" ask the phone for a fix
// first, which can take seconds; a sign-out and another sign-in in that time
// sent the first person's alert or position from the second person's account.
// They capture this before the wait and pass it as `account`, and request()
// refuses to send for anyone else.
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
 * The rule here is DEFAULT DENY: every key this app owns is namespaced
 * `flock*`, so sign-out removes every `flock*` key except the handful listed
 * in KEEP_ON_SIGN_OUT below. A prefix family like `flock_checkin_<placeId>`
 * therefore needs no enumeration, and a key added next month is covered
 * without anyone remembering to come back here.
 *
 * The full inventory as of this change (derived by grepping localStorage
 * writes across frontend/src), for the reader deciding where a new key goes:
 *
 *   CLEARED — belongs to the account, not the handset:
 *     flockToken                 the credential itself
 *     flockRefreshToken          the credential that renews it. Left behind,
 *                                it would sign the next person on the phone
 *                                straight back into this account
 *     flockTokenReceivedAt       when this device got the token above
 *     flockUserMode              user / venue / admin surface
 *     flockOnboardingComplete    per-account onboarding
 *     flockVenueOnboardingComplete
 *     flockBirdBest              the bird game's personal high score
 *     flock_user_lat/_lng        last known location. The worst leak of the set
 *     flock_deleted_dms          which DMs this person hid
 *     flock_pinned, flock_order  their flock list, pinned and ordered
 *     flock_interests            their tastes
 *     flock_checkin_<placeId>    where they physically were, and when
 *     flock_loc_dismissed        which location prompts they dismissed
 *     flock_safety_on            safety toggle. Server-side per account
 *     flock_crowd_alerts         push opt-out. Server-side per account
 *     flock_location_enabled     their location consent, re-asked per account
 *     flock_birdie_corner, flock_sos_corner   synced per account
 *     flock_push_token           the FCM registration this session owned
 *     flock_push_token_delete_owed  a sign-out's token deletion still owed
 *                                (services/firebase.js). Written AFTER this
 *                                sweep by the sign-out that owes it, so it
 *                                outlives that one and no other.
 *     flock_sos_stand_downs      which senders' SOS alarms were called off
 *                                (services/pushNavigation.js)
 *     flock_pending_invite       an invite stashed for whoever redeems it
 *     flock_pending_friend_code  a friend's code from an /add/ link, waiting
 *                                for somebody to say yes to it
 *                                (lib/friendCode.js). Held like the invite
 *                                through a boot that finds a dead session
 *     flock_friend_code          this account's own friend code and link, so
 *                                the QR draws with no network (App.js)
 *     flock_contacts_cursor_<id> where the last contacts check stopped in a
 *                                big address book, and the Flock accounts it
 *                                had found (App.js)
 *     flock_avatar_refit         which oversized avatar the server refused a
 *                                smaller copy of (lib/avatarImage.js)
 *     flock_venue_onboarding_draft  a venue signup's answers so far, kept
 *                                until Launch Dashboard saves them
 *                                (lib/venueOnboardingDraft.js)
 *     flock_guest_<token>        a guest identity from an invite page. These
 *                                two outlive ONE kind of clear: a stored
 *                                session found already dead at boot, where
 *                                they belong to whoever is holding the
 *                                device now (holdInviteHandoff below)
 *     flock_analytics_consent    the answer to the website's analytics bar.
 *                                Once somebody is signed in it is consent for
 *                                an ACCOUNT's activity, so the next account is
 *                                asked for itself: kept, it identified B to
 *                                PostHog on A's yes. The same account signing
 *                                in again on this page gets its answer back
 *                                without being asked, from a copy held in
 *                                memory only (services/analyticsConsent.js,
 *                                WHOSE ANSWER IT IS), so no account id is left
 *                                on the device to say who used it. (In the app
 *                                the account's own setting, on the server,
 *                                decides; see ACCOUNT ANALYTICS.)
 *
 *   KEPT — device facts, nothing personal in them. The three display ones are
 *   overwritten by pullSettings() the moment the next account signs in; the
 *   last one is about the browser, not the account:
 *     flock-theme, flock-theme-mode   dark/light. Dropping it means the next
 *                                     person gets a flash of the wrong theme
 *                                     for zero privacy gain.
 *     flock_map_type                  street vs satellite. A display choice.
 *     flock_notif_denied              this BROWSER denied notification
 *                                     permission. That is true of the handset
 *                                     regardless of who holds it; clearing it
 *                                     just re-prompts into a denial.
 *
 * sessionStorage is swept on the same rule, so a writer added later is covered
 * by default rather than by remembering. What it holds is notes a tab leaves
 * for its own next page, none of them about an account:
 *     flock_password_reset_done    the reset page telling the sign-in screen
 *                                  the password was changed. Written AFTER
 *                                  this sweep by the page that sets it
 *                                  (components/auth/PasswordReset.js)
 *     flock_return_after_sign_in   the /pro page's way back after a sign-in
 *                                  (lib/returnAfterSignIn.js)
 *     flock_pro_code               a promotion code from a shared link
 *                                  (website/ProPage.js)
 *     flock_reloaded_from_build    the build this tab was reloaded away from
 *                                  (lib/staleBuild.js). Swept, the worst that
 *                                  follows is one more reload
 * Cookies are deliberately absent: the JWT rides in a header and Flock sets no
 * auth cookie at all, so there is nothing there to clear.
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
 * THE ONE CREDENTIAL THAT IS NOT IN localStorage.
 *
 * On iOS, "Continue with Google" runs Google's own SDK through
 * @capgo/capacitor-social-login (see components/auth/useGoogleAuth.js for why
 * the web GIS popup cannot work inside the WebView). GIDSignIn keeps its own
 * session in the iOS keychain, which is a store this file's sweep cannot see
 * and the server cannot reach. So the wipe above could clear every flock* key
 * perfectly and the previous user would still be ONE TAP from signing back in:
 * hand the phone over, tap Continue with Google, and the native sheet
 * completes against the account that is still authenticated, with no password.
 * That is the shared-phone leak the sweep exists to close, one layer down.
 *
 * THREE RULES, and each of them is why this is shaped the way it is:
 *
 *  1. NATIVE iOS ONLY. The guard is read off the injected window.Capacitor
 *     global rather than by importing @capacitor/core, the same way
 *     useGoogleAuth.js and AppleSignInButton.js decide it — the web bundle
 *     must not pull the native runtime in. It is duplicated here rather than
 *     imported from useGoogleAuth.js on purpose: that module imports THIS one,
 *     and it also imports React and @react-oauth/google, none of which belong
 *     in the dependency graph of the API client.
 *  2. LAZILY IMPORTED. The dynamic import sits behind the guard, so a web
 *     sign-out never fetches the plugin chunk at all.
 *  3. IT CANNOT BLOCK OR BREAK SIGN-OUT. Fire and forget: no await, and the
 *     promise's rejection is swallowed. The plugin can be absent, disabled in
 *     capacitor.config.ts, or reject outright (it does when Google was
 *     initialized in offline mode, and when the GoogleSignIn dependency is not
 *     linked) and the local wipe has already happened regardless. Same
 *     property the server call has: signing out in a basement with no signal
 *     still signs you out of the phone.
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

/**
 * THE STORE'S COPY OF WHO IS SIGNED IN, the same layer down for purchases.
 * RevenueCat keeps its own app user id on the device, across launches, and
 * records every App Store purchase against it. Nothing on any sign-out path
 * reset it, so the next account on a shared phone bought under the last one
 * and the webhook granted Pro to the wrong person. services/purchases.js holds
 * the logOut and the rest of that story.
 *
 * The same three rules as the Google session above, with one difference in the
 * guard: it is lib/nativeShell.js, because that is the answer the purchase
 * screens and purchases.js itself act on, and a sign-out must reach RevenueCat
 * wherever they would have sold. On the web it answers no, so the purchases
 * chunk is never fetched there.
 */
function endNativePurchasesSession() {
  try {
    // A REACT_APP_PURCHASES=off build never started RevenueCat, so there is
    // nothing to sign out of, and the literal test keeps the purchases chunk
    // out of that build (lib/purchasesBuild.js). The App Store build (iap)
    // did start it, and signs it out here.
    if (process.env.REACT_APP_PURCHASES !== 'off') {
      if (!isNativeShell()) return;
      import('./purchases')
        .then((m) => m.endPurchasesSession())
        .catch(() => { /* the local wipe has already happened */ });
    }
  } catch (_) { /* same */ }
}

/**
 * Wipe this device's copy of the signed-in account. Synchronous and total: it
 * never awaits anything, so no failure anywhere can leave a half-signed-out
 * device. Every caller that ends a session goes through here — logout(), the
 * 401 handler, and account deletion — so there is exactly one answer to "what
 * does sign-out clear".
 *
 * Safari private mode and "block all cookies" make storage access throw rather
 * than return null, and a throw here would abort a sign-out. Hence the guards.
 */
// Set by the standalone /reset-password page on its way to /app, read and
// cleared by LoginScreen. The in-app flow hands the same fact to LoginScreen as
// a function argument, which a full page navigation cannot carry.
export const RESET_DONE_KEY = 'flock_password_reset_done';

/**
 * THE ONE THING A SESSION THAT WAS ALREADY DEAD DOES NOT TAKE WITH IT.
 *
 * website/GuestInvite.js writes flock_pending_invite, and keeps the guest
 * identity it names under flock_guest_<link token>, seconds before it sends
 * somebody to /app or /signup to join a plan. When that browser still holds a
 * token that expired days ago (24h, and nothing renews it), the boot's first
 * request answers 401 and the sweep used to take the invite with it. The
 * person signed in and landed on the Nest with nothing said about the plan
 * they had just tapped Join on, and the answer they gave as a guest could no
 * longer be retired by the join, so they were counted twice.
 *
 * Those two keys are not the dead account's residue WHEN they were written
 * after that session stopped working: then it was whoever is holding the
 * device now, which is the same reasoning App.js endSession applies to a
 * notification tap waiting at a boot like this one. So they survive a clear
 * ONLY when no request in this page load has seen the session alive
 * (sessionSeenLive above), AND the stash is dated after the stored token's own
 * expiry. The date matters because the redeem after sign-in keeps a
 * stash it could not use (an unverified email, a dropped connection), so
 * account A can leave one behind while A's token is still good. That token
 * expires later, somebody else opens the app, and without the date check the
 * boot's 401 kept A's stash for them: they signed in and were joined into A's
 * plan and its chat, presenting A's guest identity. A stash written before the
 * token ran out is that session's and goes with it. A token that cannot be
 * read gives no date to test, and the stash is held as it was before this
 * check existed. A session that ran here takes them like everything else,
 * because then the shared-phone rule in the SIGN-OUT comment is the one that
 * applies. The handoff's own 24 hour TTL (services/inviteHandoff.js) still
 * bounds how long they can sit.
 *
 * Only the identity the stashed invite points at is held. Any other
 * flock_guest_* key is an answer from some other visit and goes as before.
 */
const INVITE_HANDOFF_KEY = 'flock_pending_invite';
// A friend's code from the /add/ page, waiting for the same sign-in
// (lib/friendCode.js). It is held on the same rule, for the same reason: the
// page stores it and opens /app, and a browser still holding a token that ran
// out days ago answers the boot's first request with a 401.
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
  // Round 3: without reset, activity on a shared device stays attributed to
  // the previous account, and the next login can merge identities.
  //
  // AND THEN OFF. A reset alone left the SDK running under a fresh anonymous
  // id, and it records page views on every history change by itself
  // (POSTHOG_PRIVACY_CONFIG in index.js), so the next person's sign-in screen
  // and first screens were sent before they had been asked anything. The opt
  // out stops that until a yes turns it back on (startAnalytics in index.js).
  // It comes after the reset because a reset clears the SDK's opt state.
  //
  // ASKED FOR BEFORE THE SWEEP, because withPostHog reads the consent answer
  // at the moment it is called, the answer is a flock* key, and the sweep
  // removes it. Asked for after, the gate found nothing and returned, and the
  // SDK kept the last account's identified id. The calls themselves still land
  // after the sweep, a microtask later, so they cannot come between Log out
  // and the wipe.
  //
  // IN THE APP the account's own setting started PostHog, so the session
  // ending ends it: the account's answer, anything held for it, and the SDK,
  // which is reset and switched off with nothing stored (ACCOUNT ANALYTICS
  // above). The next account is read for itself.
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
  // The answer leaves with the session, and waits in memory for this account
  // to sign in again on this page (analyticsConsent.js, WHOSE ANSWER IT IS).
  // A boot that finds the stored session already dead never heard from the
  // server whose it was, so the token's own claim names it.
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
  // So does the settings sync queue (services/userSettings.js), which listens
  // for this: a save that failed for this account must not go up under the
  // next one's token, and a pull asked for this account must not land on the
  // next one's screen. An event because that module imports this one.
  try { window.dispatchEvent(new CustomEvent('flock-session-cleared')); } catch (_) { /* no window */ }
  held.forEach(([key, value]) => {
    try { window.localStorage.setItem(key, value); } catch (_) { /* storage blocked */ }
  });
  // And what was never in storage to sweep: a sentence typed into a flock chat
  // and left there. Signing out does not reload the page, so it sat in memory
  // and came back in the next account's box for any plan both of them are in.
  clearFlockDrafts();
  // No answer is in force now, so on the website the bar opens again, for
  // whoever signs in next. The app has no bar and nothing listening.
  announceConsentChange();
  // LAST, and after the storage sweep has already run, so nothing this touches
  // can come between a user tapping Log out and their data leaving the device.
  endNativeGoogleSession();
  endNativePurchasesSession();
}

/**
 * NETWORK RELIABILITY — read before changing request().
 *
 * Flock's users are teenagers on phone data: subway platforms, venue
 * basements, the walk between wifi and cellular. Three rules hold here:
 *
 *  1. Nothing hangs forever. Every request runs under an abort deadline that
 *     covers the BODY as well as the headers, so a connection that silently
 *     dies settles in seconds instead of whenever the OS gives up. Callers'
 *     finally blocks and spinners always run. The deadline is rearmed on
 *     every chunk received, so a slow download is never punished for being
 *     slow; what ends a request is silence. Under that sits an absolute
 *     ceiling that is never rearmed, because a deadline a trickle can keep
 *     pushing back is not a bound on how long a request can take. See
 *     fetchWithTimeout and MAX_REQUEST_MS.
 *  2. Reads retry, writes never do. GETs get two automatic retries with
 *     backoff on network failures and 502/503/504, because a blip while
 *     loading a feed should be invisible. Anything non-GET is sent exactly
 *     once: re-POSTing through a flaky connection is how duplicate flocks,
 *     duplicate messages and duplicate bills happen. If a write fails, the
 *     user sees an honest error and decides whether to try again.
 *  3. Errors speak human and carry flags. navigator.onLine false is "you're
 *     offline" (the OfflineGate in App.js is already up for that); a fetch
 *     that dies while online is "couldn't reach Flock"; an abort is a
 *     timeout. Machine-readable: err.status, err.code, err.data plus
 *     err.isOffline / err.isNetworkError / err.isTimeout / err.sessionExpired.
 */
const DEFAULT_TIMEOUT_MS = 15000;
const UPLOAD_TIMEOUT_MS = 90000; // uploads on weak signal are slow, not stuck
// 75 s: the server's turn budget is 45 s and one more model call can
// follow it, so at 60 s the client blamed the person's signal for a turn
// the server was still finishing (and had already charged).
const AI_TIMEOUT_MS = 75000; // Birdie can legitimately think for a while
// AND A REARMED DEADLINE HAS NO "FOREVER" IN IT, WHICH RULE 1 ABOVE DOES.
//
// The windows above are idle windows: each one is rearmed by every chunk that
// arrives, which is what stops a slow download being mistaken for a dead one.
// A deadline that is rearmed on progress is not a bound on anything, though. A
// reply that trickles one byte just inside the window, forever, is progress by
// this rule and it holds the request open for as long as it keeps trickling.
// The spinner never ends, the caller's promise never settles, and readBodyText
// concatenates every byte of it, so the tab's memory goes the same way. That is
// the failure this file was just rewritten to make impossible, arrived at from
// the other side.
//
// So there are two deadlines and the request dies on whichever comes first: no
// gap between two chunks may exceed the idle window, AND no single request may
// run longer than this no matter how busy the wire looks. Five minutes is far
// past any honest exchange the app makes. The longest leash in the file is a
// photo upload at ninety seconds of silence, and a megabytes-large chat history
// on 2G is tens of seconds; anything still running at five minutes is not slow,
// it is stuck in a way the idle window cannot see.
//
// Not a byte cap, deliberately. A hostile server can exhaust a tab in fifteen
// seconds at full speed, so a size limit would have to be smaller than any
// honest reply to help, and our own API's replies are the only thing this
// client talks to. What was actually broken here is that a request could run
// without end, and this is the end.
const MAX_REQUEST_MS = 5 * 60 * 1000;
const RETRYABLE_STATUSES = [502, 503, 504];
const RETRY_DELAYS_MS = [800, 2000];

// A PROBE THAT GOT AN ANSWER OUTRANKS A STUCK navigator.onLine.
//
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

// The one answer to "does this device know it has no network", exported so
// the gate starts from the same answer request() acts on and the two cannot
// disagree about it.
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

// Venue wifi with a sign-in page. The captive portal answers every request
// itself: 200 OK, an HTML login page, no matter what URL was asked for. Every
// endpoint here speaks JSON, so a 2xx that is not JSON means the reply never
// came from Flock at all. Before this guard, that HTML page was returned to
// the caller as if it were data, and getFlocks().flocks (etc.) blew up with a
// TypeError deep in App.js instead of an honest connection error. Not retried:
// the portal answers instantly and identically every time, so the only fix is
// the user signing in to the network or leaving it.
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

/**
 * THE DEADLINE HAS TO OUTLIVE THE HEADERS.
 *
 * fetch() settles the moment the status line and headers arrive. The body is
 * still on the wire at that point, and reading it is a second, separate wait.
 * This helper used to clear its abort timer in a `finally` around the fetch
 * alone, so every byte after the headers was downloaded with no deadline and
 * no live signal. A connection that answered and then stalled, whether by a
 * cellular handoff mid-download, a venue router that opens the socket and
 * drops it, or a proxy that dies after flushing headers, left
 * `await request(...)` pending for as long as the OS kept the socket open.
 * That is minutes of spinner, the caller's `finally` never runs, and it is
 * precisely the hang rule 1 above says cannot happen.
 *
 * So fetch and body read now share one deadline, and the deadline is REARMED
 * on progress rather than being a flat cap on the whole exchange. The
 * difference matters because a flock chat's history carries photos as data:
 * URLs, so a legitimate reply can be megabytes and a legitimate download on
 * bad signal can take a lot longer than fifteen seconds while working
 * perfectly. What we refuse is silence: headers must arrive within the
 * window, and after that no gap between two chunks may exceed it. A download
 * that is merely slow keeps its leash; one that has stopped moving settles.
 *
 * Where the platform cannot report progress (Response.body is absent: jsdom,
 * and Safari before 14.5), the body still gets its own fresh window rather
 * than the old infinity.
 */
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
    // An abort is the deadline firing and has to reach the caller as a
    // timeout. Anything else is a body that died mid-download, which is the
    // PARSE_FAILED case and must not surface as a raw TypeError.
    if (e && e.name === 'AbortError') throw e;
    return PARSE_FAILED;
  }
  if (!contentType.includes('application/json')) return text;
  // A body that dies mid-download, or a proxy error page mislabeled as JSON,
  // must not surface as a SyntaxError.
  //
  // A Google photo link comes out of the reply as null, so whoever it belonged
  // to is drawn with their initial (lib/avatarImage.js says why). Only a body
  // that names the host pays for the reviver; once the server is current, none
  // does.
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
  // The absolute deadline is fixed when the request starts and is never
  // rearmed. Every rearm below is clamped to what is left of it, so the idle
  // window can shorten the wait and can no longer extend it past this point.
  // See MAX_REQUEST_MS.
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
  /* A CALLER'S OWN SIGNAL IS HONOURED, NOT SILENTLY DROPPED.
     `signal: controller.signal` is set AFTER the spread, so a signal passed in
     by a caller was overwritten by the deadline controller and did nothing.
     That left the client with no cancellation primitive at all: the only thing
     that could ever abort a read was its own timeout. The screens that needed
     to cancel one worked around it instead, each keeping an `alive` ref or a
     request generation and throwing the late answer away after it arrived.
     Linking the two controllers is what LiveDemo's fetchOnce already does. */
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
    // Both failure modes become errors with copy a person can act on. The
    // raw TypeError ("Failed to fetch") used to surface verbatim in every
    // catch block that renders err.message.
    /* Told apart, because they are different events to the caller: the
       deadline expiring is something to report, and a caller cancelling is
       something it asked for and must be able to recognise rather than
       surface as "the connection timed out". */
    if (e && e.name === 'AbortError' && callerSignal && callerSignal.aborted) throw e;
    if (e && e.name === 'AbortError') throw timeoutError();
    throw connectionError();
  } finally {
    if (timer) clearTimeout(timer);
    if (unlinkCaller) unlinkCaller();
  }
}

// Guard a 2xx before it is returned as data. Every endpoint is JSON, so a
// success that is not usable JSON is a network problem wearing a 200. Returns
// the error to throw, or null when the reply is genuine.
function badResponseGuard(res, data, method) {
  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) return captivePortalError();
  if (data === PARSE_FAILED) return badReplyError(method);
  return null;
}

// Mid-session token death (password change, account claim, sign out
// everywhere, a ban, or an expired token that could not be renewed). Without
// this, every request fails 401 forever while the UI looks merely flaky. We
// clear the token so isLoggedIn() goes false and the next boot lands on
// sign-in, and we announce it once: App.js listens for 'flock-toast' and
// routes to sign-in on 'flock-session-expired'; socket.js tears down its
// connection on the same event so the dead token stops being re-presented.
//
// An access token that has merely run out is NOT this. It used to be, every
// day, for everyone: nothing renewed the 24h token. request() now renews the
// session before the token runs out and once more on a 401 "Token expired",
// and only a renewal the server refuses reaches this.
//
// Exclusions: the auth flows themselves (a wrong password is 401 and is not
// an expired session), requests that carried no token, and account deletion
// answering { reauthRequired } (that 401 is a re-prompt, not a dead session).
// '/api/auth/logout' covers '/api/auth/logout-all' too: a 401 while telling
// the server we are leaving is not an expired session needing a notice — we
// are signing out on this device either way, and announcing "your session
// expired" over a sign-out the user asked for is a lie with a toast on it.
const AUTH_FLOW_PREFIXES = ['/api/auth/login', '/api/auth/signup', '/api/auth/google', '/api/auth/apple', '/api/auth/logout'];
let sessionExpiryAnnounced = false;
// The access token a session died holding, for the ONE logout() that follows.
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
  // Another tab signed in as someone else while this request was out. The
  // session that died is this tab's; the one in storage now is not, and the
  // wipe below would sign that tab out. This tab reloads instead (see WHOSE
  // TAB THIS IS).
  if (!storedSessionIsThisTabs()) {
    announceAccountSwitch();
    return true;
  }
  // Kept for the sign-out App.js runs on the event below (see
  // endedSessionToken), which the wipe would otherwise leave with no token.
  endedSessionToken = getToken();
  // A dead token is a sign-out, so it clears what a sign-out clears. Dropping
  // only the token here was the second half-clearing path that let the
  // previous user's location and deleted-DM list outlive their session.
  // Except an invite handed over by the invite page, when the session was
  // already dead at this page load: holdInviteHandoff says why.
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
 * RENEWING THE SESSION — read before changing anything about the token.
 *
 * The access token lives 24 hours and nothing used to renew it, so every user
 * was signed out a day after signing in: in the middle of a chat, when the
 * server's socket recheck found the token expired, or at the next launch,
 * when GET /api/auth/me answered 401. A sign-in now also returns a refresh
 * credential, and POST /api/auth/refresh trades it for a new access token and
 * a new credential (backend/services/refreshTokens.js has the server's rules).
 * Four things here make that invisible:
 *
 *  1. AHEAD OF TIME. request() renews before sending once the token has less
 *     than RENEW_AHEAD_S left, and a timer does the same for a session that is
 *     only using the socket (a chat left open sends no REST at all). Coming
 *     back to the app and coming back online check too, because a backgrounded
 *     tab's timers are frozen.
 *  2. AFTER THE FACT. A 401 "Token expired" is renewed once and the request
 *     sent again. That is safe for a write as well as a read: authenticate
 *     refused the request before any handler ran, so nothing happened.
 *  3. ONE AT A TIME. Every caller shares one renewal in flight. The server
 *     rotates the credential on use, so two renewals racing from one tab would
 *     spend it twice; it forgives that for a couple of minutes, and this keeps
 *     it from being asked to.
 *  4. THE WIRE IS NOT A VERDICT. A renewal that fails because the network did
 *     leaves the session alone and the caller hears a network error, exactly
 *     as for any other request. Only the server refusing the credential (401,
 *     or 403 for a ban) ends anything, and it ends it through
 *     handleSessionExpiry above, the same as before.
 *
 * The renewed token is the SAME sign-in (lib/sessionIdentity.js): same account,
 * same auth_time. 'flock-token-refreshed' tells services/socket.js to re-dial
 * with it, keeping every room, before the server's recheck finds the old one
 * expired.
 */
const RENEW_AHEAD_S = 6 * 60 * 60;
// A floor under how often a renewal is attempted ahead of time. A token that
// has actually run out is always worth one attempt; this only stops a device
// whose sums go wrong from renewing on every request.
const RENEW_MIN_GAP_MS = 60 * 1000;
const RENEW_RETRY_MS = 60 * 1000;
const RENEW_PATH = '/api/auth/refresh';
// The longest the renewal timer is set for in one go. Browsers clamp long
// timers and freeze them in the background, so it wakes up and re-reads the
// token rather than trusting one very long wait.
const RENEW_TIMER_CAP_MS = 6 * 60 * 60 * 1000;

// Seconds of life the token has left, or null when it cannot be read. Measured
// from when this device received it (TOKEN_RECEIVED_KEY), so a wrong device
// clock does not move it; falls back to exp against the clock for a token
// stored before that key existed.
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
// Resolves 'ok' (this device holds a live session for the same sign-in),
// 'dead' (the server refused the credential, which is now forgotten) or
// 'gone' (the session was cleared on this device while the renewal was out).
// Rejects on the network and on a server fault, which prove nothing about
// the credential.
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

  // The device moved on while this was out: a sign-out wiped it, or another
  // tab renewed first and stored its own answer. Neither may be overwritten.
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
  // A 400 is the server refusing a credential it cannot even read (not a
  // string, or wider than any it issues), which no retry can fix: kept, it
  // was renewed every minute for ever while every request failed with the
  // server's "sign in again" message and never actually signed the person
  // out. Only when the answer is our API's JSON, so a gateway's page is
  // still read as the network rather than as a verdict on the credential.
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

// Whether a renewal ahead of time is due right now. Synchronous, so a request
// with nothing to renew goes out exactly as it did before renewal existed,
// without so much as an extra tick in front of it.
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
    // A token with life left in it is still good, so the caller goes ahead
    // with it. One that has run out would only earn a 401 that ends the
    // session, so the caller hears the network error instead and the session
    // survives the dead spot.
    if (left <= 0) throw err;
  }
}

// For the few callers that send the token with their own fetch rather than
// through request() (the moderation console): the renewal to wait for when one
// is due, and null when nothing is, so a caller with nothing to renew does not
// take so much as an extra tick. The promise rejects only where renewIfDue
// does, for a token that has already run out.
export function ensureFreshSession() {
  return renewalIsDue() ? renewIfDue() : null;
}

// After a 401 "Token expired": the token to send the request again with, or
// null when there is none and the 401 stands. Throws when the renewal could
// not reach the server (the session is kept), or when the session was
// cleared on this device meanwhile (nothing to announce: it was a sign-out).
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

// What a request hears when this device was signed out while it waited on a
// renewal. A 401, because it is one, but not sessionExpired: the sign-out
// already happened on purpose and must not be announced as an expiry.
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
  // Another tab renewed, or signed in or out. The timer follows the token this
  // tab now holds, and a renewal of the SAME sign-in is passed on so this
  // tab's socket re-dials with it too.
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
  // About 150 route catch blocks answer a 5xx with "Failed to <step>", and the
  // global handler with "Internal server error": words naming the failed step
  // for a log, not sentences for a person. They reached the screen word for
  // word ("Failed to get flocks" on the Nest after a database blip), in place
  // of the caller's own copy.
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
    // When our own app authored the 502/503/504 body with a real sentence,
    // that sentence is kept rather than thrown away for the generic one.
    message = "Flock's servers are having a moment. Try again in a minute.";
  }
  // Carry the machine-readable bits: callers key off err.code (e.g.
  // 'UPGRADE_REQUIRED' from the Birdie free-tier meter) and err.status. The
  // message alone is display copy and not a stable contract.
  const err = new Error(message
    || (invalidDefault ? "That didn't look right. Check it and try again." : 'Something went wrong on our end. Try again.'));
  err.status = res.status;
  // Whether err.message is a sentence written for this person (the server's
  // own, or one chosen above for the case) rather than a generic line. A
  // caller with better copy of its own hands it to userMessage(), which uses
  // the caller's copy whenever this is false.
  err.userFacing = Boolean(message);
  if (expired) err.sessionExpired = true;
  if (data && typeof data === 'object') {
    err.code = data.code;
    err.data = data;
  }
  return err;
}

/**
 * WHAT A PERSON SEES WHEN SOMETHING FAILS.
 *
 * A catch block that shows err.message trusts that the error came from this
 * file, and many do not: a TypeError thrown inside the same try, a native
 * plugin's rejection, a socket refusal. Those carry text written for a log
 * ("undefined is not an object (evaluating ...)", "AuthorizationError error
 * 1000"). userMessage(err, fallback) returns the error's own message only when
 * this file built it as display copy (a sentence the server wrote for people,
 * one of the network lines above, the session-expired line), and otherwise
 * logs the error and returns the caller's fallback.
 */
export function userMessage(err, fallback) {
  const fromHere = Boolean(err) && (err.userFacing === true || err.isNetworkError === true || err.sessionExpired === true);
  if (fromHere && typeof err.message === 'string' && err.message) return err.message;
  if (err) console.warn('[flock] error kept off the screen:', err && err.message ? err.message : err);
  return fallback;
}

async function request(endpoint, options = {}) {
  const { timeout, retry, account, ...fetchOptions } = options;
  // `account` (see currentAccount below) holds a request to the account that
  // asked for it before a wait of its own, such as a location fix. Captured
  // with nobody signed in, there is nobody to send it for.
  if (account === null) throw sessionEndedError();
  // Nothing goes out from a tab whose account another tab has replaced, not
  // even a renewal (see WHOSE TAB THIS IS). Asked again after the renewal,
  // which awaits.
  const signingIn = SIGN_IN_DOORS.some((p) => endpoint.startsWith(p));
  if (!signingIn) refuseIfAccountMoved();
  // The account this request was made for. The tab check compares with the
  // tab's account NOW, and a renewal can wait long enough for this account to
  // sign out on this tab and another to sign in, which makes the next account
  // the tab's: a save made for the first went out on the second one's token.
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
  // One renewal per request after a 401 "Token expired", and the request sent
  // once more on the renewed token. Not an attempt in the retry budget above:
  // the server refused the request before running it, so resending is not the
  // duplicate write that budget exists to prevent.
  let renewedAfterExpiry = false;

  let attempt = 0;
  for (;;) {
    // Fail fast when the device knows it has no network. The alternative is
    // a spinner that runs the full timeout for a request that cannot succeed.
    if (isOffline()) throw connectionError();

    let res;
    let data;
    try {
      // The body is read inside the deadline, not after it. See the note on
      // fetchWithTimeout: reading it out here is what let a stalled reply hang
      // forever with the abort timer already cancelled.
      ({ res, data } = await fetchWithTimeout(`${BASE_URL}${endpoint}`, { ...fetchOptions, headers }, timeoutMs));
    } catch (err) {
      // Timeouts are excluded on purpose: one already cost the full 15s, and
      // a stalled connection is not a blip. Retrying it would stack up to
      // ~48s of spinner. Fast connection failures are the ones worth re-running.
      if (canRetry && !err.isOffline && !err.isTimeout && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt] * (0.75 + Math.random() * 0.5));
        attempt += 1;
        continue;
      }
      throw err;
    }
    // An answer for an account that has signed out on this tab since it was
    // asked, with another signed in, is not the new account's: a revoked
    // session's 401 handled below would sign the newcomer out.
    if (madeFor && accountOf(getToken()) !== madeFor) throw sessionEndedError();

    if (canRetry && RETRYABLE_STATUSES.includes(res.status) && attempt < RETRY_DELAYS_MS.length) {
      await sleep(RETRY_DELAYS_MS[attempt] * (0.75 + Math.random() * 0.5));
      attempt += 1;
      continue;
    }

    // The access token ran out between the check above and the server (or
    // this device could not renew ahead of time). The exact sentence
    // middleware/auth.js answers an expired token with; every other 401 is
    // a revocation that no renewal can undo, and goes straight on below.
    if (res.status === 401 && token && mayRenew && !renewedAfterExpiry
      && data && data !== PARSE_FAILED && data.error === 'Token expired') {
      renewedAfterExpiry = true;
      const next = await renewAfterExpiry(token);
      // Whether or not it renewed: the renewal answers null once the session
      // has changed, and this 401 would then be handled below as this tab's
      // expiry, signing out whoever signed in meanwhile.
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

// Auth
// Re-send the signup confirmation link. Rate limited server-side: one every
// 60 seconds and five an hour, so the caller must sit on a cooldown rather
// than letting the button be tapped repeatedly.
export async function resendVerificationEmail() {
  return request('/api/auth/resend-verification', { method: 'POST' });
}

/* WHY AN AUTH ATTEMPT ENDED
   'signup' and 'login' fire only on the way out of a successful call, so
   everything between a person opening the form and holding an account has been
   invisible: six signups against 244 production pageviews, with no way to tell
   a hard product bug from nobody wanting one. These two events are the other
   half of that ratio.

   The reason is a status bucket, never the server's message. Those strings are
   written for a person, they are rewritten whenever the wording improves, and
   several of them quote something the user typed. A status code is stable,
   low-cardinality, and says nothing about who was refused.

   TWO REFUSALS ARE DELIBERATELY NOT RECORDED AT ALL.

   403 on these routes is the age gate (backend/routes/auth.js UNDERAGE_MSG).
   PostHog merges a device's anonymous history into whoever eventually signs up
   on that device, so recording it would leave a permanent "claimed to be under
   13" mark on the profile of a real 13-year-old who mistyped a year, in
   exchange for a count that is already in the server logs. Renaming the bucket
   does not help: on the signup path 403 means only that one thing, so any label
   for it is the same disclosure wearing a different word.

   needsDob is not a failure. The screen collects a date and calls straight
   back, exactly like the session-expiry exclusion further up this file. */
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
// Backend hard-deletes the user row (DELETE /api/users/me); we drop the local
// token afterward so the app falls back to the logged-out state.
// Deletion now requires proof the person holding the token is the account
// owner, because a stolen token could otherwise destroy an account outright
// and, for Apple users, revoke their Apple grant. Password accounts send their
// password; OAuth accounts prove a recent sign-in instead, so they send
// nothing and the backend checks how old the token is.
//
// A 401 here carries `reauthRequired`, which is 'password' when the caller
// should be asked for one, or 'reauth' when they need to sign in again. The
// caller is expected to catch that and re-prompt rather than treat it as a
// failure. Deletion must stay reachable and must genuinely complete: it is an
// App Store requirement, not a nicety.
export async function deleteAccount(password) {
  const data = await request('/api/users/me', {
    method: 'DELETE',
    ...(password ? { body: JSON.stringify({ password }) } : {}),
  });
  // The account is gone, so there is no server left to tell and no token worth
  // presenting — but the device wipe is the same one sign-out performs. The
  // caller (App.js) still runs endSession() afterwards for the UI teardown.
  clearLocalSession();
  return data;
}

// A copy of everything the account holds, as JSON.
//
// The route has existed and been unreachable: nothing in the app called it, so
// the privacy policy told people to email and ask instead, and answering those
// by hand is work the server was already able to do in one request.
//
// Three things this has to get right, and each is a property of THIS endpoint
// rather than a house style:
//
//   retry: false. It is a GET with a server-side effect. Every call spends one
//   of the owner's export slots (exportRequests.record), so the automatic
//   502/503/504 retry would burn three of them on one tap. routes/checkin.js
//   sets the same flag for the same reason, and the note on canRetry in
//   request() names exactly this case.
//
//   The password rides in a HEADER, not a body. GET has no body, and the
//   backend reads x-export-password. deleteAccount sends its proof in the body
//   because DELETE has one; the two are not interchangeable.
//
//   A 401 carries reauthRequired ('password' when the caller should be asked
//   for one, 'reauth' when an OAuth account needs a fresh sign-in) and is a
//   re-prompt, not a failure. request() already knows not to treat it as an
//   expired session (see handleSessionExpiry).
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
// dobGranularity: 'year' when the date was DERIVED from a birth year (the
// screens send December 31 of the typed year). The server refuses to write a
// derived date onto an account that already exists, because rounding a real
// birthday down can freeze a real account for good; it answers needsDob
// without a granularity so the screen asks for the full date instead. Omit it
// and the date is taken as typed.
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

// opts.reconfirm, on the three OAuth calls below: the person is already signed
// in and is proving it again inside the delete or export dialog
// (components/auth/OAuthReconfirm.js). The fresh token is still stored,
// because it is the proof the refused request was missing. It is not a sign-in
// though, so it records no login or login_failed and does not identify the
// device. Identifying it is also wrong when a different account answers the
// sheet: the dialog ends the session for that case, and PostHog would have
// merged this device into the other person's history a moment before.
//
// It also goes to the server as `reconfirm: true`, which refuses to CREATE an
// account for an Apple ID or Google account that has none (403 noAccount).
// That refusal used to come for free from the missing date of birth, and the
// iPhone app no longer sends or is asked for one.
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
// opts.nonce is the website's nonce (getAppleNonce above).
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

// The owner's live 0-100 number. Free at every tier — the number users see is
// never for sale; it is labelled as the venue's own claim (the category-
// derived "the {venue-type} says" attribution the API computes), expires
// server-side after 90 minutes, and recent user reports outrank it.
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

// Roost's T0 insight cards (components/VenueInsightCards.js). Deterministic
// facts with a source on every number, refusals as data. A 403 is the Pro
// gate answering, which the component renders as a plan line, not an error.
export async function getVenueAdvisorCards() {
  // Same deadline as Birdie, for the same reason: the cards are built from
  // the fact engine and may end in a model call, and a 15 s client deadline
  // against a server that is still working discards a real answer.
  return request('/api/venue/advisor/cards', { timeout: AI_TIMEOUT_MS });
}

// Roost, the venue advisor's chat surface (components/VenueAdvisorChat.js).
// /questions serves the four suggested chips this venue's data can answer, the
// rest grouped behind a disclosure, and whether the typed-question field is on.
export async function getAdvisorQuestions() {
  return request('/api/venue/advisor/questions');
}

// The chip path. Exactly one intent id from the registry, and nothing else:
// the server 400s any other key on this endpoint BY SHAPE, which is the
// guarantee that a chip answer is never reachable by typing. Do not add a
// free-text parameter here; free text has its own door below.
// Both advisor routes answer with a `mode`, and it is the only field worth
// recording: 'refusal' means Roost declined, 'template' and 'phrased' mean it
// answered from this venue's own numbers, 'advice' means it answered from
// general knowledge instead, and 'small_talk' means the owner said hello or
// thanks and got a greeting back with nothing read. A surface whose refusal
// rate nobody watches is a surface that quietly stops working, and refusals
// here are the expected outcome for a venue with thin data rather than a bug,
// so the difference has to be visible. Small talk is kept apart from refusal
// for the same reason: a refusal rate padded by every "thanks" is not a
// refusal rate.
//
// The allowlist is not decoration. The backend's field is `mode`, not `kind`,
// and its values come from services/advisorPhrasing.js and
// services/advisorFreeText.js; anything else is a shape this client did not
// expect and reads as 'unknown' rather than being passed through, because a
// property whose categories the server can invent is a property nobody can
// build a chart on.
const ADVISOR_ANSWER_MODES = ['refusal', 'template', 'phrased', 'advice', 'small_talk'];
function advisorAnswerMode(data) {
  const mode = data && data.mode;
  return ADVISOR_ANSWER_MODES.includes(mode) ? mode : 'unknown';
}

// Whether the question was a follow-up the answer above it suggested
// (components/VenueAdvisorChat.js nextSteps), so the suggestions can be
// judged by whether owners tap them. One fixed value or nothing: the caller
// cannot put a word of its own on the event.
function advisorVia(opts) {
  return opts && opts.via === 'follow_up' ? { via: 'follow_up' } : {};
}

export async function askAdvisor(intentId, opts = {}) {
  const data = await request('/api/venue/advisor/ask', {
    method: 'POST',
    body: JSON.stringify({ intentId }),
    // ROOST IS CHARGED BEFORE IT RUNS AND NEVER REFUNDS, so a client that
    // gives up early does not save money, it throws the answer away. The
    // server budgets 30 s per model call and a typed question is two of
    // them; the default 15 s here aborted the hard questions, the component
    // showed "That did not go through", and the retry was a second charge
    // that would time out the same way. Birdie's deadline, and the comment
    // beside it, are the precedent.
    timeout: AI_TIMEOUT_MS,
  });
  // Which chip, because the intent id is a fixed key from a registry in this
  // repo and not anything a person typed. Knowing WHICH question owners press
  // is the only way to tell a used surface from a decorated one.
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
// `opts.previous` is the last answer's `context`, sent back as the server
// gave it, so "what else" and "what about Wednesdays" are read against that
// answer (backend services/advisorFollowOn.js). The server checks every part
// of it before use.
export async function askAdvisorQuestion(question, opts = {}) {
  const previous = opts && opts.previous && typeof opts.previous === 'object' ? opts.previous : null;
  const data = await request('/api/venue/advisor/question', {
    method: 'POST',
    body: JSON.stringify(previous ? { question, previous } : { question }),
    // Two sequential model calls at up to 30 s each; see askAdvisor.
    timeout: AI_TIMEOUT_MS,
  });
  // NOT the question, and not the answer text either. A typed question is an
  // owner describing their own business in their own words, and the response
  // echoes it back in `question`, so the only safe thing to read off this body
  // is the mode.
  track('roost_question_asked', { kind: 'typed', answer: advisorAnswerMode(data), ...advisorVia(opts) });
  return data;
}

// The owner's answer to Roost's question before a typed question goes to
// Google's Gemini (App Store Guideline 5.1.2(i); backend migration 127).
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
//
// `quiet` asks without counting. invite_link_created counts a member reaching
// for the link: one per Share tap, one per replacement, one per plan created.
// The chat's invite sheet also asks when it opens and when the app comes back
// to the front, so the tap has the live link in hand before it happens; those
// asks are not anyone sharing, and counting them would turn the event into a
// count of sheet opens.
export async function createFlockInviteLink(flockId, regenerate = false, { quiet = false } = {}) {
  const data = await request(`/api/flocks/${flockId}/invite-link`, {
    method: 'POST',
    body: JSON.stringify({ regenerate }),
  });
  if (!quiet) track('invite_link_created', { regenerate });
  return data;
}

// The other end of that link: redeem it for real membership.
//
// The invite page's primary action, and the only authenticated route on the
// guest surface. Answers { flockId, flockName, joined }, where `joined: false`
// means the caller was already a member and should simply be taken to the chat.
// The token is a bearer credential, so it is never put in a query string and
// never sent to analytics: the event below carries whether it worked, not what
// was redeemed. See services/inviteHandoff.js for the state machine around it.
export async function joinFlockByInviteToken(token, guestToken) {
  // guestToken is the guest identity this person used on the invite page
  // before they had an account, carried through signup by inviteHandoff so the
  // join can retire the by-name RSVP row that would otherwise count them
  // twice. Optional, and never load-bearing: the server hides on a UUID match
  // and quietly ignores anything else.
  const data = await request(`/api/guest/${encodeURIComponent(token)}/join`, {
    method: 'POST',
    ...(guestToken ? { body: JSON.stringify({ guestToken }) } : {}),
  });
  track('invite_link_joined', { already_member: data?.joined === false });
  return data;
}

export async function getCurrentUser() {
  const data = await request('/api/auth/me');
  // A boot on a stored session never passes through login(), so this is where
  // an identify that has to wait for consent learns whose it is, and where the
  // app reads the account's own analytics setting at launch.
  rememberSignedInUser(data && (data.user || data));
  return data;
}

// Sign out: tell the server, then wipe the device. In that order, and the
// second half is not conditional on the first.
//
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
// POST /api/auth/logout-all is the one that revokes everything, by bumping
// token_version (logoutAll below).
//
// NEVER RENEWS. This runs beside the wipe, and a renewal answered after the
// wipe would write a session back onto the device (mayRenewBefore). So the
// token it sends may have run out, and the server takes one that has (only
// run out: revoked is still refused). When the session already died on this
// device (handleSessionExpiry wiped it before App.js called this), it sends
// the token that session died holding (endedSessionToken), so the push row
// still goes with it.
//
// FAILURE BEHAVIOR, which is the whole point: the local wipe is synchronous and
// runs whether the server answers, refuses, or never hears us. A user hitting
// Log out in a basement with no signal is signed out of that phone, full stop.
// A short timeout keeps a hung connection from holding the caller.
const LOGOUT_TIMEOUT_MS = 4000;

// The push token this device holds, handed over at sign-out by
// services/firebase.js, which owns that key and has to read it before the wipe
// in logout() removes it (unregisterPushToken runs first in App.js's
// endSession). Held for the one logout() that follows and cleared by it, so it
// can never ride along with a later session's sign-out.
let signOutPushToken = null;
export function handOverPushTokenForSignOut(token) {
  signOutPushToken = typeof token === 'string' && token.length >= 8 && token.length <= 1024 ? token : null;
}

export async function logout() {
  // A tab whose account another tab has already replaced has nothing of its
  // own left to sign out of. Carrying on would retire the other account's
  // refresh credential on the server and wipe its session from this browser,
  // signing out the tab that just signed in. It reloads instead.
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
  // Issued before the wipe so it carries a live credential, with the header
  // pinned explicitly so the order of these two lines can never quietly become
  // load-bearing. .catch() here, not try/await: nothing this returns can
  // change what happens next.
  const told = token
    ? request('/api/auth/logout', {
      method: 'POST',
      timeout: LOGOUT_TIMEOUT_MS,
      headers: { Authorization: `Bearer ${token}` },
      ...(Object.keys(body).length > 0 ? { body: JSON.stringify(body) } : {}),
    }).catch(() => null)
    : null;
  // With no STORED token, the path that removed it has already made the call
  // on the invite handoff (handleSessionExpiry, when a stored session is found
  // dead at boot and App.js endSession lands here second), and this clear must
  // not undo it. The token that session died holding (endedSessionToken) rides
  // along only so the server can drop the push row; it is not a live session.
  // A stored token is a session somebody is leaving: everything goes.
  clearLocalSession({ keepInviteHandoff: !storedToken && !sessionSeenLive });
  if (told) await told;
}

// Flock Pro — { isPremium, paywallEnabled, birdie: { limit, used, remaining } }.
// Source of truth for premium state; users.is_premium is set by the RevenueCat
// webhook, so re-fetch after a purchase/restore to pick up the flip.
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
// plans is empty whenever checkout is off, and the page must then show no
// price at all. hasWebSubscription is null, not false, when Stripe could not
// be asked. A 503 with retryable means the plan state is unknown, which the
// GET retry above already rides out.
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
//
// options.from ('forecast' | 'birdie' | 'settings' | 'pro_page') and, for a
// forecast, options.place send the buyer back to what they were blocked from
// after paying; options.code applies a promotion code from a shared link. The
// server checks all three against fixed shapes.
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
// Stripe is the checkout and venue_subscriptions is the record, written by the
// signed webhook and by the confirm call below.
//
// GET /api/venue-billing/status -> { billingEnabled, checkoutAvailable, plans,
// trialDays, taxAdded, verified, tier, source, status, expiresAt, canManage }.
// plans is empty whenever checkout is off, and the dashboard then shows no
// price from it.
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

// Venue profile
//
// THE B2B SURFACE HAD NO INSTRUMENTATION AT ALL, and it is the revenue story.
// The three captures in this section are the smallest set that answers whether
// it is alive: does an owner who opens onboarding finish a profile, does an
// owner ever ask to be verified, and does anyone use Roost. None of them
// carries the venue: the place id and the name stay out for the same reason
// they stay out of a vote, and the owner is already identified by account id,
// so an event naming their bar is a record of which real business this person
// runs sitting in a vendor.
// Whether a verified owner already holds this Google place. Asked at
// onboarding step one.
export async function checkVenueClaim(placeId) {
  return request(`/api/venue-profile/claim?placeId=${encodeURIComponent(placeId)}`);
}

export async function createVenueProfile(data) {
  const created = await request('/api/venue-profile', { method: 'POST', body: JSON.stringify(data) });
  // Whether the claim named a real Google place is the whole difference
  // between a profile that can ever be verified and a typed-in draft that
  // cannot, and it is a boolean, not an identifier.
  //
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

// The owner's half of verification. Until this existed the dashboard told an
// unverified owner to verify their venue in three places and nothing anywhere
// started one, so the instruction was a dead end (found on TestFlight,
// 2026-08-21). No body: the claim already names the place, and there is
// nothing an owner could type that a hand-checked ownership decision should
// be made from.
//
// Idempotent server-side, first press wins, so a second tap cannot move the
// claim in the admin queue. Answers 200 with { verification_status,
// verification_requested_at, message } on success and on a repeat; the
// message is display copy and is printed verbatim by both surfaces that
// offer the button.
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
// A verified venue's upcoming events, soonest first, for the venue card's
// "Happening here" list. The server leaves out past and undated events, a
// banned or unverified owner's, taken-down ones, ones this account reported,
// and drink events for an account it does not know is 21.
export async function getPublicEvents(placeId) {
  return request(`/api/venue-dashboard/public-events/${encodeURIComponent(placeId)}`);
}

export function isLoggedIn() {
  return !!getToken();
}

// Profile
// `bio` rides the same PUT (server caps it at 200 characters). It is optional
// here for the same express-validator reason saveFlockVenue strips nullish:
// undefined keys fall out of JSON.stringify, so an older backend that has not
// learned the field yet simply never sees it.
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
  // A password change bumps token_version and the server mints a replacement
  // session in the same answer. It was dropped here, so the very next request
  // 401'd and the app said "Your session expired" for a change that had just
  // succeeded. Stored before anything else can run, refresh credential and
  // all: the bump ended the old credential along with the old token.
  if (data && typeof data.token === 'string' && data.token) storeSession(data);
  return data;
}

// POST /api/auth/logout-all bumps token_version: every device is signed out,
// this one included. Built and tested long before anything called it.
export async function logoutAll({ account } = {}) {
  return request('/api/auth/logout-all', { method: 'POST', ...(account !== undefined ? { account } : {}) });
}

// The whole profile row, which is where `phone_discoverable` lives.
// GET /api/auth/me (what `getCurrentUser` reads, and what the app's `authUser`
// is) does not select that column, so a Settings switch drawn from `authUser`
// would read Off for somebody who is findable. This is the read that tells the
// truth about it.
export async function getUserProfile() {
  return request('/api/users/profile');
}

// The person card behind a tap on someone's face: id, name, photo, bio.
// Answers 404 when either side has blocked the other (and on a backend that
// does not ship the route yet), so callers treat any failure as "no card",
// never as an error worth showing.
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

// Completed and cancelled flocks, newest first. Answers { flocks: [...] } with
// each row carrying its venue fields and a members array of
// { id, name, profile_image_url }.
export async function getFlockHistory() {
  return request('/api/flocks/history');
}

// "Do it again": clone a finished flock into a fresh one. Mirrors createFlock's
// contract — event_time is the one field POST /api/flocks requires from this
// client, so the caller passes the fresh time and gets back { flock } exactly
// like createFlock does.
export async function rerunFlock(id, { event_time } = {}) {
  const data = await request(`/api/flocks/${id}/rerun`, {
    method: 'POST',
    body: JSON.stringify({ event_time }),
  });
  track('flock_rerun', {});
  return data;
}

// --- Flock edits (PUT /api/flocks/:id, creator only) ---
//
// App.js used to call this route with two bare fetch()es that never looked at
// res.ok, so a 403 (not the creator), a 404 (deleted flock) or a 400 all read
// as success and the optimistic local state quietly diverged from the server.
// Routed through request(), they now throw the standard error object
// (err.status, err.code, err.data) that every other caller already handles.
//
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

// Assign or change a flock's venue.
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
      // Optional. Confirming from the vote panel used to be two PUTs (venue,
      // then status), and every member got two lock-screen pushes seconds
      // apart. One PUT carrying both is one push: the server skips the
      // "Plan updated" push when the same request confirms.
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

/* PINNED MESSAGES (migration 068). Shared pins: anyone in the thread can
   pin, up to three, and everyone sees them. Both answer with the WHOLE new
   list rather than the one row that changed, because the server is the only
   thing that knows what this reader is allowed to see: a pin whose message
   was posted by somebody they blocked is filtered out of their copy, so a
   client splicing one row into a list it already had would be guessing. */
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

// "Nurturing friendship, one flock at a time" is the promise on the landing
// page, and this is the event that tests it. A flock that never leaves
// 'planning' is a night that never happened, which is the exact failure the
// product claims to prevent. `status`
// is safe to send because it is one of the four values checked on the line
// above and can never be anything else.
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

// Invite happens twice in this product and only one of them was ever counted.
// createFlock() carries invited_count, which covers the people picked while
// the flock was being made; this is the OTHER door, adding people to a plan
// that already exists, and it is the one a host uses when a night grows. With
// it dark, a flock that started solo and became a group was indistinguishable
// from a flock that stayed solo, which is the single most important thing to
// be able to tell apart in a product about groups.
//
// A count and nothing else. Who was invited is a social graph.
export async function inviteToFlock(flockId, userIds) {
  const data = await request(`/api/flocks/${flockId}/invite`, {
    method: 'POST',
    body: JSON.stringify({ user_ids: userIds }),
  });
  track('invite_sent', { count: Array.isArray(userIds) ? userIds.length : 0 });
  return data;
}

// Does an invited person ever answer? Five flocks have been created and
// nothing has ever recorded whether a second person said yes to one, which is
// the difference between a product with a group in it and a to-do list.
// `surface` because a guest answering on the invite page and a member
// answering in the app are THE SAME STEP of the same funnel, and giving them
// two event names would have made every answer-rate a choice of which half to
// believe. One name, one property that says which door. The guest half is
// anonymous by construction: person_profiles is 'identified_only', so a guest
// who has no account gets no person profile out of it.
//
// `guestTokens` is optional: the guest identities this device answered invite
// links under, for this person (services/inviteHandoff.js storedGuestTokens).
// The server retires this plan's matching by-name answer so the accept does not
// count the person twice, and ignores anything else. A body, never a query
// string: each one is a bearer credential for a guest row.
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

// Did the night happen, and did the people who said yes turn up? This is the
// only measurement behind the reliability score, and the whole anti-flake
// claim rests on it. Two counts, no names: which member was marked a no-show
// is the creator's business and stays in flock_members.attendance.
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

// The cost panel. Admin only, gated server side by requireAdmin on the whole
// admin router, so this is the only reader and there is no client-side check
// worth writing here.
//
// Everything it returns is labelled with what KIND of number it is: `observed`
// is priced from the app's own meters, `worstCase` is priced from the ceilings
// in the code, and `reconciled` is the only figure a human has read off an
// invoice. The screen must keep them apart. See backend/services/costModel.js.
export async function getAdminCosts() {
  return request('/api/admin/costs');
}

// Record a vendor's bill against one reconciled cost line (Google Cloud's paid
// invoice, Railway's estimated bill for the period), from the admin dashboard,
// so the figure never has to be edited in code again.
// Server validates the id against costModel.RECONCILED, the amount, and the
// date; the response carries the merged block the panel then re-renders.
export async function saveAdminReconciled({ id, usdPerMonth, asOf, note }) {
  return request('/api/admin/costs/reconciled', {
    method: 'POST',
    body: JSON.stringify({ id, usdPerMonth, asOf, note }),
  });
}

// THE OWNER'S MONEY HUB (the admin Overview tab). Admin only, enforced by
// requireAdmin on the whole admin router, so there is no client-side check
// worth writing here.
//
// GET /api/admin/money reads Stripe, RevenueCat, BestTime's key endpoint, the
// cost model, the expense list, the served forecasts and the collector in one
// payload (backend/services/moneyHub.js). A cold read asks every vendor at
// once, so it gets a longer deadline than the default. The server holds each
// vendor answer for a few minutes (the served-forecast check for an hour) and
// honours `refresh` only once the held answer is a minute old, so the Refresh
// button cannot turn into a stream of vendor requests.
export async function getAdminMoneyHub({ refresh = false } = {}) {
  return request(`/api/admin/money${refresh ? '?refresh=1' : ''}`, { timeout: 45000 });
}

// The expense list (migration 080): the bills costModel.js does not carry.
// Amounts travel as `amount` in dollars; the server stores integer cents and
// answers with the saved row.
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

// A receipt the owner's Gmail forwarded from a vendor the expense list has
// never seen waits on the hub, counted nowhere (backend/services/
// receiptInbox.js). Confirming adds it to the list as the kind chosen;
// dismissing says it is not the company's bill, or that a receipt the server
// could not read has been checked by hand.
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

// Admin access keys (backend/middleware/adminKeys.js): the keys a tool on the
// owner's computer uses for the admin routes. The list is metadata and recent
// uses, never a key, and both calls need this signed-in session; the server
// refuses them to a key. There is no mint call here on purpose: a key is
// minted from the browser console or tools/flock-admin/admin.mjs, never from
// a dashboard button.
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

// Does the mechanic the product is named for get used? A count and nothing
// else: the venue and the place id stay out on purpose, because an identified
// event naming the bar is a record of where a specific teenager is going
// tonight. Which venue won is already in the database if anyone needs it.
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

// ONE MESSAGE'S REACTIONS, as the server holds them for this reader. The same
// history route, asked for the single row at or below this id: its cursor is
// exclusive, so `before` is the id plus one, and `limit=1` keeps the answer to
// that row. It carries the reaction rows through the same block filter as a
// full read and, being a cursor page, writes no delivery receipt. The caller
// checks the id that comes back, because a message unsent or hidden in the
// meantime answers with the row before it instead.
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

// ---------------------------------------------------------------------------
// OPENED — the receipt, which is NOT the read cursor above
// ---------------------------------------------------------------------------
//
// Two calls that look alike and mean different things, so it is worth being as
// blunt here as backend/routes/messages.js is at the routes themselves.
//
//   markFlockRead / markDmRead are the UNREAD BADGE. They say "stop counting
//   these against me". A client is free to send them from a background
//   catch-up, and this one does: a badge that runs ahead of the truth costs
//   nobody anything.
//
//   markFlockOpened / markDmOpened are a CLAIM MADE TO SOMEBODY ELSE. They
//   tell the sender that a person looked. Migration 065 exists because the
//   badge cursor was the tempting shortcut here and would have made every
//   receipt in the product a lie, so nothing may call these two except a
//   screen saying, of itself, that the thread is on screen and visible.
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

// A message carries text, an image, or both. `image_url` was missing here, so
// the REST transport — the fallback the socket client uses while its connection
// is down — could not send a photo at all: it posted a message_type of 'image'
// with no image and the server stored an empty row. Photos in a flock chat
// therefore worked only while the socket was up, which is exactly when the
// fallback is not being used. The field name matches what the flock-message and
// DM routes read (`image_url`, a data: URL).
// The three message kinds are a fixed set the UI picks from, so the kind is
// safe where the text is not. It answers whether a flock is a live
// conversation or an empty room, and whether the venue card, which exists to
// move the vote along, is ever actually sent.
const MESSAGE_KINDS = ['text', 'image', 'venue'];
function messageKind(opts) {
  const kind = opts && opts.message_type;
  if (MESSAGE_KINDS.includes(kind)) return kind;
  return opts && opts.image_url ? 'image' : 'text';
}

/* THE CHAT EVENTS USED TO COUNT SOCKET OUTAGES.
   sendMessage() and sendDM() below are the HTTP FALLBACK. App.js emits over
   the socket first and only reaches these two when `socket.connected` is false
   or the emit itself returned false, so a capture that lived only in here
   fired on the bad-network path and nowhere else. `flock_message_sent` and
   `dm_sent` therefore read on a dashboard as message volume while measuring
   how often the websocket was down, which is the one number that moves in the
   opposite direction from the thing the name promises.

   Both transports call the same event with the same props. The two branches in
   App.js are mutually exclusive by construction (the HTTP call sits in the
   `else` of the emit's own return value, which is what stops a double POST),
   so nothing is counted twice.

   `transport` is the one property added, and it earns its place: it is the
   only signal in the product that says whether websockets survive a real
   phone on real mobile data. If it ever reads mostly 'http', chat is limping
   in the field and no other event would say so. */
export function trackFlockMessageSent(opts) {
  track('flock_message_sent', { kind: messageKind(opts), transport: 'socket' });
}

export function trackDmSent(opts) {
  track('dm_sent', { kind: messageKind(opts), transport: 'socket' });
}

export async function sendMessage(flockId, text, opts = {}) {
  const sent = await request(`/api/flocks/${flockId}/messages`, {
    method: 'POST',
    // A message carrying a photo IS an upload: the image travels in the body as
    // a data: URL. On the 15s default it timed out on exactly the weak signal
    // that put the send on this transport in the first place.
    timeout: opts.image_url ? UPLOAD_TIMEOUT_MS : undefined,
    body: JSON.stringify({
      message_text: text || '',
      message_type: opts.message_type || 'text',
      venue_data: opts.venue_data || undefined,
      image_url: opts.image_url || undefined,
      thumb_url: opts.thumb_url || undefined,
      // The socket twin sends null for an absent reply; this one sends the
      // field not at all, which is what every other optional field on this
      // body does and what the validator's optional({ values: 'null' }) chain
      // expects either way.
      reply_to_id: opts.reply_to_id || undefined,
      // The socket twin's echo token, the same on both transports: the reply
      // and the sender's other devices carry it back, and App.js settles the
      // one bubble that sent it.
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
 *
 * The plan list used to be the last of eleven requests at a cold launch. The
 * outer App holds the splash on getCurrentUser(), mounts FlockAppInner only
 * once that answers, and only then does the mount effect call loadFlocks,
 * which first settles any pending invite and only then asks for the list.
 * Measured on the local stack (150 ms round trip, 4x CPU slowdown), GET
 * /api/flocks started about 440 ms after /me did, and the server answers it
 * in a few milliseconds, so all of that was waiting in line. The DM list
 * waited the same way.
 *
 * primeBootReads fires both at the moment /me goes out, when a stored session
 * exists. takeBootRead hands each one out ONCE, to the first loader that asks,
 * and forgets it; a second call, a read taken after BOOT_READ_TTL_MS, or one
 * taken under a different token than it was sent with gets null, and the
 * caller reads afresh as it always did. Nothing is stored anywhere but this
 * module's memory, so the sign-out sweep above has nothing new to clear, and
 * clearLocalSession drops the held reads as well.
 *
 * A 401 on a primed read is the 401 /me gets at the same moment, and the
 * expiry notice is latched (sessionExpiryAnnounced), so it is still said once.
 * A primed read that failed on the wire with no answer from the server is not
 * handed on as a failure: the phone may be back on signal by the time the
 * list is wanted, so the taker gets a fresh read instead. One the server
 * answered with an error is handed on, because asking again at once would get
 * the same answer.
 */
const BOOT_READ_TTL_MS = 10000;
// The Nest's own reads go out at the same moment (2026-10-07): measured the
// same way, stats, friend requests, both availability reads, entitlements,
// the profile, blocks and trusted contacts started only once the signed-in
// tree had mounted, a full round trip after /me, so those parts of the Nest
// filled in after the tab bar was already on screen. Each loader takes its
// read once, at its first call, which is the one at mount; every later call
// (a refresh, a retry, the way back to the app) reads fresh.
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
    // Held, not awaited: a read nobody ends up taking (a boot refused with a
    // 403, a session that ends first) must not surface as an unhandled
    // rejection.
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

// The DM twin already forwarded `image_url`; the rest of the body is normalised
// to match sendMessage above so the two transports and the two surfaces cannot
// drift. `message_text` is NOT NULL server-side, so an image-only DM sends '',
// never null.
// Same question for the other conversation surface, and the same answer to
// what may ride along: the recipient is not a property here. Who talks to whom
// is a social graph, and rebuilding one inside an analytics vendor is not what
// this instrumentation is for.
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

// The DM half of the opened receipt. See the block above markFlockOpened for
// why this is not the call directly above it.
//
// Keyed on the OTHER PERSON, not on a message: a DM thread has one
// counterparty, so there is no ambiguity about whose messages were on screen,
// and `lastMessageId` is optional because a thread opened from a push has no
// id to send. Absent means "everything from this person". It is sent whenever
// the screen knows one, because a bound claim is a smaller claim.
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

/* Take the pin down. There was no unpin anywhere in this product: no route,
   no socket event, no handler, so PinStrip correctly refused to draw the menu
   item it supports. dm_pinned_venues upserts on the pair, so a pin could be
   replaced forever and never cleared. */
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
  // `signal` lets the Discover search abort a request a newer one replaced.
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

// Profile Image. Multipart, so it cannot ride request() (which would set a
// JSON Content-Type and break the browser's boundary header), but it shares
// the same rails: offline fail-fast, a long upload leash instead of the 15s
// default, honest errors with err.status attached. Never retried — the server
// may have stored the image even when the response got lost.
export async function uploadProfileImage(file, { account } = {}) {
  // `account` as request() takes it (currentAccount): a caller that waited
  // first holds the upload to the account that asked.
  if (account === null) throw sessionEndedError();
  if (isOffline()) throw connectionError();
  // The same renewal request() does, ahead of time and once after a 401
  // "Token expired" (see RENEWING THE SESSION). Sending the upload again then
  // is not the retry this function refuses: authenticate turned the first one
  // away before the image was read, let alone stored.
  refuseIfAccountMoved();
  // The account the photo is for, checked after each renewal and on the
  // answer, as request() does: a renewal can wait long enough for this
  // account to sign out on this tab and another to sign in.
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

// The device's own zone rides along so the profile streak counts this
// person's calendar days. Without it the server counts UTC days, and an
// evening in the Americas splits at UTC midnight.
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

// Friends
//
// `first` is the first message to somebody who is not a friend yet, as
// { message, client_id }: it waits on the request and joins the conversation
// when they accept (lib/firstMessage.js reads the answer).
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

// Cancel on a Sent request. Only ever a request still pending: the server
// answers 404 when there is none and 409 with { status: 'accepted' } when the
// other person accepted it while this list was stale. removeFriend above
// deleted whatever the pair had, so a Cancel tapped on a row that still read
// Pending after a night with the phone locked unfriended them.
export async function cancelFriendRequest(userId) {
  return request(`/api/friends/request/${encodeURIComponent(userId)}`, { method: 'DELETE' });
}

// Where the caller stands with one person: { status, requester_id }, the
// declined row masked as the server always masks it. For a Sent row that left
// the list between two reads, to tell an accept from a withdrawal.
export async function getFriendshipStatus(userId) {
  return request(`/api/friends/status/${encodeURIComponent(userId)}`);
}

// Who a friend's code belongs to, before anything is sent:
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

// { code, url, qr }: the account's code, its link for the share sheet, and
// what the QR carries, which the server decides (lib/friendCode.js
// friendQrText).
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

// The consent switch behind find-by-phone. Turning it ON is the moment the
// server writes the digest it matches against, and turning it OFF is the
// moment that digest is erased, so this is not a cosmetic preference: nobody
// can be found by number until their own account has said yes.
// A 400 comes back when there is no usable number on the account, and the
// message it carries is the one to show.
export async function setPhoneDiscovery(enabled) {
  return request('/api/users/phone-discovery', {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}

// "Invites and Quick Add" in Settings: who can add this account to a flock
// ('everyone' or 'friends') and whether Flock suggests it to people who are not
// its friends. GET answers { invitesFrom, showInSuggestions } as they apply
// now: the account's choice, or 'everyone' and true for a choice never made,
// at any age. The server enforces both. PUT takes either field or both and
// answers the same shape.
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

// Safety endpoints get double the default leash. The server fans the alert
// out to trusted contacts before answering, and an SOS is the one request
// that must not give up early on a weak connection.
export async function sendEmergencyAlert({ latitude, longitude, accuracy, includeLocation, followUpTo, fresh, account }) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // accuracy is the phone's own radius for the fix, in metres. The server has
  // labelled coarse fixes honestly since round 23 ("treat it as the area to
  // search rather than the spot"), and until this field was sent that whole
  // layer was dead code: a cell-tower fix wrong by two kilometres mailed a
  // parent six decimal places and a pin.
  // followUpTo is set only by the location chase: the id of the alert this fix
  // belongs to, so the server can refuse it once that alert has been stood
  // down. JSON.stringify drops it when it is undefined, which is every
  // deliberate press.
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

// The stand-down. This existed on the server, fully built and rate limited,
// with nothing in the app able to reach it: sendEmergencyAlert had a wrapper
// and its opposite did not, so somebody who pressed SOS by accident had no way
// to tell the people they had just frightened that they were fine. Same 30
// second leash as the alert, and for the same reason: this one fans out emails
// too, and giving up early leaves contacts holding an alert nobody withdrew.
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

// `clock` is optional { localHour, localDay } for scoring a moment that is
// not now, which is what a vote for Saturday 9 PM needs. Absent or malformed,
// the device clock rides along exactly as it always has.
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

// Venue Feedback
//
// The device clock rides along, the same way getCrowdBatch already sends it.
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

// The night-of "still in?" tap (POST /api/flocks/:id/reconfirm). Answers
// { reconfirmed, count, total, deadline }. A 409 carrying code NOT_OPEN means
// the window is not open, which a screen left open for hours can hit.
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

// Taking back "I paid". The route has always existed and nothing called it, so
// settling was a one-way door: a mis-tapped "Mark as Paid" left a debt recorded
// as cleared with no way back, and the only fix was asking whoever paid to
// remember it differently.
//
// It only ever touches the CALLER's own share (the UPDATE is keyed on
// user_id), so this cannot be used to mark somebody else unpaid. The server
// answers 409 with reason 'payer' when the caller is the person who paid the
// bill, which the caller should not be able to reach: there is nothing of
// theirs to unmark.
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

// Events (Ticketmaster)
//
// `location` here, `radius` below it and `location` in searchVenues were the
// three query VALUES in this file still built by raw interpolation. Every
// caller in App.js passes `${userLocation.lat},${userLocation.lng}` for the
// two location parameters, so the comma is the value's own punctuation and has
// to be percent-encoded to stay that way; a value carrying an `&` would
// otherwise end its parameter and start another one that the backend's
// validator never saw declared. Express decodes the query before any route
// reads it, so the wire format is the only thing that changes here.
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

// AI Assistant (Birdie). Model responses can honestly take 20s+; the default
// 15s abort would cut Birdie off mid-thought, so this one gets a longer leash.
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
  // 64 is the server's bound, as for push.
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
    // The generic POST line ("that may have gone through, so check before
    // trying it again") has nothing to check in a chat: the reply is gone.
    // Birdie's bubble says so in voice (chat audit, 2026-09-05).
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
//
// The grant says which question this build showed: the panel's and the
// Settings screen's, which name the time zone with the date and time there.
// The server records it (migration 122) and reads the zone sendAiChat sends
// only on a yes to a question that names it, so an account that said yes to
// the earlier question, which this build never asks again, is not read in its
// zone. 2 is the first question that names the zone.
export const BIRDIE_CONSENT_COPY = 2;
export async function grantBirdieConsent() {
  return request('/api/ai/consent', { method: 'POST', body: JSON.stringify({ copy: BIRDIE_CONSENT_COPY }) });
}

export async function withdrawBirdieConsent() {
  return request('/api/ai/consent', { method: 'DELETE' });
}

// Push Notifications
// timezone is the device's own IANA zone name, and it is what makes quiet
// hours possible at all: the backend has no other source for a recipient's
// local clock, and evaluating "do not ring at 3am" against the server's UTC
// would mute the entire night out for a US user. Optional, because a client
// whose runtime cannot answer must still be able to register for push;
// services/pushHelper.js treats an unknown zone as "deliver now".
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

// Table zones on the same sensor: every table's state and head count now, and
// tables in use by hour over the last 7 days. Both answer only the venue's
// verified owner (403 to anyone else, 401 once signed out), and App.js's
// dashboard read takes any failure as no tables.
export async function getSensorTables(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables`);
}

export async function getSensorTableHours(placeId) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/hours`);
}

// Table availability for the people choosing a venue, never a table's detail.
// Both answer any signed-in user with the same shape per place:
// { open, total, party, fits_now, wait_minutes, busy_hours: [{ dow, hour }],
// timeZone, updated_at, stale }, where `party` is the group size the fit was
// judged for (1 to 30); `fits_now` is true, false, or null when tables are
// open and no open table's fit for the party is known (`wait_minutes` is
// null then too); `timeZone` is the venue's IANA zone, or null when the
// server does not know it; `dow` is 0 to 6 with 0 Sunday and `hour` 0 to 23
// on that zone's clock (UTC when the zone is null); and `stale` is true once
// the sensor has stopped reporting. The GET answers 404 for a venue with no
// table data, or one that hid it; the POST simply leaves such venues out of
// `summaries`. lib/tableSummaries.js is the one caller of either, and it
// batches, caches and swallows the 404.
export async function getTableSummary(placeId, party) {
  return request(`/api/sensors/${encodeURIComponent(placeId)}/tables/summary?party=${encodeURIComponent(party)}`);
}

export async function getTableSummaries(placeIds, party) {
  return request('/api/sensors/tables/summaries', {
    method: 'POST',
    body: JSON.stringify({ place_ids: placeIds, party }),
  });
}

// The rest of the Tables tab, on the same sensor and under the same owner-only
// answers as the two above (401 signed out, 403 for anyone but the verified
// owner or for a plan below Roost, the plan check's own retryable 403), read
// by the same loops in App.js (lib/venueTablesReading.js):
//   /tables/stats     turn times over the last `days` (28 by default): the
//                     median, a day-by-hour grid of medians, how many
//                     seatings waited for a server, how long clearing takes
//                     and the hours the room is usually full; nulls when
//                     there are too few seatings to say.
//   /tables/waits     the walk-in wait for a party of 2, 4, 6 and 8 now.
//   /tables/incoming  flocks with a plan here, each with the table that could
//                     seat them; party sizes and times, never names.
//   /tables/settings  whether the tables show in the Flock app and whether
//                     the owner gets table alerts. The one route here with no
//                     plan gate, so a venue below Roost can still turn its
//                     tables off in the app. Both keys default to true.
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

// Writes only the keys it is given, as booleans: the Settings card has one
// switch per key, and a switch never writes the value of the switch beside
// it, which is the rule the venue profile's notificationPrefs PUT follows too.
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
  // The tag's HMAC rides along as ?sig — the backend records the tap as
  // presence-verified only when it matches (round 9).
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
  // The most-tapped control on the home screen was the one nothing measured.
  // The status is clamped to the three the UI offers, so a forged body
  // cannot invent product-data categories (the nfc_tap lesson).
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

/* ── THE NFC TAGS ───────────────────────────────────────────────────────────
   The only two capture calls in this file that belong to a page rather than to
   an API call, and they are here for the reason every capture is here: this
   module is the one place a PostHog capture call may appear, which
   __tests__/analyticsPrivacy.test.js enforces by scanning all of src/.

   src/website/TapPage.js is the caller. It reaches this module through a
   dynamic import so that the REST client is not in its chunk, so nothing below
   may assume it is being called from a signed-in session; it is usually a
   stranger who just tapped a card at a competition.

   `tag` is the ?s= value from the URL (the acrylic table stand sends s=stand,
   the handout cards send s=card). `choice` is one of a short fixed list of
   button names the page itself defines. Neither is, or can become, a person.

   THE TAG IS CLAMPED HERE, and the comment that used to sit in this spot said
   it already happened. It did not. TapPage lowercases the parameter and cuts
   it to 32 url-safe characters, which bounds the LENGTH of the string and
   nothing about its contents, so whatever anyone puts after ?s= became a value
   of the `source` property. Production has a source called 'standbad' to prove
   it, from one tap on 2026-08-21. That is the whole measurement the printed
   cards exist to produce, sitting behind a property that a stranger with the
   URL can add categories to. An allowlist is the only correct bound: the two
   things that are printed on physical objects, and 'unknown' for everything
   else, which is what the old comment promised. */
const NFC_SOURCES = ['stand', 'card'];
const NFC_UNKNOWN = 'unknown';

function nfcSource(tag) {
  return NFC_SOURCES.includes(tag) ? tag : NFC_UNKNOWN;
}

/* EVERY FUNNEL STEP MEASURED A COMPLETION AND NOTHING MEASURED AN ATTEMPT.
   flock_created counts flocks that got made. Nothing counted the people who
   opened the create screen and backed out, so there was no denominator for a
   single step in the product and no conversion rate could be computed from
   any of it. That is not a missing nice-to-have: a funnel is a pair of
   numbers, and this project had one of each pair.

   The app has no router (index.js reads the URL once and mounts one thing), so
   posthog's SPA pageview capture sees essentially one $pageview per session and
   nothing about which screen anyone reached. This is the replacement, and it is
   one effect on currentScreen rather than a call scattered through the twelve
   places that navigate.

   AN ALLOWLIST, NOT A PASS-THROUGH, and the reason is specific rather than
   theoretical. Two of the setCurrentScreen callers pass a variable, and one of
   them is `msg.navigate.screen` off a BIRDIE reply, which is model output.
   nfc_tap already learned this lesson the expensive way: its `source` was the
   ?s= parameter forwarded verbatim, and production holds a category called
   'standbad' from one tap to prove that a property a stranger can add values to
   is a property nobody can chart. Everything outside the list is 'unknown'. */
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

/* THE PAYWALL FUNNEL (2026-09-24). PAYWALL-DECISION.md turns the wall on only
   when enough weekly actives run into a free limit, and asks how many of them
   then buy, and nothing here could answer either question. Three events, each
   carrying one bucket from a fixed list:

     paywall_shown       { trigger }      the Pro sheet or /pro opened, and what opened it
     meter_capped        { meter }        a free limit refused something
     purchase_completed  { store, plan }  Pro was bought, in the App Store or on the web

   A cap is recorded once per meter per day on this device: a locked card
   refetches every few minutes, and the question is how many PEOPLE hit the
   wall, not how many requests did. No venue, no amount, no price. */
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

/* PUSH-NOTIFICATION OPENS. A tap on a notification is the only thing in the
   funnel that reaches a user who has closed the app, so whether taps happen at
   all, and what they open, is the difference between push being a working
   channel and a silent one. services/pushNavigation.js calls this from the
   three notification-tap sources (the service worker click, the FCM click
   relay, and the native notificationActionPerformed); a deep link, the OAuth
   redirect, the launch URL and the invite handoff are deliberately not opens
   and never call it.

   `destination` is the resolved screen bucket and nothing else. The tap carries
   a flock id or a user id, which is a person, so it stays out exactly as the
   venue stays out of a vote. An allowlist, not a pass-through: a notification
   payload is server-authored data reaching a clamp for the same reason
   nfc_tap's source is clamped. A tap that resolved to no screen is 'none'; a
   screen the allowlist does not know is 'unknown'. */
const PUSH_DESTINATIONS = ['flock', 'flockInvite', 'flocks', 'dm', 'friends', 'addFriends', 'home', 'admin', 'venueTables'];
function pushDestination(screen) {
  if (!screen) return 'none';
  return PUSH_DESTINATIONS.includes(screen) ? screen : 'unknown';
}

/* HOW FAST THE APP ACTUALLY IS, ON REAL DEVICES.
   Every performance figure this project has ever quoted came from a laptop
   with a throttle applied. That is a lab reading: it cannot show the spread,
   and it cannot show the mid-range Android phones where JavaScript parse costs
   four to six times what it does on a desktop. This is the only thing in the
   product that reports a real one.

   WHAT IT CARRIES, and nothing else: the metric's name, its value rounded to
   an integer (CLS is unitless and tiny, so it keeps three decimals or every
   reading would round to zero), and the route it was measured on. No id, no
   token, no URL, no user agent string. `route` is matched against a fixed list
   for the same reason nfc_tap's source is: a value read off the address bar
   and forwarded verbatim is a property anyone holding a link can invent, and
   /i/<token> would put an invite token in an analytics property.

   Bounded server-side too, in the sense that matters here: an unknown metric
   name is dropped rather than filed, so a future version of web-vitals adding
   a metric cannot silently widen what leaves the device. */
const WEB_VITALS = ['CLS', 'FID', 'FCP', 'LCP', 'TTFB', 'INP'];
// The real page ids from index.js's PAGES table, plus 'app' for the product
// itself. Written out rather than bucketed, because a route list that folds
// six real pages into 'other' answers fewer questions than it looks like it
// does - and the whole point of collecting this is to find the slow one.
const VITAL_ROUTES = ['app', 'landing', 'guest-invite', 'privacy', 'terms',
  'guidelines', 'support', 'about', 'delete-account', 'tap', 'moderation', 'other'];

/** The analytics run in progress on this page. Every stop (a sign-out, an
 *  account change, switching off) starts a new one, so a value read earlier
 *  that no longer matches belongs to a run that has ended. */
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

/* WHY A LOCATION REQUEST FAILED, and nothing about where the person is.
   Added 2026-09-10: a phone with the permission granted kept printing "Could
   not get your location just now" on Discover, and from here nothing could
   say whether the plugin had timed out, reported unavailable, or been
   refused. The service folds seven plugin outcomes into the three web codes
   and the screen prints the same sentence for two of those, so the only way
   to learn what the device did was to hold it. Four bounded values: the
   mapped code (1 denied, 2 unavailable, 3 timeout, 0 for anything else), the
   plugin's own identifier or the service's marker in `detail` (at most 24
   characters; the free-text message is never sent), whether the low-accuracy
   retry ran, and which screen asked, from a fixed list. A failure has no
   coordinate to leak and this event does not wait for one. */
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

/* THE TWO EVENTS THAT BELONG TO A ROUTE, NOT TO A REQUEST
   index.js is the caller, for the same reason TapPage is the caller above:
   this file is the only place a capture may appear. It reaches them through a
   dynamic import after the window has loaded, so the REST client stays out of
   the entry chunk and never competes with the chunk a visitor is waiting on.

   invite_link_opened is the hole in the middle of the funnel. An invite link
   is the one way Flock reaches somebody who has never heard of it, five have
   been created, and until now nothing recorded whether a single one was ever
   opened: created and joined were both instrumented, with the step between
   them dark. The token is not a property and never can be. `complete` is
   whether the path had anything after /i/ at all, which separates a link that
   got truncated in a group chat from a real invite that somebody opened.

   app_opened is how "did anyone come back" gets answered. $pageview cannot do
   it: it fires on the marketing site too, and it cannot say whether the person
   who opened the app was signed in. This one is capped at one per boot. */
/* THE GUEST PAGE WAS DARK AFTER THE FIRST EVENT.
   /i/<token> is how this product spreads: a link pasted into a group chat,
   opened by somebody with no account. trackInviteLinkOpened below fired on
   the page load and then nothing else did, so the two questions that decide
   whether invites work at all had no answer anywhere. Does a stranger who
   opens the link answer it, and does answering it turn into an account.

   website/GuestInvite.js imports none of this module at page load on purpose
   (it is the most expensive blank screen in the product and api.js must not
   be in the queue ahead of it), so it reaches these through a dynamic import
   at the moment of the tap, which is long after first paint.

   Nothing here may touch the token, the guest's typed name, or the venue.
   The token is a bearer credential, the name is a real person's name, and the
   venue is where a specific teenager is going tonight. */
export function trackGuestRsvp(status) {
  track('flock_rsvp', { response: status === 'in' ? 'yes' : 'no', surface: 'guest' });
}

export function trackGuestVenueVote() {
  track('venue_vote_cast', { surface: 'guest' });
}

// The handoff out of the guest page and into an account, which is the step
// services/inviteHandoff.js finishes. Pairs with invite_link_joined: this is
// the tap, that is the redemption, and the gap between them is where a person
// who wanted in gave up on making an account.
export function trackInviteHandoffStarted(destination) {
  track('invite_handoff_started', { destination: destination === '/signup' ? 'signup' : 'app' });
}

export function trackInviteLinkOpened(complete) {
  track('invite_link_opened', { complete: !!complete });
}

export function trackAppOpened(shell) {
  track('app_opened', { shell: shell === 'native' ? 'native' : 'web', signed_in: isLoggedIn() });
}

/* THE EMAIL-VERIFICATION OUTCOME. A password signup lands email_verified false,
   and joining a flock is refused until it is true, so this step is a wall, not
   a formality. The confirmation page (components/auth/VerifyEmailPage.js)
   goes to /?email_verified=<outcome> once its button has been pressed, App.js
   reads and strips it (readEmailVerifiedOutcome) and calls this. '1' is the
   wall coming down; 'expired', 'invalid' and 'error' are the confirmation link
   failing, which is the drop most likely to be silently killing activation, so
   this event is a success and a failure event at once for the step no other
   event could see. An allowlist, not a pass-through: an outcome the build does
   not know is still a failed confirmation, so it clamps to 'error'. No token,
   no email, no id rides. */
const EMAIL_VERIFIED_OUTCOMES = ['1', 'expired', 'invalid', 'error'];
export function trackEmailVerified(outcome) {
  track('email_verified', { outcome: EMAIL_VERIFIED_OUTCOMES.includes(outcome) ? outcome : 'error' });
}

/* ARRIVAL AT THE SIGN-IN AND SIGN-UP FORMS. screen_viewed is the in-app
   denominator, but it fires from an App.js effect that only mounts inside the
   authed shell, so the two screens a logged-out person sees first, the ones the
   product's biggest drop sits between, had no arrival event and rode on
   $pageview alone. This is that arrival, fired from each screen's own mount so
   it counts a form that was shown and not a returning person who was signed in
   before either rendered. 'signup' or 'login', clamped; nothing about the
   person rides. */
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
