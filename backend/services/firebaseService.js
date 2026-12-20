// Firebase Cloud Messaging — Push Notification Service Graceful no-op when
// FIREBASE_SERVICE_ACCOUNT is not configured.

const pool = require('../config/database');

let admin = null;
let warnedOnce = false;
let initFailed = false;

function init() {
  if (admin) return true;
  if (initFailed) return false;

  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!serviceAccount) {
    if (!warnedOnce) {
      console.warn('[Firebase] FIREBASE_SERVICE_ACCOUNT not set — push notifications disabled');
      warnedOnce = true;
      // Ordinary on a laptop, an outage on the production service.
      if (process.env.NODE_ENV === 'production') raisePushAlarm('unset');
    }
    return false;
  }

  try {
    const firebaseAdmin = require('firebase-admin');
    const parsed = JSON.parse(serviceAccount);
    firebaseAdmin.initializeApp({
      credential: firebaseAdmin.credential.cert(parsed),
    });
    admin = firebaseAdmin;
    console.log('[Firebase] Admin SDK initialized');
    return true;
  } catch (err) {
    console.error('[Firebase] Failed to initialize:', err.message);
    warnedOnce = true;
    initFailed = true;
    // A JSON parse error quotes the start of its input, and the input is the
    // service account, private key included. Only the kind of failure is kept.
    pushHealth.initError = err instanceof SyntaxError
      ? 'FIREBASE_SERVICE_ACCOUNT is not valid JSON'
      : String(err.message || err).slice(0, 200);
    raisePushAlarm('init');
    return false;
  }
}

// Every failed device send logged one console line and nothing counted them.
const CONSECUTIVE_FAILURES_BEFORE_ALARM = 5;
const AUTH_FAILURE_CODES = new Set([
  'messaging/third-party-auth-error',
  'messaging/authentication-error',
  'app/invalid-credential',
]);
// How soon a failed or unaddressed alarm may try again. The ledger dedupes a
// sent one for the day; this only stops every failed send from asking.
const ALARM_RETRY_MS = 10 * 60 * 1000;

const pushHealth = {
  day: null,
  sent: 0,
  failed: 0,
  stale: 0,
  consecutiveFailures: 0,
  lastCode: null,
  lastSuccessAt: null,
  lastFailureAt: null,
  authFailureAt: null,
  authCode: null,
  initError: null,
};
const alarmState = { day: null, nextTryAt: 0 };

function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

function rollDay() {
  const day = utcDay();
  if (pushHealth.day === day) return;
  pushHealth.day = day;
  pushHealth.sent = 0;
  pushHealth.failed = 0;
  pushHealth.stale = 0;
}

function codeOf(err) {
  return (err && (err.code || (err.errorInfo && err.errorInfo.code))) || '';
}

function notePushOutcome(ok, stale, err) {
  try {
    rollDay();
    if (ok) {
      pushHealth.sent += 1;
      pushHealth.consecutiveFailures = 0;
      pushHealth.lastSuccessAt = Date.now();
      return;
    }
    if (stale) {
      pushHealth.stale += 1;
      return;
    }
    const code = String(codeOf(err) || (err && err.message) || 'unknown').slice(0, 120);
    pushHealth.failed += 1;
    pushHealth.consecutiveFailures += 1;
    pushHealth.lastCode = code;
    pushHealth.lastFailureAt = Date.now();
    if (AUTH_FAILURE_CODES.has(code)) {
      pushHealth.authFailureAt = Date.now();
      pushHealth.authCode = code;
      raisePushAlarm('auth');
    } else if (pushHealth.consecutiveFailures >= CONSECUTIVE_FAILURES_BEFORE_ALARM) {
      raisePushAlarm('failing');
    }
  } catch (e) {
    // The health count is allowed to be wrong; it is not allowed to touch a send.
  }
}

const CHECK_LINES = [
  'Check, in order:',
  '  1. The APNs auth key in the Firebase console, under Project settings,',
  '     Cloud Messaging, Apple app configuration. An expired or revoked key',
  '     fails every iOS push.',
  '  2. FIREBASE_SERVICE_ACCOUNT on the Railway service. A service account key',
  '     that was rotated or deleted in Google Cloud fails every push.',
];

function alarmWords(reason) {
  const stakes = 'Nothing is reaching a phone: not an SOS alarm to flockmates, not the "Still in?" check before a plan, not a chat notification. The app looks normal on both ends.';
  if (reason === 'auth') {
    return {
      subject: 'Flock push notifications are failing',
      lines: [
        `Firebase refused a push with ${pushHealth.authCode}. That code is about our credentials, not about one phone, so every push fails the same way until they are fixed.`,
        '',
        stakes,
        '',
        ...CHECK_LINES,
      ],
    };
  }
  if (reason === 'failing') {
    return {
      subject: 'Flock push notifications are failing',
      lines: [
        `The last ${pushHealth.consecutiveFailures} push sends all failed. The last code Firebase gave was ${pushHealth.lastCode}.`,
        '',
        stakes,
        '',
        ...CHECK_LINES,
        '  3. The Firebase status page, for an outage on their side.',
      ],
    };
  }
  if (reason === 'init') {
    return {
      subject: 'Flock push notifications are off',
      lines: [
        `The Firebase Admin SDK did not start: ${pushHealth.initError}. Every push is skipped until the server restarts with a working service account.`,
        '',
        stakes,
        '',
        'Put the whole service account JSON in FIREBASE_SERVICE_ACCOUNT on the Railway service.',
      ],
    };
  }
  return {
    subject: 'Flock push notifications are off',
    lines: [
      'FIREBASE_SERVICE_ACCOUNT is not set on the production service, so no push is sent.',
      '',
      stakes,
      '',
      'Put the service account JSON in FIREBASE_SERVICE_ACCOUNT on the Railway service.',
    ],
  };
}

function raisePushAlarm(reason) {
  try {
    const now = Date.now();
    const day = utcDay(now);
    if (alarmState.day === day) return;
    if (now < alarmState.nextTryAt) return;
    alarmState.nextTryAt = now + ALARM_RETRY_MS;
    const words = alarmWords(reason);
    console.error(`🛡️ PUSH: ${words.lines[0]}`);
    // Lazy: opsAlert loads pushHelper for its push leg, and pushHelper loads
    // this file. This alarm never asks for that leg.
    // eslint-disable-next-line global-require
    const opsAlertModule = require('./opsAlert');
    Promise.resolve(opsAlertModule.opsAlert({
      key: 'push_failing',
      subject: words.subject,
      text: [...words.lines, '', 'This alert repeats at most once a day while push stays broken.'].join('\n'),
      legs: ['email'],
      tag: '[Firebase]',
    })).then((out) => {
      if (out && (out.sent || out.skipped === 'already-sent-today')) alarmState.day = day;
    }).catch(() => {});
  } catch (err) {
    // The alarm is allowed to say nothing; it is not allowed to touch a send.
  }
}

// For the money watch: push can be off with no send ever failing (unset, or the SDK never
// started), and a process that warned once at boot says nothing after that.
function checkPushHealth() {
  try {
    if (senderOverride) return;
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
      if (process.env.NODE_ENV === 'production') raisePushAlarm('unset');
      return;
    }
    if (initFailed) raisePushAlarm('init');
  } catch (err) {
    // Never throws.
  }
}

// What an ops surface reads to answer "is push working right now", the same shape as
// emailService.emailHealthStatus.
function pushHealthStatus() {
  rollDay();
  return {
    ...pushHealth,
    configured: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT) && !initFailed,
    consecutiveFailuresBeforeAlarm: CONSECUTIVE_FAILURES_BEFORE_ALARM,
  };
}

function __resetPushHealthForTests() {
  pushHealth.day = null;
  pushHealth.sent = 0;
  pushHealth.failed = 0;
  pushHealth.stale = 0;
  pushHealth.consecutiveFailures = 0;
  pushHealth.lastCode = null;
  pushHealth.lastSuccessAt = null;
  pushHealth.lastFailureAt = null;
  pushHealth.authFailureAt = null;
  pushHealth.authCode = null;
  pushHealth.initError = null;
  alarmState.day = null;
  alarmState.nextTryAt = 0;
}

// Nothing outside __tests__ may set this.
let senderOverride = null;
function __setSenderForTests(fn) { senderOverride = fn; }

// True when push is actually configured.
function isEnabled() {
  return senderOverride ? true : init();
}

// Every type below is part of the transactional push inventory documented in
// services/pushHelper.js (the App Review 4.5.4 block). A new type must be
// classified there before it ships: promotional or marketing pushes need
// explicit opt-in consent UI and their own opt-out, which no type here has or
// needs.
//
//   flock_votes_in     every other member of a plan the recipient HOSTS has
//                      voted, and the plan is not locked in yet. One send per
//                      plan, to the host only, triggered by the last vote
//                      (routes/venues.js notifyHostVotesIn). It lands on the
//                      vote panel, which is where the host's Confirm is.
//   bill_reminder      the member who paid a plan's bill asked the recipient,
//                      whose share is unsettled, to pay them back. Sent only
//                      by that payer's own tap, at most once an hour per plan,
//                      and it carries no amount (routes/billing.js /remind).
const FLOCK_SCOPED_TYPES = new Set([
  'flock_invite',
  'flock_message',
  'flock_rsvp',
  'flock_confirmed',
  'flock_updated',
  'flock_cancelled',
  'flock_reconfirm',
  'budget_reminder',
  'budget_ready',
  'bill_created',
  'bill_settled',
  'crowd_alert',
  'guest_rsvp',
  'attendance_marked',
  'flock_votes_in',
  'bill_reminder',
]);

// A type with no entry here keeps the plain `/?flock=<id>` it always had, so
// the chat stays the default rather than becoming a special case.
const FLOCK_VIEW = {
  bill_created: 'bill',
  bill_settled: 'bill',
  bill_reminder: 'bill',
  budget_ready: 'budget',
  budget_reminder: 'budget',
  flock_updated: 'plan',
  flock_cancelled: 'plan',
  crowd_alert: 'plan',
  // The chat with its vote panel open: the tally and the host's Confirm on each venue.
  flock_votes_in: 'votes',
};

function deepLinkPath(data = {}) {
  const type = data.type ? String(data.type) : '';
  const flockId = data.flockId != null ? String(data.flockId) : '';
  const senderId = data.senderId != null ? String(data.senderId) : '';

  if (type === 'dm_message' && /^\d+$/.test(senderId)) return `/?dm=${senderId}`;
  // A friend request lands where it is answered: Add Friends, on its Requests tab
  // (services/pushNavigation.js reads ?tab=requests).
  if (type === 'friend_request') return '/?tab=requests';
  if (type === 'friend_accepted') {
    const friendId = data.fromUserId != null ? String(data.fromUserId) : '';
    return /^\d+$/.test(friendId) ? `/?tab=you&friend=${friendId}` : '/?tab=you';
  }
  // The score this names is the recipient's own, and it is printed on their
  // profile. The flock is only the occasion.
  if (type === 'attendance_marked') return '/?tab=you';
  // "Free tonight" is answered from the Nest, which is where the Tonight
  // control and the start-a-plan button are.
  if (type === 'availability_pulse') return '/?tab=home';
  // Admin only, and straight to the reports queue: /admin/moderation is a top-level page
  // the web client serves.
  if (type === 'moderation_report') return '/admin/moderation';
  // The owner's dashboard, on its Tables tab.
  if (type === 'table_alert') return '/?venue=tables';
  // The SOS tap is routed from the data payload, not a URL.
  if (type === 'safety_alert') return '/';
  // An invited flock is NOT in the accepted list the chat screen reads, so a
  // chat link for one can only ever miss. Its own parameter, its own landing.
  if (type === 'flock_invite' && /^\d+$/.test(flockId)) return `/?invite=${flockId}`;
  if (FLOCK_SCOPED_TYPES.has(type) && /^\d+$/.test(flockId)) {
    const view = FLOCK_VIEW[type];
    return view ? `/?flock=${flockId}&view=${view}` : `/?flock=${flockId}`;
  }
  // The plans list is the honest destination.
  if (type === 'flock_cancelled') return '/?tab=chat';
  return '/';
}

function absoluteLink(path) {
  const base = String(process.env.FRONTEND_URL || '').replace(/\/+$/, '');
  if (!/^https:\/\//i.test(base)) return null;
  return `${base}${path}`;
}

// Repairing it here fixes every caller at once, which is the reason one place builds the
// FCM message.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

const MAX_TITLE = 120;
const MAX_BODY = 300;
// Deliberately smaller than MAX_DATA_BYTES: no single value may consume the
// whole data budget and starve the routing keys behind it. The longest value
// the app actually sends is a busyness label ("Very Busy").
const MAX_DATA_VALUE = 64;
// Per-value caps do not bound a payload on their own: they multiply by the number of
// keys.
const MAX_DATA_BYTES = 512;
// If the budget ever does run out, these are the keys the client needs in order to
// resolve where a tap goes, so they are spent first.
const DATA_PRIORITY = ['type', 'flockId', 'senderId', 'fromUserId', 'latitude', 'longitude', 'toUserId'];

function isControl(cp) {
  return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);
}

function sanitizeText(value) {
  if (typeof value !== 'string') return '';
  let out = '';
  // Iterating the string yields CODE POINTS, so a surviving pair is never
  // examined half at a time.
  for (const ch of value.replace(LONE_SURROGATE, '')) {
    out += isControl(ch.codePointAt(0)) ? ' ' : ch;
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

// Clip on a CODE POINT boundary, never a code unit one, so the repair above
// cannot be undone by the cap that follows it.
function clip(value, max) {
  if (value.length <= max) return value;
  const points = Array.from(value);
  if (points.length <= max) return value;
  return `${points.slice(0, max - 1).join('').trimEnd()}…`;
}

// A notification whose body is empty renders as a bare title with a blank line under it.
const EMPTY_BODY_FALLBACK = {
  dm_message: 'Sent you something',
  flock_message: 'Shared something in the chat',
};

function normalizeBody(body, type) {
  const clean = sanitizeText(body);
  if (clean) return clip(clean, MAX_BODY);
  return EMPTY_BODY_FALLBACK[type] || 'Open Flock to see it';
}

// firebase-admin validates that notification.title is a string and rejects the
// WHOLE message when it is not, so a null display name — or one that arrived as
// an object, which a template literal would have rendered "[object Object]" —
// used to lose the push rather than degrade it. Nothing upstream guarantees a
// title; this is the only place that can.
function normalizeTitle(title) {
  const clean = sanitizeText(typeof title === 'string' ? title : '');
  return clean ? clip(clean, MAX_TITLE) : 'Flock';
}

// The collapse key below and the quiet-hours merge in services/pushHelper.js
// both ask it, so the two cannot disagree. The plan (flockId) is the
// conversation, else the person (senderId, else fromUserId).
const ONE_SLOT_PER_PAYER = new Set(['bill_settled']);
const SAFETY_SLOT = new Set(['safety_alert', 'safety_alert_cancelled']);
const ONE_SLOT_PER_TABLE = new Set(['table_alert']);
const ONE_SLOT_PER_ALERT = new Set(['ops_alert']);
const SCOPE_PREFIX = { flockId: 'f', senderId: 'u', fromUserId: 'u', table: 't', alert: 'a' };

// The payload keys, in order, whose values name the conversation.
function scopeKeys(data = {}) {
  const type = data.type ? String(data.type) : '';
  if (SAFETY_SLOT.has(type)) return data.fromUserId != null ? ['fromUserId'] : [];
  if (ONE_SLOT_PER_TABLE.has(type)) return data.table != null ? ['table'] : [];
  if (ONE_SLOT_PER_ALERT.has(type)) return data.alert != null ? ['alert'] : [];
  if (data.flockId != null) {
    return ONE_SLOT_PER_PAYER.has(type) && data.fromUserId != null ? ['flockId', 'fromUserId'] : ['flockId'];
  }
  if (data.senderId != null) return ['senderId'];
  if (data.fromUserId != null) return ['fromUserId'];
  return [];
}

// Collapse key: a second notification about the same conversation replaces the
// first on the device instead of stacking a wall of them on the lock screen.
function collapseId(data = {}) {
  const type = data.type ? String(data.type) : 'flock';
  const scope = scopeKeys(data).map((k) => `${SCOPE_PREFIX[k]}${data[k]}`).join('-');
  // The alarm and its stand-down are one slot, so the type is not in the key.
  const head = SAFETY_SLOT.has(type) ? 'safety' : type;
  return `${head}${scope ? `-${scope}` : ''}`.slice(0, 64);
}

function buildFcmMessage(token, title, body, data = {}) {
  const type = data.type ? String(data.type) : '';
  const link = deepLinkPath(data);

  // String({}) is "[object Object]", which is a value the client would then
  // route on; a non-scalar here is a caller bug, so drop it rather than ship a
  // placeholder that looks like data.
  const stringData = {};
  let dataBytes = Buffer.byteLength(`link${link}`, 'utf8');
  // `badge` is routing for the ICON, not for the app, so it is spent on the aps
  // payload below rather than on the 512 byte data budget the deep link shares.
  const entries = Object.entries(data).filter(([k]) => k !== 'badge');
  const ordered = [
    ...entries.filter(([k]) => DATA_PRIORITY.includes(k)),
    ...entries.filter(([k]) => !DATA_PRIORITY.includes(k)),
  ];
  for (const [k, v] of ordered) {
    if (v === undefined || v === null) continue;
    const t = typeof v;
    if (t !== 'string' && t !== 'number' && t !== 'boolean' && t !== 'bigint') continue;
    if (t === 'number' && !Number.isFinite(v)) continue;
    const clean = clip(sanitizeText(String(v)), MAX_DATA_VALUE);
    if (!clean) continue;
    const cost = Buffer.byteLength(k, 'utf8') + Buffer.byteLength(clean, 'utf8');
    if (dataBytes + cost > MAX_DATA_BYTES) continue;
    dataBytes += cost;
    stringData[k] = clean;
  }
  // Always present: it is the only thing that decides where a tap lands.
  stringData.link = link;

  const tag = collapseId(data);
  const safeTitle = normalizeTitle(title);
  const safeBody = normalizeBody(body, type);
  const url = absoluteLink(link);

  // services/pushHelper.js computes it and passes it on every push it sends.
  const rawBadge = data.badge;
  const badge = Number.isFinite(Number(rawBadge)) && Number(rawBadge) >= 0
    ? Math.min(Math.floor(Number(rawBadge)), 9999)
    : null;
  const aps = { sound: 'default', 'thread-id': tag };
  if (badge !== null) aps.badge = badge;

  const message = {
    token,
    notification: { title: safeTitle, body: safeBody },
    data: stringData,
    android: {
      priority: 'high',
      collapseKey: tag,
      // notificationCount is Android's half of the same idea: it drives the launcher's
      // badge on the OEMs that support one.
      notification: badge !== null
        ? { sound: 'default', tag, notificationCount: badge }
        : { sound: 'default', tag },
    },
    apns: {
      headers: {
        'apns-priority': '10',
        'apns-push-type': 'alert',
        'apns-collapse-id': tag,
      },
      // Without an explicit sound an APNs alert arrives silently, which on a
      // locked phone is indistinguishable from not arriving at all.
      payload: { aps },
    },
    webpush: {
      notification: {
        icon: '/logo192.png',
        badge: '/logo192.png',
        tag,
      },
      fcmOptions: url ? { link: url } : undefined,
    },
  };

  if (!message.webpush.fcmOptions) delete message.webpush.fcmOptions;
  return message;
}

const STALE_CODES = new Set([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
  'messaging/invalid-recipient',
]);

function isStaleError(err) {
  if (!err) return false;
  const code = err.code || (err.errorInfo && err.errorInfo.code) || '';
  if (STALE_CODES.has(code)) return true;
  if (code === 'messaging/invalid-argument') {
    return /registration token|not a valid fcm/i.test(err.message || '');
  }
  return false;
}

// firebase-admin's own timeout is 15s PER ATTEMPT and it retries connection resets and
// timeouts up to four times.
const SEND_TIMEOUT_MS = 8000;

// Kept in step with routes/notifications.js MAX_TOKENS_PER_USER.
const MAX_TOKENS_PER_USER = 20;

// The rows a send to an account goes to: bounded, and newest first.
const DEVICE_ROWS_SQL = `SELECT id, token FROM device_tokens
        WHERE user_id = $1
          AND ($2::int[] IS NULL OR id = ANY($2::int[]))
          AND ($3::boolean IS NOT TRUE OR device_type IS DISTINCT FROM 'web')
        ORDER BY updated_at DESC NULLS LAST, id DESC
        LIMIT ${MAX_TOKENS_PER_USER}`;

// The devices a send to this account would reach now, by id.
async function currentDeviceIds(userId) {
  const r = await pool.query(DEVICE_ROWS_SQL, [userId, null, false]);
  return (r && r.rows ? r.rows : []).map((row) => Number(row.id));
}

async function rawSend(message) {
  if (senderOverride) return senderOverride(message);
  return admin.messaging().send(message);
}

// Never rejects: a thrown error IS the answer, read for whether it names the token as
// gone.
function settleSend(buildMessage, label) {
  return Promise.resolve()
    .then(() => rawSend(buildMessage()))
    .then(
      () => {
        notePushOutcome(true, false, null);
        return { success: true };
      },
      (err) => {
        const stale = isStaleError(err);
        if (!stale) console.error(`[Firebase] ${label}:`, err.code || err.message);
        notePushOutcome(false, stale, err);
        return { success: false, stale };
      }
    );
}

// The caller is released on time, exactly as before, and whoever has to decide something
// on the outcome (a retry, a claim) decides on `late` instead.
function sendWithDeadline(buildMessage, timeoutMs, label) {
  const outcome = settleSend(buildMessage, label);
  let timer = null;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      console.error(`[Firebase] ${label}:`, 'push/deadline-exceeded (still in flight)');
      resolve({ success: false, stale: false, late: outcome });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([outcome, deadline]).finally(() => clearTimeout(timer));
}

async function sendPushNotification(token, title, body, data = {}, opts = {}) {
  if (!senderOverride && !init()) return { success: false, stale: false };

  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : SEND_TIMEOUT_MS;
  return sendWithDeadline(() => buildFcmMessage(token, title, body, data), timeoutMs, 'Send error');
}

// This builds the smallest payload that does that: a badge and nothing else.
function buildBadgeOnlyMessage(token, badge) {
  const n = Number(badge);
  const safe = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  return {
    token,
    data: { type: 'badge_sync', badge: String(safe) },
    apns: {
      headers: { 'apns-push-type': 'alert', 'apns-priority': '5' },
      payload: { aps: { badge: safe } },
    },
    android: { priority: 'normal' },
  };
}

async function sendBadgeNotification(token, badge, opts = {}) {
  if (!senderOverride && !init()) return { success: false, stale: false };
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : SEND_TIMEOUT_MS;
  return sendWithDeadline(() => buildBadgeOnlyMessage(token, badge), timeoutMs, 'Badge send error');
}

// Send push notification to all devices belonging to a user
// Cleans up stale tokens automatically
async function sendPushToUser(userId, title, body, data = {}, opts = {}) {
  return sendToUserDevices(userId, (row) => sendPushNotification(row.token, title, body, data), opts);
}

// App installs only, never a browser.
async function sendBadgeToUser(userId, badge) {
  return sendToUserDevices(userId, (row) => sendBadgeNotification(row.token, badge), { appsOnly: true });
}

// The device ids a caller restricted a send to (a queued retry names the
// devices it is still owed to), or null for every device on the account.
function targetIds(value) {
  if (!Array.isArray(value)) return null;
  return value.map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

// Best-effort, and scoped to the account pushed to: see the long note at its
// call in sendToUserDevices.
async function pruneStale(userId, staleIds) {
  if (!staleIds.length) return;
  await pool
    .query(
      'DELETE FROM device_tokens WHERE id = ANY($1) AND user_id = $2',
      [staleIds, userId]
    )
    .catch((pruneErr) => {
      console.error('[Firebase] stale token prune failed (will retry on next send):', pruneErr.message);
    });
}

async function settleLate(userId, atDeadline, late) {
  try {
    const finals = await Promise.all(late.map((out) => Promise.resolve(out.late).then(
      (fin) => ({ id: out.id, ...(fin || { success: false, stale: false }) }),
      () => ({ id: out.id, success: false, stale: false })
    )));
    let { sent, failed } = atDeadline;
    const staleIds = [];
    const retryIds = Array.isArray(atDeadline.retryIds) ? [...atDeadline.retryIds] : [];
    for (const fin of finals) {
      if (fin.success) { sent += 1; failed -= 1; }
      else if (fin.stale) staleIds.push(fin.id);
      else retryIds.push(fin.id);
    }
    await pruneStale(userId, staleIds);
    const out = atDeadline.attended > 0 ? { sent, failed, attended: atDeadline.attended } : { sent, failed };
    if (retryIds.length) out.retryIds = retryIds;
    return out;
  } catch (err) {
    return { sent: atDeadline.sent, failed: atDeadline.failed };
  }
}

// The answer above comes only once every device has answered, so it cannot
// say which copy reached which device first; services/pushHelper.js needs
// exactly that for an SOS, whose alarm and all-clear share one slot on each
// device. `opts.onUncertain(deviceId)` is called, the same way, for a send
// that failed without saying the copy never arrived: anything but a dead
// token. firebase-admin retries a send by itself, and an attempt that landed
// can still answer as a failure when its reply is lost. Both are told before
// the answer resolves, and a throw from either is logged and never touches
// the send. `opts.appsOnly` leaves browser registrations out of the send
// entirely; sendBadgeToUser says why.
async function sendToUserDevices(userId, perToken, opts = {}) {
  if (!senderOverride && !init()) return { sent: 0, failed: 0 };

  try {
    // The rows below are sent to CONCURRENTLY, so an unbounded row count here is an
    // unbounded burst of outbound requests for one notification.
    const result = await pool.query(DEVICE_ROWS_SQL, [userId, targetIds(opts.onlyIds), opts.appsOnly === true]);

    if (result.rows.length === 0) return { sent: 0, failed: 0 };

    // Tokens the caller says are being looked at right now get nothing;
    // services/pushHelper.js hands the attentive set down (notifications
    // audit, 2026-09-05). `attended` says how many were left out so the
    // caller can tell "everyone was here" from "no device".
    const skip = opts.skipTokens instanceof Set && opts.skipTokens.size > 0 ? opts.skipTokens : null;
    const rows = skip ? result.rows.filter((row) => !skip.has(row.token)) : result.rows;
    const attended = result.rows.length - rows.length;
    if (rows.length === 0) return { sent: 0, failed: 0, attended };

    const tell = (fn, name) => (deviceId) => {
      if (typeof fn !== 'function') return;
      try {
        fn(deviceId);
      } catch (err) {
        console.error(`[Firebase] ${name} failed:`, err.message);
      }
    };
    const tellAccepted = tell(opts.onAccepted, 'onAccepted');
    const tellUncertain = tell(opts.onUncertain, 'onUncertain');
    // A send's final word, as the caller should hear it: accepted, dead token
    // (it never arrived, and there is nothing to say), or unsure.
    const tellFinal = (deviceId, fin) => {
      if (fin && fin.success) tellAccepted(deviceId);
      else if (!(fin && fin.stale)) tellUncertain(deviceId);
    };

    // A confirmed flock of twenty members held the HTTP response open for twenty round
    // trips to Google.
    const outcomes = await Promise.all(
      rows.map((row) =>
        Promise.resolve()
          .then(() => perToken(row))
          .then((res) => {
            // Answered now, or, for a send still out at the deadline, when it does.
            if (res && res.late) {
              Promise.resolve(res.late).then(
                (fin) => tellFinal(row.id, fin),
                () => tellUncertain(row.id)
              );
            } else {
              tellFinal(row.id, res);
            }
            return { id: row.id, ...res };
          })
          .catch(() => {
            tellUncertain(row.id);
            return { id: row.id, success: false, stale: false };
          })
      )
    );

    let sent = 0;
    let failed = 0;
    const staleIds = [];
    const retryIds = [];
    const late = [];
    for (const out of outcomes) {
      if (out.success) sent++;
      else {
        failed++;
        if (out.stale) staleIds.push(out.id);
        else if (out.late) late.push(out);
        else retryIds.push(out.id);
      }
    }

    // BEST-EFFORT, never part of the delivery verdict. This DELETE used to sit
    // bare inside the function's try, so a transient DB failure during CLEANUP
    // fell through to the catch below and reported { sent: 0, failed: 0 } for
    // a batch that had already been delivered. services/crowdAlerts.js releases
    // its once-per-flock claim on that answer, which re-sent the same alert to
    // every member who already had it on their lock screen. A prune that fails
    // costs one wasted send attempt next time; a delivery report that lies
    // costs a duplicate push.
    await pruneStale(userId, staleIds);

    const tally = attended > 0 ? { sent, failed, attended } : { sent, failed };
    if (retryIds.length) tally.retryIds = retryIds;
    if (late.length) {
      const atDeadline = { ...tally };
      tally.inFlight = late.length;
      tally.settled = settleLate(userId, atDeadline, late);
    }
    return tally;
  } catch (err) {
    console.error('[Firebase] sendToUserDevices error:', err.message);
    return { sent: 0, failed: 0 };
  }
}

module.exports = {
  sendBadgeToUser,
  buildBadgeOnlyMessage,
  sendPushNotification,
  sendPushToUser,
  currentDeviceIds,
  isEnabled,
  // Exported for the delivery tests — these are the parts that decide where a
  // tap lands, what text arrives, and whether a token gets deleted.
  deepLinkPath,
  buildFcmMessage,
  isStaleError,
  normalizeBody,
  normalizeTitle,
  // "Which conversation is this", shared with the quiet-hours merge in
  // services/pushHelper.js so a held row and a lock-screen slot agree.
  scopeKeys,
  collapseId,
  __setSenderForTests,
  pushHealthStatus,
  checkPushHealth,
  CONSECUTIVE_FAILURES_BEFORE_ALARM,
  AUTH_FAILURE_CODES,
  __resetPushHealthForTests,
};
