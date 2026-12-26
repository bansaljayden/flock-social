// api.js is the only module that may capture.
import { trackPushOpened } from './api';
// Shared with the scanner, the code field and the website page.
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

// The part of the flock the notification is about.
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
// They see what is waiting in the queue without taking it (watchPendingNavigation).
const pendingWatchers = new Set();
let started = false;

function asId(value) {
  if (value === undefined || value === null) return null;
  const n = Number(String(value).trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

// A notification's data payload -> what the app should open.
export function intentFromData(data) {
  if (!data || typeof data !== 'object') return null;
  const type = data.type ? String(data.type) : '';

  if (type === 'dm_message') {
    const userId = asId(data.senderId);
    return userId ? { screen: 'dm', userId, type } : null;
  }
  if (type === 'friend_request') {
    // Answered on Add Friends' Requests tab.
    return { screen: 'addFriends', tab: 'requests', type };
  }
  if (type === 'friend_accepted') {
    // App.js opens it once the friends list names them, and stays on You (the 'profile' tab) when
    // it does not.
    const friendId = asId(data.fromUserId);
    return { screen: 'friends', tab: 'profile', ...(friendId ? { friendId } : {}), type };
  }
  if (type === 'attendance_marked') {
    // The score is on the recipient's own profile.
    return { screen: 'friends', tab: 'profile', type };
  }
  if (type === 'availability_pulse') {
    // The Nest has the Tonight control and the button that starts a plan.
    return { screen: 'home', type };
  }
  if (type === 'moderation_report') {
    // App.js refuses this for an account without the role.
    return { screen: 'admin', type };
  }
  if (type === 'table_alert') {
    // To the owner, from backend services/sensorTables.js.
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
      // When it was called off. See noteSafetyStandDown below.
      ...(data.at ? { at: String(data.at) } : {}),
      ...(toUserId ? { toUserId } : {}),
      type,
    };
  }
  if (type === 'safety_alert') {
    // The alert needs no loaded list, and the payload carries who and where.
    const userId = asId(data.fromUserId);
    if (!userId) return null;
    const lat = Number(data.latitude);
    const lng = Number(data.longitude);
    const contactsAlerted = data.contactsAlerted != null ? Number(data.contactsAlerted) : NaN;
    // In metres, so the alarm can call a coarse fix an area.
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
      // The server no longer has this fix's radius: an area, not a spot.
      ...(Number.isFinite(lat) && !hasRadius && String(data.approximate) === 'true' ? { approximate: true } : {}),
      ...(Number.isFinite(contactsAlerted) ? { contactsAlerted } : {}),
      at: data.at ? String(data.at) : null,
      ...(toUserId ? { toUserId } : {}),
      type,
    };
  }
  if (type === 'flock_invite') {
    // On the plans list, next to the two buttons that answer it.
    const flockId = asId(data.flockId);
    return flockId ? { screen: 'flockInvite', flockId, type } : null;
  }
  if (FLOCK_TYPES.has(type)) {
    const flockId = asId(data.flockId);
    if (flockId) {
      const view = VIEW_FOR_TYPE[type];
      return view ? { screen: 'flock', flockId, view, type } : { screen: 'flock', flockId, type };
    }
    // A deleted plan carries no id.
    if (type === 'flock_cancelled') return { screen: 'flocks', type };
    return null;
  }

  // Better than dropping the tap.
  const flockId = asId(data.flockId);
  if (flockId) return { screen: 'flock', flockId, type };
  return null;
}

// A delivered notification outlives the session that received it, so it opens only for the account
// it names.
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

// True when the stand-down calls off the alarm: both times are readable and the alarm is no later.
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

export function safetyAlarmWasStoodDown(intent) {
  if (!intent || intent.screen !== 'safety' || intent.cancelled) return false;
  const id = asId(intent.userId);
  if (!id) return false;
  const stoodDown = readStandDowns()[id];
  if (!Number.isFinite(stoodDown) || Date.now() - stoodDown >= STAND_DOWN_TTL_MS) return false;
  return standDownCovers(intent.at, new Date(stoodDown).toISOString());
}

export function checkinPlaceFrom(pathname) {
  const m = String(pathname || '').match(/^\/checkin\/([^/?#]+)/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch (err) { return m[1]; }
}

// The query form the backend emits, and the path form of a universal link.
export function intentFromUrl(rawUrl) {
  if (!rawUrl) return null;
  let url;
  try {
    url = new URL(String(rawUrl), typeof window !== 'undefined' ? window.location.origin : 'https://flockcorp.com');
  } catch (err) {
    return null;
  }

  // A custom scheme (flock://flock/123) parses with the first segment as the host.
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.host) {
    try {
      url = new URL(`/${url.host}${url.pathname}${url.search}`, typeof window !== 'undefined' ? window.location.origin : 'https://flockcorp.com');
    } catch (err) { /* keep the original parse */ }
  }

  const q = url.searchParams;
  const inviteMatch = url.pathname.match(/^\/i\/([^/?#]+)/);
  if (inviteMatch) return { screen: 'invite', token: inviteMatch[1], type: 'link' };
  // A friend's link or QR.
  const addMatch = url.pathname.match(/^\/add\/([^/?#]+)\/?$/i);
  if (addMatch) {
    let raw = addMatch[1];
    try { raw = decodeURIComponent(raw); } catch (err) { /* keep raw */ }
    const code = normalizeFriendCode(raw);
    return code ? { screen: 'addFriend', code, type: 'link' } : null;
  }
  const checkinPlace = checkinPlaceFrom(url.pathname);
  if (checkinPlace) return { screen: 'checkin', placeId: checkinPlace, sig: q.get('sig') || null, type: 'link' };
  // A bad id still opens the app, which says so.
  const plan = planFromPath(url.pathname);
  if (plan) return { screen: 'plan', placeId: plan.placeId, type: 'link' };
  const inviteQ = asId(q.get('invite'));
  if (inviteQ) return { screen: 'flockInvite', flockId: inviteQ, type: 'link' };
  const flockQ = asId(q.get('flock'));
  if (flockQ) {
    // `view` only when the link carries one.
    const view = q.get('view');
    return FLOCK_VIEWS.has(view)
      ? { screen: 'flock', flockId: flockQ, view, type: 'link' }
      : { screen: 'flock', flockId: flockQ, type: 'link' };
  }
  const dmQ = asId(q.get('dm'));
  if (dmQ) return { screen: 'dm', userId: dmQ, type: 'link' };
  // `?admin=true` is not a moderation link.
  const tab = q.get('tab');
  if (tab === 'you' || tab === 'profile') {
    // The link form of an accepted request's push.
    const friendId = asId(q.get('friend'));
    return { screen: 'friends', tab: 'profile', ...(friendId ? { friendId } : {}), type: 'link' };
  }
  if (tab === 'requests') return { screen: 'addFriends', tab: 'requests', type: 'link' };
  if (tab === 'home') return { screen: 'home', type: 'link' };
  if (tab === 'chat') return { screen: 'flocks', type: 'link' };
  // A table alert tapped with no Flock tab open.
  if (q.get('venue') === 'tables') return { screen: 'venueTables', type: 'link' };

  // asId, not Number(): \d+ matches "0".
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

function notifyPending() {
  const waiting = queue.length ? queue[queue.length - 1] : null;
  pendingWatchers.forEach((fn) => {
    try { fn(waiting); } catch (err) { /* a bad watcher must not break the queue */ }
  });
}

function emit(intent) {
  if (!intent) return;
  if (listeners.size === 0) {
    // Only the latest matters: five would flash four wrong screens.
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

// A notification the user tapped.
function openFromNotification(intent) {
  trackPushOpened(intent && intent.screen);
  emit(intent);
}

export function handleDeepLinkUrl(url) {
  emit(intentFromUrl(url));
}

// Each carries a one-time token in the fragment.
const EMAIL_LINK_PATHS = new Set(['/verify-email', '/reset-password']);
const EMAIL_LINK_HOSTS = new Set(['flockcorp.com', 'www.flockcorp.com']);
// A 32-hex selector, a dot, the verifier.
const EMAIL_LINK_TOKEN = /^([0-9a-f]{32})\.[A-Za-z0-9_-]{20,128}$/;
const EMAIL_LINK_OPENED_KEY = 'flockEmailLinkOpened';

export function emailLinkFromUrl(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || '')); } catch (err) { return null; }
  if (url.protocol !== 'https:' || !EMAIL_LINK_HOSTS.has(url.hostname)) return null;
  const path = url.pathname.replace(/\/$/, '');
  if (!EMAIL_LINK_PATHS.has(path)) return null;
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
  const token = fragment.get('token') || url.searchParams.get('token') || '';
  const match = EMAIL_LINK_TOKEN.exec(token);
  // A venue sign-up's confirm link keeps its flag.
  const venue = path === '/verify-email' && fragment.get('venue') === '1' ? '&venue=1' : '';
  return match ? { href: `${path}#token=${encodeURIComponent(token)}${venue}`, selector: match[1] } : null;
}

export function openEmailLink(rawUrl, { launch = false, go = (href) => window.location.assign(href) } = {}) {
  const link = emailLinkFromUrl(rawUrl);
  if (!link) return false;
  let opened = null;
  try { opened = sessionStorage.getItem(EMAIL_LINK_OPENED_KEY); } catch (err) { /* storage refused */ }
  if (launch && opened === link.selector) return true;
  try { sessionStorage.setItem(EMAIL_LINK_OPENED_KEY, link.selector); } catch (err) {
    // With nowhere to remember it, a launch link would open again on every load.
    if (launch) return true;
  }
  go(link.href);
  return true;
}

export function onPushNavigate(handler) {
  if (typeof handler !== 'function') return () => {};
  listeners.add(handler);

  if (queue.length) {
    const pending = queue.splice(0, queue.length);
    notifyPending();
    // After this render, so the subscriber's state is mounted.
    Promise.resolve().then(() => pending.forEach((intent) => {
      try { handler(intent); } catch (err) { /* noop */ }
    }));
  }

  return () => listeners.delete(handler);
}

export function peekPendingNavigation() {
  return queue.length ? queue[queue.length - 1] : null;
}

// Without taking it.
export function watchPendingNavigation(handler) {
  if (typeof handler !== 'function') return () => {};
  pendingWatchers.add(handler);
  try { handler(peekPendingNavigation()); } catch (err) { /* noop */ }
  return () => pendingWatchers.delete(handler);
}

// On sign-out: a tap for the account that ended must not go to the next one.
export function clearPendingNavigation() {
  if (!queue.length) return;
  queue.length = 0;
  notifyPending();
}

const isNativeApp = () =>
  typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;

// Safe to call more than once.
export function startPushNavigation() {
  if (started || typeof window === 'undefined') return;
  started = true;

  // A tap that opened a new window lands here, not on the service worker's message.
  handleDeepLinkUrl(window.location.href);
  // The place a website /plan/ page kept (lib/planLink.js). A URL with its own link leaves it kept.
  const kept = keptPlanEntry();
  if (kept && !queue.length) emit({ screen: 'plan', placeId: kept.placeId, type: 'link', kept });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const msg = event?.data;
      if (!msg) return;
      if (msg.type === 'FLOCK_APP_PING') {
        event.ports?.[0]?.postMessage('app');
        return;
      }
      if (msg.type === 'NOTIFICATION_CLICK') {
        // The URL is for a notification sent before deep links existed.
        openFromNotification(intentFromData(msg.data) || intentFromUrl(msg.url));
        return;
      }
      // The FCM SDK's own relay, for a worker of an older version.
      if (msg.isFirebaseMessaging && msg.messageType === 'notification-clicked') {
        openFromNotification(intentFromData(msg.data));
      }
    });
    // A tapped SOS that opened this window is held by the worker until now.
    navigator.serviceWorker.ready
      ?.then((reg) => reg.active?.postMessage({ type: 'FLOCK_APP_READY' }))
      .catch(() => {});
  }

  // Native taps and universal links.
  if (isNativeApp()) {
    import('@capacitor-firebase/messaging')
      .then(({ FirebaseMessaging }) => {
        // An unregistered plugin must not reject unhandled.
        const p = FirebaseMessaging.addListener('notificationActionPerformed', (event) => {
          const data = event?.notification?.data || {};
          openFromNotification(intentFromData(data) || intentFromUrl(data.link));
        });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      })
      .catch(() => {});

    import('@capacitor/app')
      .then(({ App }) => {
        // The app was already running.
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
              // A launch from the icon has no URL, and a warm tap means the listener works.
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
