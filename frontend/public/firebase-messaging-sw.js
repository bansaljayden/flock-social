/* eslint-disable no-restricted-globals */
/* eslint-disable no-undef */

importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

// A service worker is not a page.
function configFromUrl() {
  try {
    const p = new URL(self.location.href).searchParams;
    const config = {
      apiKey: p.get('apiKey') || '',
      authDomain: p.get('authDomain') || '',
      projectId: p.get('projectId') || '',
      messagingSenderId: p.get('messagingSenderId') || '',
      appId: p.get('appId') || '',
    };
    if (!config.apiKey || !config.projectId || !config.messagingSenderId) return null;
    return config;
  } catch (err) {
    return null;
  }
}

// The backend puts the destination in `data.link` (see services/firebaseService .js).
var FLOCK_TYPES = [
  'flock_invite', 'flock_message', 'flock_rsvp', 'flock_confirmed', 'flock_updated',
  'flock_cancelled',
  'flock_reconfirm',
  'budget_reminder', 'budget_ready', 'bill_created', 'bill_settled',
  'crowd_alert', 'guest_rsvp', 'attendance_marked',
  'flock_votes_in', 'bill_reminder',
];

// The types whose destination is a tab rather than a flock. Same map as
// deepLinkPath in backend/services/firebaseService.js.
var TAB_TYPES = {
  // Add Friends, on Requests, where a request is answered.
  friend_request: '/?tab=requests',
  friend_accepted: '/?tab=you',
  attendance_marked: '/?tab=you',
  availability_pulse: '/?tab=home',
  moderation_report: '/admin/moderation',
  // The owner's table alert: the venue dashboard's Tables tab
  // (src/services/pushNavigation.js reads this form).
  table_alert: '/?venue=tables',
};

function targetUrl(data) {
  var d = data || {};
  var raw = null;

  if (typeof d.link === 'string' && d.link) {
    raw = d.link;
  } else if (d.type === 'dm_message' && d.senderId) {
    raw = '/?dm=' + encodeURIComponent(d.senderId);
  } else if (d.type === 'friend_accepted' && /^\d+$/.test(String(d.fromUserId || ''))) {
    // You, and then the chat with the new friend.
    raw = '/?tab=you&friend=' + d.fromUserId;
  } else if (TAB_TYPES[d.type]) {
    raw = TAB_TYPES[d.type];
  } else if (d.type === 'flock_invite' && d.flockId) {
    // An invited flock is not in the accepted list the chat screen reads, so a
    // chat link for one can only ever miss. Its own parameter, its own landing.
    raw = '/?invite=' + encodeURIComponent(d.flockId);
  } else if (FLOCK_TYPES.indexOf(d.type) !== -1 && d.flockId) {
    raw = '/?flock=' + encodeURIComponent(d.flockId);
  } else if (d.type === 'flock_cancelled') {
    // A cancellation whose flock has already been deleted carries no id,
    // because there is no row left and no screen to open.
    raw = '/?tab=chat';
  } else {
    raw = '/';
  }

  // Never navigate anywhere but our own origin, whatever the payload says.
  try {
    var url = new URL(raw, self.location.origin);
    // '/' with nothing after it is the website.
    if (url.origin !== self.location.origin || (url.pathname === '/' && !url.search)) return self.location.origin + '/app';
    return url.href;
  } catch (err) {
    return self.location.origin + '/app';
  }
}

// When the FCM SDK displays a notification itself, it does NOT copy the data payload onto
// the notification.
var FCM_MSG = 'FCM_MSG';

function cleanData(data) {
  var out = {};
  if (!data) return out;
  Object.keys(data).forEach(function (k) {
    if (k === FCM_MSG) return;
    var v = data[k];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
  });
  return out;
}

function dataFromNotification(notification) {
  var raw = (notification && notification.data) || {};
  var internal = raw[FCM_MSG];
  if (!internal) return cleanData(raw);

  var data = cleanData(internal.data || {});
  if (!data.link) {
    var link = (internal.fcmOptions && internal.fcmOptions.link)
      || (internal.notification && internal.notification.click_action);
    if (link) data.link = link;
  }
  return data;
}

// The addresses only the app answers: APP_PATHS and APP_INTENT_PARAMS in src/index.js.
var APP_PATH = /^\/(app(\/|$)|signup$|checkin\/.|(f|flock|dm)\/\d+$)/;
var APP_PARAMS = ['flock', 'invite', 'dm', 'tab', 'admin', 'venue', 'email_verified'];
// Firefox lets a click open a window for one second only.
var APP_ANSWER_MS = 500;

// A website page on the same origin has nothing listening. The app also runs at '/', so a window
// whose address does not say is asked (src/services/pushNavigation.js answers).
function runsApp(client) {
  try {
    var url = new URL(client.url);
    if (url.origin !== self.location.origin) return Promise.resolve(false);
    if (APP_PATH.test(url.pathname)) return Promise.resolve(true);
    if (url.pathname === '/' && APP_PARAMS.some(function (p) { return url.searchParams.has(p); })) return Promise.resolve(true);
  } catch (err) {
    return Promise.resolve(false);
  }
  return new Promise(function (resolve) {
    var channel = new MessageChannel();
    var done = function (answer) {
      clearTimeout(timer);
      channel.port1.close();
      resolve(answer);
    };
    var timer = setTimeout(function () { done(false); }, APP_ANSWER_MS);
    channel.port1.onmessage = function () { done(true); };
    client.postMessage({ type: 'FLOCK_APP_PING' }, [channel.port2]);
  });
}

// An SOS is in the payload and in no link, so the window it opens is handed the payload once the app
// in it is listening.
var HANDOFF_MS = 60000;
var waitingTap = null;

function handOverWhenReady(message) {
  return new Promise(function (resolve) {
    var tap = { message: message, done: function () {
      clearTimeout(timer);
      if (waitingTap === tap) waitingTap = null;
      resolve();
    } };
    var timer = setTimeout(tap.done, HANDOFF_MS);
    if (waitingTap) waitingTap.done();
    waitingTap = tap;
  });
}

async function openTarget(url, data) {
  var list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  var app = await Promise.all(list.map(runsApp));

  for (var i = 0; i < list.length; i++) {
    var client = list[i];
    if (!app[i]) continue;

    // The app is already open. Hand it the destination and let it route in
    // place — a reload here would throw away the screen the user was on.
    client.postMessage({ type: 'NOTIFICATION_CLICK', data: data, url: url });
    if ('focus' in client) {
      try { await client.focus(); } catch (err) { /* focus can be refused */ }
    }
    return;
  }

  if (String(data.type || '').indexOf('safety_alert') === 0) {
    var handedOver = handOverWhenReady({ type: 'NOTIFICATION_CLICK', data: data, url: url });
    try { await self.clients.openWindow(url); } catch (err) { waitingTap.done(); }
    await handedOver;
    return;
  }

  await self.clients.openWindow(url);
}

// Registered BEFORE firebase.messaging() on purpose.
self.addEventListener('notificationclick', function (event) {
  if (event.action) return; // action buttons are not "open the thing"
  event.stopImmediatePropagation();
  event.notification.close();

  var data = dataFromNotification(event.notification);
  event.waitUntil(openTarget(targetUrl(data), data));
});

// The SDK shows nothing while any page on this origin is on screen, a website page included, and
// only the app draws the push itself.
self.addEventListener('push', function (event) {
  var payload = null;
  try { payload = event.data.json(); } catch (err) { return; }
  var shown = payload && payload.notification;
  if (!shown) return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    var visible = list.filter(function (c) { return c.visibilityState === 'visible'; });
    if (!visible.length) return undefined;
    return Promise.all(visible.map(runsApp)).then(function (app) {
      if (app.indexOf(true) !== -1) return undefined;
      return self.registration.showNotification(shown.title, Object.assign({}, shown, { data: { FCM_MSG: payload } }));
    });
  }));
});

var firebaseInitialized = false;

function initFirebase(config) {
  if (firebaseInitialized || !config || !config.apiKey) return;

  try {
    firebase.initializeApp(config);
    var messaging = firebase.messaging();

    messaging.onBackgroundMessage(function (payload) {
      // When the push carries a `notification` block the SDK has ALREADY shown it by the
      // time this runs.
      if (payload && payload.notification) return;

      var data = payload && payload.data ? payload.data : {};
      // Nothing to show; the count lives in data.badge for launchers that read it.
      if (data.type === 'badge_sync') return;
      self.registration.showNotification(data.title || 'Flock', {
        body: data.body || '',
        icon: '/logo192.png',
        badge: '/logo192.png',
        tag: data.type || 'flock-notification',
        data: data,
      });
    });

    firebaseInitialized = true;
  } catch (err) {
    // A service worker has no reliable console.
  }
}

// Primary path: config from the worker's own URL, at startup, every startup.
initFirebase(configFromUrl());

// Fallback for a worker registered by an older build whose URL carries no
// config. Harmless once the URL path works.
self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'FLOCK_APP_READY') {
    if (waitingTap && event.source) {
      event.source.postMessage(waitingTap.message);
      waitingTap.done();
    }
    return;
  }
  if (event.data && event.data.type === 'FIREBASE_CONFIG' && !firebaseInitialized) {
    initFirebase(event.data.config);
  }
});

// Take over open tabs as soon as this version activates, so a user who granted
// permission does not have to reload before background push works.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) { event.waitUntil(self.clients.claim()); });
