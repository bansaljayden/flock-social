// api.js is the ONLY module that may capture (the analytics sweep enforces it), so a
// notification tap reports through this tracker rather than reaching posthog here.
import { trackPushOpened } from './api';
// The one reader for a friend's code, shared with the scanner, the code field and the
// website page (lib/friendCode.js).
import { normalizeFriendCode } from '../lib/friendCode';
import { planFromPath, keptPlanEntry } from '../lib/planLink';

const FLOCK_TYPES = new Set([
  'flock_invite', 'flock_message', 'flock_rsvp', 'flock_confirmed', 'flock_updated',
  'flock_cancelled',
  'flock_reconfirm',
  'budget_reminder', 'budget_ready', 'bill_created', 'bill_settled',
  'crowd_alert', 'guest_rsvp', 'attendance_marked',
  'flock_votes_in', 'bill_reminder',
]);

// Which surface inside the flock the notification is about.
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
// Watchers see what is waiting in the queue without taking it (watchPendingNavigation
// below).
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
    // "X wants to be friends" is answered on Add Friends' Requests tab, which is where
    // the tap lands.
    return { screen: 'addFriends', tab: 'requests', type };
  }
  if (type === 'friend_accepted') {
    // App.js opens it once the friends list names them, and stays on You ('profile' is
    // that tab's id) when it does not.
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
    // Admin only. App.js refuses this for any account without the role.
    return { screen: 'admin', type };
  }
  if (type === 'table_alert') {
    // The owner's push that a table has waited for a server or needs clearing (backend
    // services/sensorTables.js).
    return { screen: 'venueTables', type };
  }

  if (type === 'safety_alert_cancelled') {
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
    // The alert modal is a top-level overlay that needs no loaded list, and the payload
    // already carries who and where, so the tap opens it directly.
    const userId = asId(data.fromUserId);
    if (!userId) return null;
    const lat = Number(data.latitude);
    const lng = Number(data.longitude);
    const contactsAlerted = data.contactsAlerted != null ? Number(data.contactsAlerted) : NaN;
    // The phone's radius for the fix, in metres, so the alarm can call a coarse one an
    // area the way the email does.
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
    // The invite lives on the plans list, next to the two buttons that answer it.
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

// A delivered notification outlives the session that received it.
export function safetyIntentIsFor(intent, userId) {
  if (!intent || intent.screen !== 'safety') return false;
  const to = asId(intent.toUserId);
  const me = asId(userId);
  return to !== null && me !== null && to === me;
}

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

// True when a stand-down stamped `standDownAt` calls off an alarm stamped `alarmAt`: both
// are readable and the alarm is no later.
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

// The venue in a /checkin/<place> link, or null. A broken escape is kept as it came.
export function checkinPlaceFrom(pathname) {
  const m = String(pathname || '').match(/^\/checkin\/([^/?#]+)/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch (err) { return m[1]; }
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
  // /i/<token>, the invite link that is the growth path.
  const inviteMatch = url.pathname.match(/^\/i\/([^/?#]+)/);
  if (inviteMatch) return { screen: 'invite', token: inviteMatch[1], type: 'link' };
  // /add/<code>, the link a friend's share sheet carries (and their QR, once the server
  // switches it from the JSON older builds read).
  const addMatch = url.pathname.match(/^\/add\/([^/?#]+)\/?$/i);
  if (addMatch) {
    let raw = addMatch[1];
    try { raw = decodeURIComponent(raw); } catch (err) { /* keep raw */ }
    const code = normalizeFriendCode(raw);
    return code ? { screen: 'addFriend', code, type: 'link' } : null;
  }
  const checkinPlace = checkinPlaceFrom(url.pathname);
  if (checkinPlace) return { screen: 'checkin', placeId: checkinPlace, sig: q.get('sig') || null, type: 'link' };
  // /plan/<place id>, a venue's link. A bad id still opens the app, which says so.
  const plan = planFromPath(url.pathname);
  if (plan) return { screen: 'plan', placeId: plan.placeId, type: 'link' };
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
  // `?admin=true` is NOT a moderation link.
  const tab = q.get('tab');
  if (tab === 'you' || tab === 'profile') {
    // `friend` is the link form of an accepted request's push.
    const friendId = asId(q.get('friend'));
    return { screen: 'friends', tab: 'profile', ...(friendId ? { friendId } : {}), type: 'link' };
  }
  if (tab === 'requests') return { screen: 'addFriends', tab: 'requests', type: 'link' };
  if (tab === 'home') return { screen: 'home', type: 'link' };
  if (tab === 'chat') return { screen: 'flocks', type: 'link' };
  // The link form of a table alert, for a web tap with no Flock tab open (index.js counts
  // `venue` among the parameters that boot the app rather than the marketing page).
  if (q.get('venue') === 'tables') return { screen: 'venueTables', type: 'link' };

  // asId, not Number(), for the same reason the query forms above use it: \d+ matches
  // "0", and Number('0') is a perfectly well formed id that no row can ever have.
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

// A notification the user TAPPED, which is the push-notification "open".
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

/* /verify-email and /reset-password, each with its one-time token in the fragment. */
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
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
  const token = fragment.get('token') || url.searchParams.get('token') || '';
  const match = EMAIL_LINK_TOKEN.exec(token);
  // A venue sign-up's confirm link keeps its flag for the page that reads it.
  const venue = path === '/verify-email' && fragment.get('venue') === '1' ? '&venue=1' : '';
  return match ? { href: `${path}#token=${encodeURIComponent(token)}${venue}`, selector: match[1] } : null;
}

/* Open an email link inside the app. */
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

/** Subscribe to "open this thing" intents. */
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

/** Watch what is waiting without taking it. */
export function watchPendingNavigation(handler) {
  if (typeof handler !== 'function') return () => {};
  pendingWatchers.add(handler);
  try { handler(peekPendingNavigation()); } catch (err) { /* noop */ }
  return () => pendingWatchers.delete(handler);
}

/**
 * For a sign-out: a tap that arrived for the account that just ended must not be handed
 * to the next one.
 */
export function clearPendingNavigation() {
  if (!queue.length) return;
  queue.length = 0;
  notifyPending();
}

const isNativeApp = () =>
  typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;

/** Safe to call more than once. */
export function startPushNavigation() {
  if (started || typeof window === 'undefined') return;
  started = true;

  // 1. The URL the app was opened with. A tap that had to open a new window
  //    lands here, not on the service worker message.
  handleDeepLinkUrl(window.location.href);
  // The place a website /plan/ page kept waits with it, for the app to check against the account
  // (lib/planLink.js). A URL that brought its own link leaves it kept.
  const kept = keptPlanEntry();
  if (kept && !queue.length) emit({ screen: 'plan', placeId: kept.placeId, type: 'link', kept });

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
        // Left unhandled, a plugin that is not registered rejects into an unhandled
        // rejection instead of the quiet no-op every other branch here degrades to.
        const p = FirebaseMessaging.addListener('notificationActionPerformed', (event) => {
          const data = event?.notification?.data || {};
          openFromNotification(intentFromData(data) || intentFromUrl(data.link));
        });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      })
      .catch(() => {});

    import('@capacitor/app')
      .then(({ App }) => {
        // WARM: the app is already running, iOS hands the URL to
        // application(_:open:options:), the plugin fires appUrlOpen, this listener has
        // been attached for a long time.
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
