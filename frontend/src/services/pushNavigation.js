// ---------------------------------------------------------------------------
// Push / deep-link navigation bus
//
// A notification tap used to focus the app and stop there. Every source of
// "open this specific thing" now funnels into one intent stream:
//
//   - service worker NOTIFICATION_CLICK  (web, app already open or reopened)
//   - Capacitor notificationActionPerformed  (iOS/Android tap, warm or cold)
//   - Capacitor appUrlOpen  (universal link / custom scheme)
//   - the URL the app was opened with  (?flock=, ?dm=, /f/123, /dm/45)
//
// Intents that arrive before the UI has subscribed are queued, because a cold
// start from a notification tap always arrives first.
//
// WHAT IS ACTUALLY DELIVERED TODAY (re-checked 2026-08-26, and both halves of
// the previous answer had gone stale). The service worker and
// notificationActionPerformed paths are live.
//
// appUrlOpen is live too, and it used to say here that it was not. Info.plist
// declares CFBundleURLTypes now: Google's reversed iOS client id, which the
// GoogleSignIn SDK redirects to at the end of every native sign-in. iOS hands
// that URL to the app, Capacitor fires appUrlOpen, and the listener below runs
// on it. `intentFromUrl` answers null for it, correctly, because it carries no
// invite/flock/dm/admin/tab parameter and its pathname is /oauth2redirect. So
// this function is now reached by a real URL on every native login. Do not
// narrow it on the assumption that nothing calls it.
//
// UNIVERSAL LINKS ARE DELIVERED NOW, and this block used to say the opposite
// for long enough to be worth correcting rather than deleting. App.entitlements
// declares associated domains for flockcorp.com and www.flockcorp.com, and as
// of 2026-09-04 the association file CLAIMS two paths rather than excluding
// every one: the venue check-in tag and the invite link. Both are parsed here
// (see the checkin and invite branches below) and both have a handler in
// App.js, which is the condition the exclusions were waiting on.
//
// The remaining PATH forms below (/f/12, /dm/45) are still not claimed, so on
// device they arrive only through the query form the backend emits
// (/?flock=12). That is what exercises this function everywhere else.
// ---------------------------------------------------------------------------

// api.js is the ONLY module that may capture (the analytics sweep enforces it),
// so a notification tap reports through this tracker rather than reaching
// posthog here. It is a static import because api.js is already in this chunk
// (firebase.js, which loads this module, imports it too), and api.js pulls in
// nothing at module scope, so there is no cycle and no new weight.
import { trackPushOpened } from './api';
// The one reader for a friend's code, shared with the scanner, the code field
// and the website page (lib/friendCode.js). A dependency-free module, so it
// adds nothing to what this chunk already loads.
import { normalizeFriendCode } from '../lib/friendCode';

const FLOCK_TYPES = new Set([
  'flock_invite', 'flock_message', 'flock_rsvp', 'flock_confirmed', 'flock_updated',
  'flock_cancelled',
  'flock_reconfirm',
  'budget_reminder', 'budget_ready', 'bill_created', 'bill_settled',
  'crowd_alert', 'guest_rsvp', 'attendance_marked',
  'flock_votes_in', 'bill_reminder',
]);

// Which surface inside the flock the notification is about. Kept in step with
// FLOCK_VIEW in backend/services/firebaseService.js, which puts the same word
// in the link's `view` parameter. The data payload is the authoritative path
// (it is what a native tap carries), so the map has to exist on both sides
// rather than the client trusting a query string it may never see.
//
// 'votes' is the chat with its vote panel open, for the host's "The votes are
// in": the panel carries a Confirm on every venue, where the plan screen's Lock
// it in needs a venue already set.
const FLOCK_VIEWS = new Set(['bill', 'budget', 'plan', 'votes']);
const VIEW_FOR_TYPE = {
  bill_created: 'bill',
  bill_settled: 'bill',
  bill_reminder: 'bill',
  budget_ready: 'budget',
  budget_reminder: 'budget',
  flock_updated: 'plan',
  flock_cancelled: 'plan',
  crowd_alert: 'plan',
  flock_votes_in: 'votes',
};

const listeners = new Set();
const queue = [];
// Watchers see what is waiting in the queue without taking it
// (watchPendingNavigation below). Kept apart from `listeners` on purpose: a
// listener consumes, and the signed-out screen that watches must not.
const pendingWatchers = new Set();
let started = false;

function asId(value) {
  if (value === undefined || value === null) return null;
  const n = Number(String(value).trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

// A notification data payload -> what the app should open.
export function intentFromData(data) {
  if (!data || typeof data !== 'object') return null;
  const type = data.type ? String(data.type) : '';

  if (type === 'dm_message') {
    const userId = asId(data.senderId);
    return userId ? { screen: 'dm', userId, type } : null;
  }
  if (type === 'friend_request') {
    // "X wants to be friends" is answered on Add Friends' Requests tab, which
    // is where the tap lands. It used to stop at the You page, two taps short
    // of the request, behind an Add friends row that opened whichever tab was
    // used last.
    return { screen: 'addFriends', tab: 'requests', type };
  }
  if (type === 'friend_accepted') {
    // The chat with the new friend, which is what the yes was for, and where a
    // message that went with the request is waiting. App.js opens it once the
    // friends list names them, and stays on You ('profile' is that tab's id)
    // when it does not. A payload with no usable id is a tap on You alone.
    const friendId = asId(data.fromUserId);
    return { screen: 'friends', tab: 'profile', ...(friendId ? { friendId } : {}), type };
  }
  if (type === 'attendance_marked') {
    // "Your reliability score updated" is about the recipient, not about the
    // conversation. The number is printed on the profile.
    return { screen: 'friends', tab: 'profile', type };
  }
  if (type === 'availability_pulse') {
    // A friend is free tonight. The Nest is where the answer is: the Tonight
    // control and the button that starts a plan.
    return { screen: 'home', type };
  }
  if (type === 'moderation_report') {
    // Admin only, and previously the one type that resolved to nothing at all.
    // App.js refuses this for any account without the role.
    return { screen: 'admin', type };
  }
  if (type === 'table_alert') {
    // The owner's push that a table has waited for a server or needs clearing
    // (backend services/sensorTables.js). It names no plan and no person, so
    // it fell through to null and the tap opened whatever screen the app was
    // last on. The thing it is about is the venue dashboard's Tables tab,
    // which App.js opens once the dashboard is up and the tab is in its bar.
    return { screen: 'venueTables', type };
  }

  if (type === 'safety_alert_cancelled') {
    // The stand-down. Until now the one push with no branch at all: the tap
    // resolved to null, landed on home, and the full-screen alarm the earlier
    // push had opened stayed on screen with nothing to say it was over. Same
    // shape the live event carries, so App.js clears the same modal by the
    // same user id.
    const userId = asId(data.fromUserId);
    if (!userId) return null;
    const toUserId = asId(data.toUserId);
    return {
      screen: 'safety',
      cancelled: true,
      userId,
      name: data.fromUserName ? String(data.fromUserName) : '',
      // When it was called off, so an older alarm tapped later can be told
      // apart from a new one. See noteSafetyStandDown below.
      ...(data.at ? { at: String(data.at) } : {}),
      // Who this copy was sent to. See safetyIntentIsFor below.
      ...(toUserId ? { toUserId } : {}),
      type,
    };
  }
  if (type === 'safety_alert') {
    // The highest-stakes tap in the app, and until now the one that landed on
    // the home screen showing nothing. The alert modal is a top-level overlay
    // that needs no loaded list, and the payload already carries who and where,
    // so the tap opens it directly. There is no server round trip: the socket
    // emit that drives this modal for an online member is never replayed to the
    // member who was offline when it fired, which is exactly the person a push
    // exists to reach. Coordinates arrive as strings here (FCM data values are
    // strings, and the service worker's cleanData stringifies), so they are
    // coerced and dropped to null unless finite, the same rule the socket
    // handler applies, so a missing location never renders as a pin at 0,0.
    const userId = asId(data.fromUserId);
    if (!userId) return null;
    const lat = Number(data.latitude);
    const lng = Number(data.longitude);
    // FCM data values arrive as strings; the count is coerced like the
    // coordinates and dropped unless finite, so the alarm screen's
    // "contacts have been emailed" sentence rests on a number it was sent.
    const contactsAlerted = data.contactsAlerted != null ? Number(data.contactsAlerted) : NaN;
    // The phone's radius for the fix, in metres, so the alarm can call a
    // coarse one an area the way the email does. Same coercion, and only
    // alongside a position it describes.
    const accuracy = data.accuracy != null ? Number(data.accuracy) : NaN;
    const hasRadius = Number.isFinite(accuracy) && accuracy > 0;
    const toUserId = asId(data.toUserId);
    return {
      screen: 'safety',
      userId,
      name: data.fromUserName ? String(data.fromUserName) : '',
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      ...(Number.isFinite(lat) && hasRadius ? { accuracy } : {}),
      // A position the server sent again without the radius it no longer has
      // (an alarm rebuilt from the database): an area, not a spot.
      ...(Number.isFinite(lat) && !hasRadius && String(data.approximate) === 'true' ? { approximate: true } : {}),
      ...(Number.isFinite(contactsAlerted) ? { contactsAlerted } : {}),
      at: data.at ? String(data.at) : null,
      // Who this copy was sent to. See safetyIntentIsFor below.
      ...(toUserId ? { toUserId } : {}),
      type,
    };
  }
  if (type === 'flock_invite') {
    // NOT { screen: 'flock' }. An invited flock is not in the accepted list the
    // chat screen resolves against, so a chat intent for one either opened an
    // unrelated plan or reported this live invite as deleted. The invite lives
    // on the plans list, next to the two buttons that answer it.
    const flockId = asId(data.flockId);
    return flockId ? { screen: 'flockInvite', flockId, type } : null;
  }
  if (FLOCK_TYPES.has(type)) {
    const flockId = asId(data.flockId);
    if (flockId) {
      const view = VIEW_FOR_TYPE[type];
      return view ? { screen: 'flock', flockId, view, type } : { screen: 'flock', flockId, type };
    }
    // A cancelled plan that has already been deleted carries no id on purpose:
    // there is nothing left to open. The plans list is where it belongs.
    if (type === 'flock_cancelled') return { screen: 'flocks', type };
    return null;
  }

  // Unknown type but a usable id: still better than dropping the tap.
  const flockId = asId(data.flockId);
  if (flockId) return { screen: 'flock', flockId, type };
  return null;
}

// WHETHER A SAFETY TAP BELONGS TO THE ACCOUNT THAT IS SIGNED IN NOW.
//
// A delivered notification outlives the session that received it. It stays in
// the tray after a sign-out, and a tap on it while nobody is signed in waits in
// the queue below for whoever signs in next. Every other destination is only
// an id the server then checks against the account asking, but the SOS modal
// is drawn straight from the payload, name and map pin included, with no server
// read at all. So an alarm sent to one account, tapped after another had signed
// in on the same phone, used to open in that second account's session.
//
// The server now names the account each copy was sent to (toUserId, set per
// recipient in backend/routes/safety.js), and App.js opens a safety intent only
// when this answers true. A copy for another account is refused, and so is one
// that does not say who it was for: an alarm nobody can place is one this
// device cannot show safely.
export function safetyIntentIsFor(intent, userId) {
  if (!intent || intent.screen !== 'safety') return false;
  const to = asId(intent.toUserId);
  const me = asId(userId);
  return to !== null && me !== null && to === me;
}

// ---------------------------------------------------------------------------
// AN ALARM THAT WAS ALREADY CALLED OFF DOES NOT OPEN AGAIN.
//
// The alarm and its stand-down now share one notification slot per sender
// (backend services/firebaseService.js), so an all-clear that reaches the
// device replaces the "needs help" notification in the tray. That cannot
// cover an all-clear that reached this app another way, the live socket
// event or a tap on the all-clear, while the alarm's own notification was
// still in the tray: tapping it drew the full-screen alarm and the map again
// for somebody who had already said they were OK.
//
// So every stand-down this device sees is remembered by sender, with the time
// the server stamped on it, and an alarm tap stamped no later than the newest
// one for that sender opens nothing. A NEW alarm from the same person is
// stamped after the stand-down and opens as it always did. Kept in
// localStorage so a tap that cold-starts the app is judged the same way,
// under a flock* key so a sign-out sweeps it with the rest of the account,
// and each entry lapses after a day.
//
// NOTHING NEWER THAN A STAND-DOWN IS EVER TAKEN FOR ONE IT CALLED OFF. Only
// the server's two stamps are compared (backend routes/safety.js, WHICH ALARM
// A STAND-DOWN CALLS OFF, puts every alarm on the right side of every
// stand-down), never one of them against this device's clock, which only ages
// an entry out: a stand-down whose time cannot be read is not remembered at
// all, and an alarm whose time cannot be read is not refused. The stand-down
// used to be stamped after a read that could stall, and a device that heard
// it then closed a newer alarm and refused every tap on it for a day.
// ---------------------------------------------------------------------------
const STAND_DOWNS_KEY = 'flock_sos_stand_downs';
const STAND_DOWN_TTL_MS = 24 * 60 * 60 * 1000;

function readStandDowns() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STAND_DOWNS_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    return {};
  }
}

// True when a stand-down stamped `standDownAt` calls off an alarm stamped
// `alarmAt`: both are readable and the alarm is no later. The one comparison
// for a tap from the tray, the alarm on screen, and a live all-clear.
export function standDownCovers(alarmAt, standDownAt) {
  const raised = Date.parse(alarmAt);
  const stoodDown = Date.parse(standDownAt);
  return Number.isFinite(raised) && Number.isFinite(stoodDown) && raised <= stoodDown;
}

export function noteSafetyStandDown(fromUserId, at) {
  const id = asId(fromUserId);
  if (!id) return;
  const when = Date.parse(at);
  if (!Number.isFinite(when)) return;
  const now = Date.now();
  const seen = readStandDowns();
  for (const key of Object.keys(seen)) {
    if (!(Number.isFinite(seen[key]) && now - seen[key] < STAND_DOWN_TTL_MS)) delete seen[key];
  }
  if (!(Number.isFinite(seen[id]) && seen[id] >= when)) seen[id] = when;
  try { localStorage.setItem(STAND_DOWNS_KEY, JSON.stringify(seen)); } catch (err) { /* private mode */ }
}

// True for an alarm tap (never a stand-down) that a stand-down already seen
// for the same sender has overtaken.
export function safetyAlarmWasStoodDown(intent) {
  if (!intent || intent.screen !== 'safety' || intent.cancelled) return false;
  const id = asId(intent.userId);
  if (!id) return false;
  const stoodDown = readStandDowns()[id];
  if (!Number.isFinite(stoodDown) || Date.now() - stoodDown >= STAND_DOWN_TTL_MS) return false;
  return standDownCovers(intent.at, new Date(stoodDown).toISOString());
}

// A URL -> what the app should open. Handles both the query form the backend
// emits and the path form a universal link would use.
export function intentFromUrl(rawUrl) {
  if (!rawUrl) return null;
  let url;
  try {
    url = new URL(String(rawUrl), typeof window !== 'undefined' ? window.location.origin : 'https://flockcorp.com');
  } catch (err) {
    return null;
  }

  // A custom scheme (flock://flock/123) parses with the first segment as the
  // host, so fold it back into the path before matching.
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.host) {
    try {
      url = new URL(`/${url.host}${url.pathname}${url.search}`, typeof window !== 'undefined' ? window.location.origin : 'https://flockcorp.com');
    } catch (err) { /* keep the original parse */ }
  }

  const q = url.searchParams;
  // A tag tap: /checkin/<placeId>?sig=<hmac>. Claimed in the association
  // file, so a phone with Flock installed opens the app on it instead of a
  // Safari tab with no session (2026-09-04).
  // /i/<token>, the invite link that is the growth path. Remembered and
  // redeemed by the app's existing handoff (App.js on the intent).
  const inviteMatch = url.pathname.match(/^\/i\/([^/?#]+)/);
  if (inviteMatch) return { screen: 'invite', token: inviteMatch[1], type: 'link' };
  // /add/<code>, the link a friend's share sheet carries (and their QR, once
  // the server switches it from the JSON older builds read). App.js keeps
  // the code and shows who it belongs to with a button; nothing is sent until
  // that button is pressed. A link whose code cannot be read opens nothing.
  //
  // CLAIMED in the association file (frontend/api/apple-app-site-association.js)
  // since 1.0.4, the first build that routes it, went on sale. A phone without
  // Flock still opens the website's page (website/FriendLink.js).
  const addMatch = url.pathname.match(/^\/add\/([^/?#]+)\/?$/i);
  if (addMatch) {
    let raw = addMatch[1];
    try { raw = decodeURIComponent(raw); } catch (err) { /* keep raw */ }
    const code = normalizeFriendCode(raw);
    return code ? { screen: 'addFriend', code, type: 'link' } : null;
  }
  const checkinMatch = url.pathname.match(/^\/checkin\/([^/?#]+)/);
  if (checkinMatch) {
    let placeId = checkinMatch[1];
    try { placeId = decodeURIComponent(placeId); } catch (err) { /* keep raw */ }
    return { screen: 'checkin', placeId, sig: q.get('sig') || null, type: 'link' };
  }
  const inviteQ = asId(q.get('invite'));
  if (inviteQ) return { screen: 'flockInvite', flockId: inviteQ, type: 'link' };
  const flockQ = asId(q.get('flock'));
  if (flockQ) {
    // `view` is only attached when the link actually carries one, so the plain
    // /?flock=12 form keeps the exact shape it has always had.
    const view = q.get('view');
    return FLOCK_VIEWS.has(view)
      ? { screen: 'flock', flockId: flockQ, view, type: 'link' }
      : { screen: 'flock', flockId: flockQ, type: 'link' };
  }
  const dmQ = asId(q.get('dm'));
  if (dmQ) return { screen: 'dm', userId: dmQ, type: 'link' };
  // `?admin=true` is NOT a moderation link. It once was the URL a moderation
  // alert carried, and mapping it here made every boot with it in the
  // address bar a moderation tap: App.js redirects an admin intent to
  // /admin/moderation with a full navigation, so it beat the effect that
  // opens the money hub for the same URL, and the admin console's own link
  // landed on the reports queue. Alerts now link to /admin/moderation itself
  // (firebaseService) and a tap resolves from its data type
  // (moderation_report), so the URL form belongs to the console again.
  const tab = q.get('tab');
  if (tab === 'you' || tab === 'profile') {
    // `friend` is the link form of an accepted request's push.
    const friendId = asId(q.get('friend'));
    return { screen: 'friends', tab: 'profile', ...(friendId ? { friendId } : {}), type: 'link' };
  }
  // The link form of a friend request's push, for a web tap with no Flock tab
  // open (deepLinkPath in backend/services/firebaseService.js and the service
  // worker's type map both send it here).
  if (tab === 'requests') return { screen: 'addFriends', tab: 'requests', type: 'link' };
  if (tab === 'home') return { screen: 'home', type: 'link' };
  if (tab === 'chat') return { screen: 'flocks', type: 'link' };
  // The link form of a table alert, for a web tap with no Flock tab open
  // (index.js counts `venue` among the parameters that boot the app rather
  // than the marketing page). `?venue=true` is the venue sign-in arrival and
  // is read by App.js directly, not an intent, so only the Tables form is one.
  if (q.get('venue') === 'tables') return { screen: 'venueTables', type: 'link' };

  // asId, not Number(), for the same reason the query forms above use it: \d+
  // matches "0", and Number('0') is a perfectly well formed id that no row can
  // ever have. That produced { screen: 'dm', userId: 0 }, which App.js then
  // dropped on a falsy check while the query form of the same link answered
  // null. One of those two is a bug whichever way you read it, and an intent
  // that names a row that cannot exist is the one to stop making.
  const flockPath = url.pathname.match(/^\/(?:f|flock)\/(\d+)\/?$/);
  if (flockPath) {
    const flockId = asId(flockPath[1]);
    if (flockId) return { screen: 'flock', flockId, type: 'link' };
  }
  const dmPath = url.pathname.match(/^\/dm\/(\d+)\/?$/);
  if (dmPath) {
    const userId = asId(dmPath[1]);
    if (userId) return { screen: 'dm', userId, type: 'link' };
  }

  return null;
}

// Tell every watcher what is waiting now: the intent a subscriber would be
// handed, or null once there is nothing.
function notifyPending() {
  const waiting = queue.length ? queue[queue.length - 1] : null;
  pendingWatchers.forEach((fn) => {
    try { fn(waiting); } catch (err) { /* a bad watcher must not break the queue */ }
  });
}

function emit(intent) {
  if (!intent) return;
  if (listeners.size === 0) {
    // Only the most recent one matters — a queue of five taps would replay as
    // four flashes of the wrong screen.
    queue.length = 0;
    queue.push(intent);
    notifyPending();
    return;
  }
  listeners.forEach((fn) => {
    try { fn(intent); } catch (err) { /* a bad subscriber must not break the others */ }
  });
}

export function emitPushNavigation(intent) {
  emit(intent);
}

// A notification the user TAPPED, which is the push-notification "open". Report
// it, then route it. Kept distinct from a deep link, the OAuth redirect, the
// launch URL and the invite handoff, none of which is a notification tap: only
// the three notification-click sources below call this. `intent.screen` is the
// resolved destination bucket and never the id the tap carried, and a tap that
// resolved to no intent is still an open, reported as destination 'none'.
function openFromNotification(intent) {
  trackPushOpened(intent && intent.screen);
  emit(intent);
}

export function handleNotificationData(data) {
  emit(intentFromData(data));
}

export function handleDeepLinkUrl(url) {
  emit(intentFromUrl(url));
}

/* THE TWO EMAIL LINKS THAT ARE PAGES, NOT SCREENS: /verify-email and
   /reset-password, each with its one-time token in the fragment.

   Somebody who signs up in the app and taps Confirm in Mail was sent to the
   website, which holds no session: it asked them to sign in, then for a date
   of birth, while the app they had just joined sat behind it. These links can
   open the app instead, and index.js already draws both pages inside the shell.

   Not an intent. An intent waits for somebody to sign in, and a person
   resetting a forgotten password cannot. The page is loaded at once, and each
   page keeps its own rule that nothing is spent until a button is pressed.

   NOT CLAIMED YET in api/apple-app-site-association.js. A build without this
   function would open to nothing on the link, and the person would have no way
   to confirm at all. Claim both paths the day the first build that carries it
   is on sale, the way /add/* was done. */
const EMAIL_LINK_PATHS = new Set(['/verify-email', '/reset-password']);
const EMAIL_LINK_HOSTS = new Set(['flockcorp.com', 'www.flockcorp.com']);
// The shape the server mints: a 32-hex selector, a dot, the verifier.
const EMAIL_LINK_TOKEN = /^([0-9a-f]{32})\.[A-Za-z0-9_-]{20,128}$/;
const EMAIL_LINK_OPENED_KEY = 'flockEmailLinkOpened';

/** The in-app address for an email link, or null for any other URL. */
export function emailLinkFromUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '')); } catch (err) { return null; }
  if (url.protocol !== 'https:' || !EMAIL_LINK_HOSTS.has(url.hostname)) return null;
  const path = url.pathname.replace(/\/$/, '');
  if (!EMAIL_LINK_PATHS.has(path)) return null;
  const token = new URLSearchParams(url.hash.replace(/^#/, '')).get('token') || url.searchParams.get('token') || '';
  const match = EMAIL_LINK_TOKEN.exec(token);
  return match ? { href: `${path}#token=${encodeURIComponent(token)}`, selector: match[1] } : null;
}

/* Open an email link inside the app. True when the URL was one, so the caller
   stops there. `launch` is the URL the app was started with, which iOS goes on
   answering after the page has finished and the app has loaded again: the
   selector (the half that is not secret) is remembered so it opens once. */
export function openEmailLink(rawUrl, { launch = false, go = (href) => window.location.assign(href) } = {}) {
  const link = emailLinkFromUrl(rawUrl);
  if (!link) return false;
  let opened = null;
  try { opened = sessionStorage.getItem(EMAIL_LINK_OPENED_KEY); } catch (err) { /* storage refused */ }
  if (launch && opened === link.selector) return true;
  try { sessionStorage.setItem(EMAIL_LINK_OPENED_KEY, link.selector); } catch (err) {
    // With nowhere to remember it, a launch link would open again on every
    // load and never let the app through.
    if (launch) return true;
  }
  go(link.href);
  return true;
}

/**
 * Subscribe to "open this thing" intents. Returns an unsubscribe function.
 * Any intent that arrived before the first subscriber is delivered immediately.
 */
export function onPushNavigate(handler) {
  if (typeof handler !== 'function') return () => {};
  listeners.add(handler);

  if (queue.length) {
    const pending = queue.splice(0, queue.length);
    notifyPending();
    // Deliver after the current render pass so the subscriber's own state is
    // mounted before it is asked to navigate.
    Promise.resolve().then(() => pending.forEach((intent) => {
      try { handler(intent); } catch (err) { /* noop */ }
    }));
  }

  return () => listeners.delete(handler);
}

/** The intent the app was opened with, if any, without subscribing. */
export function peekPendingNavigation() {
  return queue.length ? queue[queue.length - 1] : null;
}

/**
 * Watch what is waiting without taking it. The handler is called at once with
 * the intent a subscriber would be handed (or null), and again every time that
 * changes: something queued, the queue handed to a subscriber, or cleared.
 * Returns an unwatch function.
 *
 * For the signed-out screen. In the iOS shell a universal link never reaches
 * window.location (the WebView stays on capacitor://localhost/); it arrives
 * through appUrlOpen or the launch URL and waits here until somebody signs in.
 * The sign-in screen reads it from here to say why the app opened, and leaves
 * it where it is, because the signed-in app is what acts on it.
 */
export function watchPendingNavigation(handler) {
  if (typeof handler !== 'function') return () => {};
  pendingWatchers.add(handler);
  try { handler(peekPendingNavigation()); } catch (err) { /* noop */ }
  return () => pendingWatchers.delete(handler);
}

/**
 * Drop whatever is waiting. For a sign-out: a tap that arrived for the account
 * that just ended must not be handed to the next one.
 */
export function clearPendingNavigation() {
  if (!queue.length) return;
  queue.length = 0;
  notifyPending();
}

const isNativeApp = () =>
  typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;

/**
 * Wire up every source. Safe to call more than once.
 */
export function startPushNavigation() {
  if (started || typeof window === 'undefined') return;
  started = true;

  // 1. The URL the app was opened with. A tap that had to open a new window
  //    lands here, not on the service worker message.
  handleDeepLinkUrl(window.location.href);

  // 2. Service worker click messages (app already open, or reopened by the SW).
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const msg = event?.data;
      if (!msg) return;
      if (msg.type === 'NOTIFICATION_CLICK') {
        // One intent per tap: the payload is authoritative, the URL is the
        // fallback for a notification sent before deep links existed.
        openFromNotification(intentFromData(msg.data) || intentFromUrl(msg.url));
        return;
      }
      // The FCM SDK's own click relay, in case a notification shown by an
      // older worker version is tapped.
      if (msg.isFirebaseMessaging && msg.messageType === 'notification-clicked') {
        openFromNotification(intentFromData(msg.data));
      }
    });
  }

  // 3. Native taps and universal links.
  if (isNativeApp()) {
    import('@capacitor-firebase/messaging')
      .then(({ FirebaseMessaging }) => {
        // addListener answers a promise. Left unhandled, a plugin that is not
        // registered rejects into an unhandled rejection instead of the quiet
        // no-op every other branch here degrades to.
        const p = FirebaseMessaging.addListener('notificationActionPerformed', (event) => {
          const data = event?.notification?.data || {};
          openFromNotification(intentFromData(data) || intentFromUrl(data.link));
        });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      })
      .catch(() => {});

    import('@capacitor/app')
      .then(({ App }) => {
        // Two halves, and only one of them used to be here.
        //
        // WARM: the app is already running, iOS hands the URL to
        // application(_:open:options:), the plugin fires appUrlOpen, this
        // listener has been attached for a long time. That is the easy case.
        //
        // COLD: the tap LAUNCHES the app. iOS delivers the URL before the web
        // view has loaded a single byte, so by the time this dynamic import
        // resolves and the listener attaches, the event is long gone and the
        // tap opens the app on whatever screen it last had. getLaunchUrl is the
        // plugin's answer for exactly that window, and nothing was asking it.
        //
        // Both orders are possible for the two calls below (the listener can
        // fire before the getLaunchUrl round trip returns, or after), so the
        // de-duplication has to work in both directions: the launch URL is
        // consumed at most once, and an appUrlOpen carrying that same URL
        // straight afterwards is the same tap, not a second one. Routing it
        // twice is a flash of the right screen mounting twice, not a
        // navigation, but it is still wrong.
        let sawUrlEvent = false;
        let launchUrlConsumed = null;

        const p = App.addListener('appUrlOpen', (event) => {
          const url = event?.url;
          if (!url) return;
          sawUrlEvent = true;
          if (url === launchUrlConsumed) { launchUrlConsumed = null; return; }
          if (openEmailLink(url)) return;
          handleDeepLinkUrl(url);
        });
        if (p && typeof p.catch === 'function') p.catch(() => {});

        if (typeof App.getLaunchUrl === 'function') {
          Promise.resolve(App.getLaunchUrl())
            .then((result) => {
              const url = result?.url;
              // A launch from the icon has no URL, and a warm tap that already
              // arrived means the live path is working.
              if (!url || sawUrlEvent) return;
              launchUrlConsumed = url;
              if (openEmailLink(url, { launch: true })) return;
              handleDeepLinkUrl(url);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }
}

const pushNavigation = { onPushNavigate, startPushNavigation, peekPendingNavigation };
export default pushNavigation;
