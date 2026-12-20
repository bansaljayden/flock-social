// Sends push notifications, keeps an outbox and retries what failed.

const pool = require('../config/database');
const { isBlockedBetween } = require('../utils/blocks');
// Held as a module object, not destructured: routes and tests replace the
// exported function, and a destructured copy would keep calling the original.
const firebaseService = require('./firebaseService');
// The words of an SOS alarm and its all-clear, for when rule 4 has to build one
// again (see AN SOS ALARM MUST NOT OUTLIVE ITS ALL-CLEAR below).
const { alarmPush, allClearPush } = require('./sosPushes');
// The pushes that carry a bill's figure, which a quarantined bill never sends
// (see checkVisibility).
const { BILL_PUSH_TYPES } = require('../db/billQuarantine');

// Debounce map: key -> timestamp of last push sent
const lastPushSent = new Map();
const DEBOUNCE_MS = 30 * 1000;

// The delivery ledger (migration 050, table push_sends)
const OUTCOME = {
  DELIVERED: 'delivered',
  NO_DEVICE: 'no-device',
  FAILED: 'failed',
  ONLINE: 'online',
  DEBOUNCED: 'debounced',
  NOT_VISIBLE: 'not-visible',
  // "The visibility check itself failed", as opposed to NOT_VISIBLE's "we
  // checked and the answer was no". Both suppress the push - canNotify fails
  // closed on purpose and that does not change - but only one of them is a
  // permanent property of the recipient. The outbox sweep used to read them as
  // the same thing and DELETE the row, so a Postgres blip during the 08:00
  // release of a quiet-hours DM destroyed the notification outright: the retry
  // rows, the TTLs and the FOR UPDATE SKIP LOCKED this whole file exists for
  // never engaged, and the ledger recorded it as a legitimate suppression.
  UNCHECKABLE: 'visibility-uncheckable',
  OPTED_OUT: 'opted-out',
  QUIET_HELD: 'quiet-held',
  QUIET_DROPPED: 'quiet-dropped',
  EXPIRED: 'expired',
  // An SOS alarm for an alert its sender has since stood down, and a late all-clear held
  // back from somebody a newer alarm has reached.
  WITHDRAWN: 'withdrawn',
  SUPERSEDED: 'superseded',
};
const LEDGER_RETENTION_DAYS = 30;

// The obvious quiet window for a consumer app is something like 21:00 to 08:00.
const QUIET_START_HOUR = 2;
const QUIET_END_HOUR = 8;
const RINGS_THROUGH_THE_NIGHT = new Set([
  'sos',
  'emergency_alert',
  'safety_alert',
  // The withdrawal of the above.
  'safety_alert_cancelled',
  'moderation_report',
]);
const DROPPED_IN_QUIET_HOURS = new Set(['crowd_alert', 'table_alert']);

// Types whose PRODUCER already owns a durable retry, so the outbox must keep its hands
// off them or the same notification goes out twice.
const OWN_RETRY = new Set(['crowd_alert']);

// Types whose failed send is DROPPED: nobody retries them, not the outbox and not the
// producer.
const NEVER_RETRIED = new Set(['table_alert']);

// Types queued for retry when their visibility check could not be answered, rather than
// dropped.
const UNCHECKABLE_RETRIED = RINGS_THROUGH_THE_NIGHT;


// Keys a producer puts on a payload for the server's own use. They stay on the
// data the outbox stores and are taken off what goes to a device.
const SERVER_ONLY_KEYS = ['alertId'];

function forDevice(data) {
  if (!data || typeof data !== 'object' || !SERVER_ONLY_KEYS.some((k) => k in data)) return data;
  const copy = { ...data };
  for (const k of SERVER_ONLY_KEYS) delete copy[k];
  return copy;
}

const ALERT_STOOD_DOWN_SQL = `SELECT withdrawn_at IS NOT NULL AS stood_down
     FROM emergency_alerts
    WHERE id = $1 AND user_id = $2`;
const NEWEST_ALERT_STOOD_DOWN_SQL = `SELECT withdrawn_at IS NOT NULL AS stood_down
     FROM emergency_alerts
    WHERE user_id = $1
    ORDER BY id DESC
    LIMIT 1`;
const NEWER_ALARM_REACHED_SQL = `SELECT EXISTS (
       SELECT 1 FROM emergency_alerts s
        WHERE s.user_id = $1
          AND s.withdrawn_at IS NULL
          AND $2 = ANY(s.flock_recipient_ids)
          AND s.id > (SELECT COALESCE(MAX(w.id), 0) FROM emergency_alerts w
                       WHERE w.user_id = $1 AND w.withdrawn_at IS NOT NULL)
     ) AS superseded`;

// Rules 1 and 2. False when the answer cannot be had: an alarm is never
// withheld on a guess.
async function alarmStoodDown(data = {}) {
  const sender = actorFrom(data);
  if (!sender) return false;
  const alertId = Number(data.alertId);
  try {
    const r = Number.isInteger(alertId) && alertId > 0
      ? await pool.query(ALERT_STOOD_DOWN_SQL, [alertId, sender])
      : await pool.query(NEWEST_ALERT_STOOD_DOWN_SQL, [sender]);
    return Boolean(r && r.rows && r.rows[0] && r.rows[0].stood_down === true);
  } catch (err) {
    console.error('[Push] could not read whether an SOS was stood down, sending it:', err.message);
    return false;
  }
}

// Rule 3. False when the answer cannot be had: the all-clear is what somebody
// acting on a withdrawn emergency is waiting for.
async function newerAlarmReached(userId, data = {}) {
  const sender = actorFrom(data);
  const recipient = Number(userId);
  if (!sender || !Number.isInteger(recipient) || recipient <= 0) return false;
  try {
    const r = await pool.query(NEWER_ALARM_REACHED_SQL, [sender, recipient]);
    return Boolean(r && r.rows && r.rows[0] && r.rows[0].superseded === true);
  } catch (err) {
    console.error('[Push] could not read whether a newer SOS stands, sending the all-clear:', err.message);
    return false;
  }
}

// A row from before the snapshot (NULL, migration 064) names nobody and is passed over.
const SOS_TRUTH_SQL = `SELECT id, withdrawn_at IS NULL AS standing,
          FLOOR(EXTRACT(EPOCH FROM (withdrawn_at AT TIME ZONE 'UTC')) * 1000)::bigint AS withdrawn_ms,
          FLOOR(EXTRACT(EPOCH FROM (created_at AT TIME ZONE 'UTC')) * 1000)::bigint AS created_ms
     FROM emergency_alerts
    WHERE user_id = $1
      AND $2 = ANY(flock_recipient_ids)
    ORDER BY id DESC
    LIMIT 1`;

// Rule 5: how long after its created_at an alert's pushes are looked after.
const SOS_ALERT_WINDOW_MS = 6 * 60 * 60 * 1000;

// An alarm names its alert.
const SOS_ALARM_RAISED_SQL = `SELECT FLOOR(EXTRACT(EPOCH FROM (created_at AT TIME ZONE 'UTC')) * 1000)::bigint AS created_ms
     FROM emergency_alerts
    WHERE user_id = $1
      AND (id = $3::int OR ($3::int IS NULL AND $2::int = ANY(flock_recipient_ids)))
    ORDER BY id DESC
    LIMIT 1`;

// withdrawn_at is written once, by the stand-down itself under that lock, so no alert
// raised later can join the ones withdrawn by then.
const SOS_CLEAR_RAISED_SQL = `SELECT FLOOR(EXTRACT(EPOCH FROM (created_at AT TIME ZONE 'UTC')) * 1000)::bigint AS created_ms
     FROM emergency_alerts
    WHERE user_id = $1
      AND $2::int = ANY(flock_recipient_ids)
      AND withdrawn_at IS NOT NULL
      AND FLOOR(EXTRACT(EPOCH FROM (withdrawn_at AT TIME ZONE 'UTC')) * 1000)::bigint <= $3::bigint
    ORDER BY id DESC
    LIMIT 1`;

async function sosDeadline(userId, data = {}) {
  const sender = actorFrom(data);
  const recipient = Number(userId);
  if (!sender || !Number.isInteger(recipient) || recipient <= 0) return null;
  const clear = Boolean(data && data.type === 'safety_alert_cancelled');
  const stoodDownMs = clear ? Math.floor(Date.parse(data.at)) : NaN;
  if (clear && !(Number.isFinite(stoodDownMs) && stoodDownMs > 0)) return null;
  try {
    const r = clear
      ? await pool.query(SOS_CLEAR_RAISED_SQL, [sender, recipient, stoodDownMs])
      : await pool.query(SOS_ALARM_RAISED_SQL, [sender, recipient, alertIdOf(data)]);
    const row = r && r.rows && r.rows[0];
    const raised = row ? Number(row.created_ms) : NaN;
    return Number.isFinite(raised) ? raised + SOS_ALERT_WINDOW_MS : null;
  } catch (err) {
    console.error('[Push] could not read when an SOS alert was raised:', err.message);
    return null;
  }
}

const SOS_ALARM_SOURCE_SQL = `SELECT a.latitude, a.longitude, a.contacts_alerted, u.name,
          FLOOR(EXTRACT(EPOCH FROM GREATEST(
            clock_timestamp(),
            (SELECT MAX(w.withdrawn_at) FROM emergency_alerts w WHERE w.user_id = a.user_id)
              AT TIME ZONE 'UTC' + INTERVAL '1 millisecond'
          )) * 1000)::bigint AS at_ms
     FROM emergency_alerts a
     JOIN users u ON u.id = a.user_id
    WHERE a.id = $1 AND a.user_id = $2 AND a.withdrawn_at IS NULL
      FOR SHARE OF a`;
const SOS_CLEAR_SOURCE_SQL = `SELECT u.name,
          FLOOR(EXTRACT(EPOCH FROM (a.withdrawn_at AT TIME ZONE 'UTC')) * 1000)::bigint AS withdrawn_ms
     FROM emergency_alerts a
     JOIN users u ON u.id = a.user_id
    WHERE a.id = $1 AND a.user_id = $2`;

// A row owed to no other device goes; one owed to others as well is narrowed.
const SOS_QUEUED_COPIES_DELETE_SQL = `DELETE FROM push_outbox
    WHERE user_id = $1
      AND token_ids <@ $2::int[]
      AND data->>'type' = $3::text
      AND data->>'fromUserId' = $4::text
      AND ($5::text IS NULL OR data->>'alertId' = $5::text)
      AND ($6::text IS NULL OR (data->>'at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
                                AND data->>'at' <= $6::text))`;
const SOS_QUEUED_COPIES_NARROW_SQL = `UPDATE push_outbox
      SET token_ids = ARRAY(SELECT t FROM unnest(token_ids) AS t WHERE t <> ALL($2::int[]))
    WHERE user_id = $1
      AND token_ids && $2::int[]
      AND data->>'type' = $3::text
      AND data->>'fromUserId' = $4::text
      AND ($5::text IS NULL OR data->>'alertId' = $5::text)
      AND ($6::text IS NULL OR (data->>'at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
                                AND data->>'at' <= $6::text))`;

// Queued SOS pushes from one sender to one person, taken off devices whose rows have
// gone.
const SOS_GONE_COPIES_DELETE_SQL = `DELETE FROM push_outbox
    WHERE user_id = $1
      AND token_ids <@ $2::int[]
      AND data->>'type' IN ('safety_alert', 'safety_alert_cancelled')
      AND data->>'fromUserId' = $3::text`;
const SOS_GONE_COPIES_NARROW_SQL = `UPDATE push_outbox
      SET token_ids = ARRAY(SELECT t FROM unnest(token_ids) AS t WHERE t <> ALL($2::int[]))
    WHERE user_id = $1
      AND token_ids && $2::int[]
      AND data->>'type' IN ('safety_alert', 'safety_alert_cancelled')
      AND data->>'fromUserId' = $3::text`;

// In process on purpose: a send still running exists only in the process that is running
// it, and this app runs one (numReplicas 1 on Railway).
const sosSlots = new Map(); // `${recipient}|${sender}` -> slot
const SOS_SLOTS_MAX = 5000;
const SOS_RECHECK_DELAYS_MS = [5000, 30000, 120000];
let sosRecheckDelays = SOS_RECHECK_DELAYS_MS;
// Each device's acceptance takes the next number, so "which copy did this
// device accept last" is a comparison of two integers, not of two clocks.
let sosAcceptOrder = 0;

const sosCorrections = new Map(); // `${deviceId}|${target}` or `u${recipient}|${target}` -> { count, at }
const SOS_CORRECTIONS_PER_KEY = 3;
const SOS_CORRECTIONS_MAX = 5000;

// Corrections already sent under `key` inside the window.
function correctionsSent(key) {
  const entry = sosCorrections.get(key);
  if (!entry) return 0;
  if (Date.now() - entry.at > SOS_ALERT_WINDOW_MS) {
    sosCorrections.delete(key);
    return 0;
  }
  return entry.count;
}

function noteCorrection(key) {
  const count = correctionsSent(key) + 1;
  sosCorrections.delete(key);
  sosCorrections.set(key, { count, at: Date.now() });
  while (sosCorrections.size > SOS_CORRECTIONS_MAX) sosCorrections.delete(sosCorrections.keys().next().value);
}

// The alarms this process has sent, by alert, so rule 4 sends the same copy again, the
// fix's radius included, which is stored nowhere else.
const sosAlarmCopies = new Map(); // alertId -> { title, body, data, storedAt }
const SOS_ALARM_COPIES_MAX = 1000;
const SOS_ALARM_COPY_TTL_MS = 30 * 60 * 1000;

function sosSlotKey(userId, data) {
  const sender = actorFrom(data);
  const recipient = Number(userId);
  return sender && Number.isInteger(recipient) && recipient > 0 ? `${recipient}|${sender}` : null;
}

function alertIdOf(data) {
  const n = Number(data && data.alertId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function dropSosSlot(key, slot) {
  if (slot.pending.size === 0 && sosSlots.get(key) === slot) sosSlots.delete(key);
}

function rememberAlarmCopy(alertId, title, body, data) {
  if (alertId === null) return;
  const general = { ...(data || {}) };
  delete general.toUserId;
  sosAlarmCopies.delete(alertId);
  sosAlarmCopies.set(alertId, { title, body, data: general, storedAt: Date.now() });
  while (sosAlarmCopies.size > SOS_ALARM_COPIES_MAX) sosAlarmCopies.delete(sosAlarmCopies.keys().next().value);
}

function alarmCopyFor(alertId, recipient) {
  const copy = sosAlarmCopies.get(alertId);
  if (!copy) return null;
  if (Date.now() - copy.storedAt > SOS_ALARM_COPY_TTL_MS) {
    sosAlarmCopies.delete(alertId);
    return null;
  }
  return { title: copy.title, body: copy.body, data: { ...copy.data, toUserId: String(recipient) } };
}

// The database does not keep the fix's radius, so a rebuilt alarm with a position calls
// it approximate rather than a spot.
async function rebuildSosPush(truth, recipient, sender) {
  if (truth.standing) {
    const r = await pool.query(SOS_ALARM_SOURCE_SQL, [truth.alertId, sender]);
    const row = r && r.rows && r.rows[0];
    if (!row) return null;
    const hasFix = row.latitude != null && row.longitude != null;
    const atMs = Number(row.at_ms);
    const built = alarmPush({
      senderId: sender,
      name: row.name,
      coords: hasFix ? { lat: Number(row.latitude), lng: Number(row.longitude) } : null,
      fixMetres: null,
      radiusLost: true,
      contactsAlerted: Number(row.contacts_alerted) || 0,
      at: new Date(Number.isFinite(atMs) && atMs > 0 ? atMs : Date.now()).toISOString(),
    });
    return { ...built, data: { ...built.data, toUserId: String(recipient), alertId: String(truth.alertId) } };
  }
  const r = await pool.query(SOS_CLEAR_SOURCE_SQL, [truth.alertId, sender]);
  const row = r && r.rows && r.rows[0];
  if (!row) return null;
  const built = allClearPush({
    senderId: sender,
    name: row.name,
    at: stoodDownIso(row.withdrawn_ms, truth.withdrawnMs),
  });
  return { ...built, data: { ...built.data, toUserId: String(recipient) } };
}

// An all-clear's `at` is the stand-down's own time (sosPushes.js), from whichever reading
// of withdrawn_at is to hand.
function stoodDownIso(...readings) {
  for (const reading of readings) {
    const ms = Number(reading);
    if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  }
  return null;
}

function clearCopyFor(slot, truth) {
  if (!slot.clear) return null;
  const at = stoodDownIso(truth.withdrawnMs);
  return at ? { ...slot.clear, data: { ...slot.clear.data, at } } : slot.clear;
}

// Registers one SOS push, `kind` 'alarm' or 'clear', from before its checks.
function holdSosSlot(kind, userId, title, body, data, correctionFor = null) {
  const none = { accepted: () => {}, uncertain: () => {}, owed: () => {}, answered: () => {} };
  const key = sosSlotKey(userId, data);
  if (!key) return none;
  let slot = sosSlots.get(key);
  if (!slot) {
    if (sosSlots.size >= SOS_SLOTS_MAX) return none;
    slot = { pending: new Set(), devices: new Map(), owed: new Set(), clear: null, round: 0, rechecks: 0 };
    sosSlots.set(key, slot);
  }
  const alertId = kind === 'alarm' ? alertIdOf(data) : null;
  const stoodDownMs = kind === 'clear' ? Date.parse(data && data.at) : NaN;
  if (kind === 'alarm') rememberAlarmCopy(alertId, title, body, data);
  if (kind === 'clear') slot.clear = { title, body, data };
  const token = {};
  slot.pending.add(token);
  const note = (deviceId, unsure) => {
    const id = Number(deviceId);
    if (!Number.isInteger(id) || id <= 0) return null;
    sosAcceptOrder += 1;
    slot.devices.set(id, { kind, alertId, stoodDownMs, order: sosAcceptOrder, uncertain: unsure, correctionFor });
    return id;
  };
  return {
    accepted: (deviceId) => {
      const id = note(deviceId, false);
      // A correction that reached a device makes a retry of the same push
      // queued for that device a second ring of it.
      if (id !== null && correctionFor) {
        forgetQueuedSosCopies(Number(userId), data, [id])
          .catch((err) => console.error('[Push] could not drop a queued SOS copy:', err.message));
      }
    },
    // Such a device is not taken to hold what it held before: the check sends it the
    // truth.
    uncertain: (deviceId) => { note(deviceId, true); },
    owed: (deviceIds) => {
      for (const deviceId of deviceIds || []) {
        const id = Number(deviceId);
        if (Number.isInteger(id) && id > 0) slot.owed.add(id);
      }
    },
    answered: () => {
      if (!slot.pending.delete(token)) return;
      if (slot.pending.size > 0) return;
      slot.round += 1;
      checkSosSlot(key, slot, slot.round, Number(userId), actorFrom(data))
        .catch((err) => console.error('[Push] SOS lock-screen check failed:', err.message));
    },
  };
}

// Best effort: a row it misses is at worst the same push ringing twice.
async function forgetQueuedSosCopies(userId, data, deviceIds) {
  const type = data && data.type ? String(data.type) : '';
  const sender = actorFrom(data);
  const ids = (deviceIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!sender || ids.length === 0) return;
  let alertId = null;
  let upTo = null;
  if (type === 'safety_alert') {
    alertId = alertIdOf(data);
    // An alarm that names no alert cannot be told apart from the others.
    if (alertId === null) return;
  } else if (type === 'safety_alert_cancelled') {
    // An all-clear that does not say which stand-down it is cannot be shown
    // to be as new as any queued one.
    upTo = stoodDownIso(Date.parse(data && data.at));
    if (upTo === null) return;
  } else {
    return;
  }
  const params = [userId, ids, type, String(sender), alertId === null ? null : String(alertId), upTo];
  await pool.query(SOS_QUEUED_COPIES_DELETE_SQL, params);
  await pool.query(SOS_QUEUED_COPIES_NARROW_SQL, params);
}

// A check that could not read Postgres, tried again later rather than given up.
function checkSosSlotLater(key, slot, round, recipient, sender) {
  const delay = sosRecheckDelays[slot.rechecks];
  if (delay === undefined) return dropSosSlot(key, slot);
  slot.rechecks += 1;
  const timer = setTimeout(() => {
    // A push sent since will check for itself when it answers.
    if (slot.pending.size > 0 || slot.round !== round || sosSlots.get(key) !== slot) return;
    checkSosSlot(key, slot, round, recipient, sender)
      .catch((err) => console.error('[Push] SOS lock-screen check failed:', err.message));
  }, delay);
  if (typeof timer.unref === 'function') timer.unref();
  return undefined;
}

// Rule 4, once the slot has drained: does what each device accepted last say what is
// true?
async function checkSosSlot(key, slot, round, recipient, sender) {
  // No device accepted anything while this slot was open, and no push that
  // went out was addressed to a device that may have gone: nothing changed.
  if (slot.devices.size === 0 && slot.owed.size === 0) return dropSosSlot(key, slot);
  let truth = null;
  try {
    const r = await pool.query(SOS_TRUTH_SQL, [sender, recipient]);
    const row = r && r.rows && r.rows[0];
    truth = row
      ? {
        standing: row.standing === true,
        alertId: Number(row.id),
        withdrawnMs: Number(row.withdrawn_ms),
        deadlineMs: Number(row.created_ms) + SOS_ALERT_WINDOW_MS,
      }
      : null;
  } catch (err) {
    console.error('[Push] could not read what an SOS slot should show, will try again:', err.message);
    return checkSosSlotLater(key, slot, round, recipient, sender);
  }
  // Something was sent while this asked, and its own answer checks again.
  if (slot.pending.size > 0 || slot.round !== round) return undefined;
  if (!truth) return dropSosSlot(key, slot);
  // Rule 5: once the alert's window has closed no correction is started, whatever
  // sosCorrections still remembers.
  if (!(Date.now() < truth.deadlineMs)) return dropSosSlot(key, slot);
  // The correction, named by its alert both ways.
  const target = `${truth.standing ? 'alarm' : 'clear'}|${truth.alertId}`;
  const agrees = (last) => !last.uncertain && (truth.standing
    ? last.kind === 'alarm' && last.alertId === truth.alertId
    : last.kind === 'clear'
      && (!Number.isFinite(truth.withdrawnMs) || last.stoodDownMs >= truth.withdrawnMs));
  // Every device not on the right push, and every device a push that went out
  // was addressed to and that never answered, because its row had gone.
  const disagree = [];
  for (const [deviceId, last] of slot.devices) {
    if (!agrees(last)) disagree.push(deviceId);
  }
  const unanswered = [...slot.owed].filter((deviceId) => !slot.devices.has(deviceId));
  if (disagree.length === 0 && unanswered.length === 0) return dropSosSlot(key, slot);
  // Which of them are still registered is asked before any is set aside for a retry of
  // its own below.
  let current = null;
  try {
    current = await firebaseService.currentDeviceIds(recipient);
  } catch (err) {
    console.error('[Push] could not read the devices an SOS correction can go to:', err.message);
  }
  if (slot.pending.size > 0 || slot.round !== round) return undefined;
  const gone = current
    ? [...disagree, ...unanswered].filter((deviceId) => !current.includes(deviceId))
    : [];
  const awaitingRetry = (deviceId) => {
    const last = slot.devices.get(deviceId);
    return Boolean(last && last.uncertain && last.correctionFor === target);
  };
  // Each device within its own count, and the stand-ins for gone devices within one count
  // on the account (sosCorrections).
  const known = disagree.filter((deviceId) => (!current || current.includes(deviceId))
    && !awaitingRetry(deviceId)
    && correctionsSent(`${deviceId}|${target}`) < SOS_CORRECTIONS_PER_KEY);
  const accountKey = `u${recipient}|${target}`;
  const standIns = gone.length > 0 && correctionsSent(accountKey) < SOS_CORRECTIONS_PER_KEY
    ? current.filter((deviceId) => !slot.devices.has(deviceId))
    : [];
  const wrong = [...known, ...standIns];
  if (wrong.length === 0) {
    // Only the device read can say whether one set aside, or one that never
    // answered, has gone. Unread, it is asked again rather than let go.
    if (!current && (unanswered.length > 0 || disagree.some(awaitingRetry))) {
      return checkSosSlotLater(key, slot, round, recipient, sender);
    }
    return dropSosSlot(key, slot);
  }
  let right = truth.standing ? alarmCopyFor(truth.alertId, recipient) : clearCopyFor(slot, truth);
  if (!right) {
    try {
      right = await rebuildSosPush(truth, recipient, sender);
    } catch (err) {
      console.error('[Push] could not build the SOS push a device needs, will try again:', err.message);
      return checkSosSlotLater(key, slot, round, recipient, sender);
    }
    if (slot.pending.size > 0 || slot.round !== round) return undefined;
  }
  if (!right) return dropSosSlot(key, slot);
  if (standIns.length > 0) {
    const params = [recipient, gone, String(sender)];
    await pool.query(SOS_GONE_COPIES_DELETE_SQL, params)
      .then(() => pool.query(SOS_GONE_COPIES_NARROW_SQL, params))
      .catch((err) => console.error('[Push] could not drop SOS copies queued for a gone device:', err.message));
    if (slot.pending.size > 0 || slot.round !== round) return undefined;
    noteCorrection(accountKey);
  }
  for (const deviceId of known) noteCorrection(`${deviceId}|${target}`);
  await deliverSos(truth.standing ? 'alarm' : 'clear', recipient, right.title, right.body, right.data,
    { again: true, correctionFor: target, onlyIds: wrong });
  return undefined;
}

// This is the crowd_alert_sends pattern (migration 007) generalised: durable
// state, claimed in SQL with FOR UPDATE SKIP LOCKED, so two Railway instances
// cannot both release the same row.
const RETRY_MAX_ATTEMPTS = 3;
const RETRY_TTL_MS = 30 * 60 * 1000;
const QUIET_TTL_MS = 12 * 60 * 60 * 1000;
const OUTBOX_BATCH = 50;
const OUTBOX_SWEEP_MS = 60 * 1000;
// Five consecutive empty sweeps and the timer stands down.
const OUTBOX_IDLE_SWEEPS = 5;

// FCM expires a registration token after roughly 270 days of app inactivity.
const TOKEN_MAX_IDLE_DAYS = 270;

// Clean up old entries every 5 minutes
const debounceSweep = setInterval(() => {
  const now = Date.now();
  for (const [key, ts] of lastPushSent) {
    if (now - ts > DEBOUNCE_MS * 2) lastPushSent.delete(key);
  }
}, 5 * 60 * 1000);
// A cleanup timer must never be the reason the process stays up.
if (typeof debounceSweep.unref === 'function') debounceSweep.unref();

// Check if a user is currently connected via Socket.io.
function isUserOnline(io, userId) {
  if (!io) return false;
  const room = io.sockets.adapter.rooms.get(`user:${userId}`);
  return room && room.size > 0;
}

// A socket means a CONNECTION exists.
function attentiveTokens(io, userId) {
  const claimed = new Set();
  if (!io) return claimed;
  const room = io.sockets.adapter && io.sockets.adapter.rooms
    ? io.sockets.adapter.rooms.get(`user:${userId}`)
    : null;
  if (!room) return claimed;
  // A room with no socket registry behind it (which is what a partial stub in a
  // test is) names no device, so it speaks for none. Fail toward sending.
  const registry = io.sockets.sockets;
  if (!registry || typeof registry.get !== 'function') return claimed;
  for (const socketId of room) {
    const s = registry.get(socketId);
    const token = s && s.handshake && s.handshake.auth && s.handshake.auth.pushToken;
    // Bounded the same way routes/notifications.js bounds a registration, so a
    // client cannot park anything large in a Set the send path iterates.
    if (typeof token === 'string' && token.length >= 8 && token.length <= 1024) {
      claimed.add(token);
    }
  }
  return claimed;
}

async function everyDeviceAttended(io, userId) {
  const claimed = attentiveTokens(io, userId);
  try {
    const r = await pool.query(
      'SELECT token FROM device_tokens WHERE user_id = $1',
      [userId]
    );
    // Answering false here would spend a visibility check and a no-op provider call to
    // learn the same thing.
    if (r.rows.length === 0) return true;
    return r.rows.every((row) => claimed.has(row.token));
  } catch (err) {
    console.error('[Push] device list unreadable, falling back to presence:', err.message);
    return true;
  }
}

// A push is written at one moment and delivered at another. In between, the
// recipient can leave the flock, the flock can be deleted, or either side can
// block the other. nothing re-checked any of that, so a member who
// left a flock at 6pm still got "It's happening!" at 8pm, a queued crowd alert
// still fired for a deleted flock, and the RSVP/friend-request pushes named a
// user the recipient had blocked. Every caller is gated here rather than in
// nine call sites that each have to remember.
function actorFrom(data = {}) {
  const raw = data.senderId != null ? data.senderId
    : data.fromUserId != null ? data.fromUserId
      : data.actorId != null ? data.actorId : null;
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// `messageId` is a flock message, `dmId` a direct message; each producer sets exactly
// one.
async function contentGoneFor(data = {}) {
  const messageId = Number(data.messageId);
  const dmId = Number(data.dmId);
  if (Number.isInteger(messageId) && messageId > 0) {
    const r = await pool.query(
      'SELECT (COALESCE(is_hidden, false) OR sender_deleted_at IS NOT NULL) AS gone FROM messages WHERE id = $1',
      [messageId]
    );
    return r.rows.length === 0 || r.rows[0].gone === true;
  }
  if (Number.isInteger(dmId) && dmId > 0) {
    const r = await pool.query(
      'SELECT (COALESCE(is_hidden, false) OR sender_deleted_at IS NOT NULL) AS gone FROM direct_messages WHERE id = $1',
      [dmId]
    );
    return r.rows.length === 0 || r.rows[0].gone === true;
  }
  return false;
}

async function repairMergedHold(userId, data = {}) {
  try {
    if (!(await contentGoneFor(data))) return null;
    const flockId = flockFrom(data);
    const senderId = Number(data.senderId);
    const firstMessageId = Number(data.firstMessageId);
    const firstDmId = Number(data.firstDmId);
    if (flockId && Number.isInteger(firstMessageId) && firstMessageId > 0) {
      // Blocked either way and banned senders are not survivors at all.
      const r = await pool.query(
        `SELECT m.id, m.sender_id, su.name AS sender_name, f.name AS flock_name
           FROM messages m
           JOIN flock_members fm ON fm.flock_id = m.flock_id
                                AND fm.user_id = $2
                                AND fm.status = 'accepted'
           JOIN users su ON su.id = m.sender_id AND su.is_banned IS NOT TRUE
           JOIN flocks f ON f.id = m.flock_id
          WHERE m.flock_id = $1
            AND m.id >= $3
            AND m.id > COALESCE(fm.last_read_message_id, 0)
            AND m.sender_id IS NOT NULL
            AND m.sender_id != $2
            AND m.is_hidden IS NOT TRUE
            AND m.sender_deleted_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM user_blocks b
               WHERE (b.blocker_id = $2 AND b.blocked_id = m.sender_id)
                  OR (b.blocker_id = m.sender_id AND b.blocked_id = $2)
            )
          ORDER BY m.id DESC
          LIMIT 1`,
        [flockId, userId, firstMessageId]
      );
      if (r.rows.length === 0) return null;
      const survivor = r.rows[0];
      const flockName = survivor.flock_name || 'Flock';
      return {
        title: survivor.sender_name ? `${survivor.sender_name} in ${flockName}` : flockName,
        body: 'New messages',
        data: { ...data, messageId: String(survivor.id), senderId: String(survivor.sender_id) },
      };
    }
    if (Number.isInteger(senderId) && senderId > 0 && Number.isInteger(firstDmId) && firstDmId > 0) {
      const r = await pool.query(
        `SELECT dm.id
           FROM direct_messages dm
           JOIN users su ON su.id = dm.sender_id AND su.is_banned IS NOT TRUE
          WHERE dm.receiver_id = $1
            AND dm.sender_id = $2
            AND dm.id >= $3
            AND dm.read_status = FALSE
            AND COALESCE(dm.is_hidden, false) = false
            AND dm.sender_deleted_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM user_blocks b
               WHERE (b.blocker_id = $1 AND b.blocked_id = $2)
                  OR (b.blocker_id = $2 AND b.blocked_id = $1)
            )
          ORDER BY dm.id DESC
          LIMIT 1`,
        [userId, senderId, firstDmId]
      );
      if (r.rows.length === 0) return null;
      return { body: 'New messages', data: { ...data, dmId: String(r.rows[0].id) } };
    }
    return null;
  } catch (err) {
    console.error('[Push] merged hold repair failed, releasing as held:', err.message);
    return null;
  }
}

function flockFrom(data = {}) {
  if (data.flockId === undefined || data.flockId === null) return null;
  const n = Number(data.flockId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// The three answers a visibility check can give.
const CAN_SEE = Object.freeze({ allowed: true, uncheckable: false });
const CANNOT_SEE = Object.freeze({ allowed: false, uncheckable: false });
const CANNOT_TELL = Object.freeze({ allowed: false, uncheckable: true });

// A NUDGE WHOSE REASON HAS PASSED IS NOT SENT. Four pushes ask the recipient
// to do something that can be done, or stop mattering, before the push lands:
// flock_votes_in asks the host to lock in a plan the rest of the group has
// voted on, bill_reminder asks a member to pay back their share,
// flock_reconfirm asks whether they are still coming, and budget_reminder asks
// for their budget. A push held for quiet hours or queued for a retry keeps its
// words, so a morning release could ask a host "Lock it in?" about a plan they
// locked in at midnight, tell somebody who had paid since that the payer was
// still waiting on them, or ask "Still in?" about a 07:00 plan at 08:00 or a
// plan called off overnight. checkVisibility asks each one again at delivery,
// which every path (fresh, retried, released) passes through, in the same
// statement as the membership check:
//
//   bill_reminder   the recipient's own share of the plan's bill is still
//                   unpaid, on a bill that still has a payer other than the
//                   recipient and is not quarantined: the refusals POST
//                   /api/billing/:flockId/remind makes before it sends, and the
//                   rows the Nest's i_owe reads (routes/flocks.js). The
//                   quarantine is asked here and not through BILL_PUSH_TYPES
//                   because that list is the pushes whose body carries a
//                   figure (migration 091 and the boot purge are held to it
//                   word for word), and a reminder carries none.
const STILL_TRUE_AT_DELIVERY = Object.freeze({
  flock_votes_in: " AND f.status = 'planning' AND f.creator_id = u.id",
  bill_reminder: ' AND EXISTS (SELECT 1 FROM bill_splits bs'
    + ' JOIN bill_split_shares bss ON bss.bill_id = bs.id'
    + ' WHERE bs.flock_id = f.id AND bs.paid_by IS NOT NULL AND bs.paid_by <> u.id'
    + ' AND bs.quarantined IS NOT TRUE'
    + ' AND bss.user_id = u.id AND bss.settled IS NOT TRUE)',
  flock_reconfirm: " AND f.status = 'confirmed' AND f.reconfirm_opened_at IS NOT NULL"
    + " AND f.event_time > (NOW() AT TIME ZONE 'UTC')"
    + ' AND (m.reconfirmed_at IS NULL OR m.reconfirmed_at < f.reconfirm_opened_at)',
  budget_reminder: " AND f.budget_enabled IS TRUE AND f.budget_locked IS NOT TRUE AND f.status IN ('planning', 'confirmed')"
    + ' AND NOT EXISTS (SELECT 1 FROM budget_submissions bsub WHERE bsub.flock_id = f.id AND bsub.user_id = u.id)',
});

function stillTrueClause(type) {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(STILL_TRUE_AT_DELIVERY, type)
    ? STILL_TRUE_AT_DELIVERY[type]
    : '';
}

async function checkVisibility(userId, data = {}) {
  try {
    const actorId = actorFrom(data);
    if (actorId && Number(actorId) !== Number(userId)) {
      if (await isBlockedBetween(userId, actorId)) return CANNOT_SEE;
    }

    // A row that is hidden, unsent, or gone answers CANNOT_SEE; a payload with no id (the
    // older producers, and every non-message type) is unchanged.
    const contentGone = await contentGoneFor(data);
    if (contentGone) return CANNOT_SEE;

    // Creator OR a member who has not walked away; 'invited' counts, since an invite
    // notification is the whole reason that row exists.
    const flockId = flockFrom(data);
    const actorClause = actorId
      ? 'COALESCE((SELECT COALESCE(a.is_banned, false) FROM users a WHERE a.id = $3), true)'
      : 'false';
    // An invite is the one push whose whole message is "come to this plan", so it is the
    // one push a finished or cancelled plan must never send.
    const inviteClause = data?.type === 'flock_invite'
      ? " AND f.status NOT IN ('completed', 'cancelled')"
      : '';
    // A quarantined bill sends nobody its figures (migration 089, db/billQuarantine.js).
    const billPush = BILL_PUSH_TYPES.includes(data?.type);
    if (billPush && !flockId) return CANNOT_SEE;
    const billClause = billPush
      ? ' AND NOT EXISTS (SELECT 1 FROM bill_splits bs WHERE bs.flock_id = f.id AND bs.quarantined IS TRUE)'
      : '';
    // A nudge is asked whether its reason still holds (STILL_TRUE_AT_DELIVERY above).
    const nudgeClause = stillTrueClause(data?.type);
    if (nudgeClause && !flockId) return CANNOT_SEE;
    const r = await pool.query(
      `SELECT
         COALESCE(u.is_banned, false) AS is_banned,
         ${actorClause} AS actor_banned,
         CASE WHEN $2::int IS NULL THEN true ELSE EXISTS (
           SELECT 1 FROM flocks f
           LEFT JOIN flock_members m ON m.flock_id = f.id AND m.user_id = u.id
           WHERE f.id = $2
             AND (f.creator_id = u.id OR m.status IN ('accepted', 'invited'))${inviteClause}${billClause}${nudgeClause}
         ) END AS can_see
       FROM users u
       WHERE u.id = $1`,
      actorId ? [userId, flockId, actorId] : [userId, flockId]
    );

    const row = r.rows[0];
    if (!row) return CANNOT_SEE;        // the account was deleted
    if (row.is_banned) return CANNOT_SEE; // no pulling a banned user back into an app that rejects them
    // A removed account does not get to keep announcing itself, with one exception: an
    // SOS or its stand-down.
    if (row.actor_banned && !RINGS_THROUGH_THE_NIGHT.has(data?.type)) return CANNOT_SEE;
    return row.can_see !== false ? CAN_SEE : CANNOT_SEE;
  } catch (err) {
    // deliver() queues those for retry instead of dropping them (see UNCHECKABLE_RETRIED
    // there).
    console.error('[Push] visibility check failed, suppressing push:', err.message);
    // Still not allowed - the paragraph above is the reason and it stands.
    return CANNOT_TELL;
  }
}

// The boolean the rest of the codebase and the tests know.
async function canNotify(userId, data = {}) {
  return (await checkVisibility(userId, data)).allowed;
}

// Debounce is per CONVERSATION, not per person.
function debounceKey(userId, data = {}) {
  const type = data.type ? String(data.type) : 'generic';
  const scope = data.flockId != null ? `f${data.flockId}`
    : data.senderId != null ? `u${data.senderId}` : '';
  return `${userId}|${type}|${scope}`;
}

// Stored in user_settings.settings (JSONB), key `crowdAlerts`, default ON.
const CROWD_ALERT_KEY = 'crowdAlerts';
const OFF_VALUES = new Set(['false', '0', 'off', 'no']);

function wantsCrowdAlerts(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return true;
  const v = settings[CROWD_ALERT_KEY];
  if (v === undefined || v === null) return true;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return !OFF_VALUES.has(v.trim().toLowerCase());
  return true;
}

// Fail OPEN, and the asymmetry with canNotify's fail-closed is deliberate.
async function crowdAlertOptedOut(userId) {
  try {
    const r = await pool.query(
      'SELECT settings FROM user_settings WHERE user_id = $1',
      [userId]
    );
    return !wantsCrowdAlerts(r.rows.length ? r.rows[0].settings : null);
  } catch (err) {
    return false;
  }
}

// Best-effort in every direction: it never throws, it never changes the verdict, and it
// is never awaited by a caller that has a user waiting.
function fireAndForget(sql, params, label) {
  try {
    const p = pool.query(sql, params);
    if (p && typeof p.catch === 'function') {
      p.catch((err) => console.error(`[Push] ${label} failed:`, err.message));
    }
  } catch (err) {
    console.error(`[Push] ${label} failed:`, err.message);
  }
}

function typeOf(data) {
  const t = data && data.type ? String(data.type) : '';
  return t ? t.slice(0, 40) : 'unknown';
}

function record(userId, data, outcome, { sent = 0, failed = 0, quiet = false } = {}) {
  const type = typeOf(data);
  // The zero-dependency half of the answer.
  console.log(
    `[Push] type=${type} user=${userId} outcome=${outcome} sent=${sent} failed=${failed} quiet=${quiet}`
  );
  // Once per failure, not silently. A ledger that has quietly stopped writing
  // reads exactly like a product that has quietly stopped sending.
  fireAndForget(
    `INSERT INTO push_sends (user_id, push_type, outcome, devices_sent, devices_failed, quiet_hours)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, type, outcome, sent, failed, quiet],
    'ledger write'
  );
}

// The shape callers already expect, with the ledger row written on the way out
// so no return path can forget one.
function skip(userId, data, reason, extra) {
  record(userId, data, reason, extra);
  return { skipped: true, reason };
}

// See the block at the top of the file for what "night" means for a nightlife app and
// which types break through.
function localClock(timeZone, at = new Date()) {
  if (!timeZone || typeof timeZone !== 'string') return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(at);
    const f = {};
    for (const p of parts) f[p.type] = p.value;
    const hour = Number(f.hour);
    const minute = Number(f.minute);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
    return { hour, minute };
  } catch {
    return null; // not an IANA name this runtime knows
  }
}

function localHourIn(timeZone, at = new Date()) {
  const clock = localClock(timeZone, at);
  return clock ? clock.hour : null;
}

// Pure, so the window can be tested without a clock or a database.
function isQuietHour(hour) {
  if (!Number.isInteger(hour)) return false;
  return hour >= QUIET_START_HOUR && hour < QUIET_END_HOUR;
}

// When the current quiet window ends, as an instant. Used to schedule the
// release rather than polling every minute all night.
function quietWindowEnd(timeZone, at = new Date()) {
  const clock = localClock(timeZone, at);
  if (!clock || !isQuietHour(clock.hour)) return null;
  // Minutes as well as hours, and arithmetic on the instant rather than on a server-local
  // Date.
  const minutesLeft = (QUIET_END_HOUR - clock.hour) * 60 - clock.minute;
  // One minute inside the open window rather than exactly on the boundary.
  return new Date(at.getTime() + (minutesLeft + 1) * 60 * 1000);
}

// updated_at stays as the tiebreak for rows from before 085 that have not registered
// since.
async function readReportedZone(userId) {
  const r = await pool.query(
    `SELECT timezone FROM device_tokens
      WHERE user_id = $1 AND timezone IS NOT NULL AND timezone <> ''
      ORDER BY timezone_reported_at DESC NULLS LAST, updated_at DESC NULLS LAST, id DESC
      LIMIT 1`,
    [userId]
  );
  return r.rows.length && r.rows[0].timezone ? String(r.rows[0].timezone) : null;
}

async function recipientZone(userId) {
  let zone;
  try {
    zone = await readReportedZone(userId);
  } catch (err) {
    // Unknown, which below means deliver. A database blip must not hold
    // somebody's messages.
    return null;
  }
  if (zone) return zone;
  const fallback = process.env.PUSH_QUIET_DEFAULT_TZ;
  return fallback ? String(fallback) : null;
}

// The zone a device of theirs actually reported, and never the
// PUSH_QUIET_DEFAULT_TZ stand-in: what a message may call "your clock". Null
// when no device named one, or the read failed.
async function reportedZone(userId) {
  try {
    return await readReportedZone(userId);
  } catch {
    return null;
  }
}

// The outbox: enqueue, and the sweep that releases it.
let outboxTimer = null;
let idleSweeps = 0;

function startOutboxSweep() {
  if (outboxTimer) return;
  idleSweeps = 0;
  outboxTimer = setInterval(() => {
    sweepPushOutbox().catch((err) => console.error('[Push] outbox sweep failed:', err.message));
  }, OUTBOX_SWEEP_MS);
  // Same rule as the debounce sweep below it: a cleanup timer must never be
  // the reason a process stays up. `node --test` hangs forever otherwise.
  if (typeof outboxTimer.unref === 'function') outboxTimer.unref();
}

function stopOutboxSweep() {
  if (!outboxTimer) return;
  clearInterval(outboxTimer);
  outboxTimer = null;
}

// `tokenIds` names the devices the row is still owed to (migration 085,
// push_outbox.token_ids). Null, the default, is every device the account has
// when the row is released, which is what every row meant before.
async function enqueue(userId, title, body, data, reason, nextAttemptAt, expiresAt, tokenIds = null) {
  try {
    // A deadline that cannot be read leaves the expiry the caller gave, and the release
    // asks again.
    const sosType = data && (data.type === 'safety_alert' || data.type === 'safety_alert_cancelled');
    if (sosType) {
      const deadline = await sosDeadline(userId, data);
      if (deadline !== null) {
        if (Date.now() >= deadline) return false;
        const cap = new Date(deadline);
        if (!(expiresAt instanceof Date) || expiresAt > cap) expiresAt = cap;
      }
    }
    if (reason === 'quiet') {
      // ONE held row per conversation.
      const d = data && typeof data === 'object' ? data : {};
      const [scopeA = null, scopeB = null] = firebaseService.scopeKeys(d);
      // Its own guard: a merge that cannot run must fall through to the
      // insert below, never cost the hold.
      let merged = null;
      try {
        merged = await pool.query(
          `UPDATE push_outbox
              SET title = $3, body = $4,
                  data = $5::jsonb || jsonb_build_object(
                    'merged', true,
                    'firstMessageId', COALESCE(push_outbox.data->'firstMessageId', push_outbox.data->'messageId'),
                    'firstDmId', COALESCE(push_outbox.data->'firstDmId', push_outbox.data->'dmId')
                  ),
                  expires_at = GREATEST(expires_at, $6),
                  token_ids = NULL
            WHERE user_id = $1 AND reason = 'quiet'
              AND COALESCE(data->>'type', '') = COALESCE($2, '')
              AND ($7::text IS NULL OR data->>$7::text = $8::text)
              AND ($9::text IS NULL OR data->>$9::text = $10::text)
            RETURNING id`,
          [
            userId,
            d.type != null ? String(d.type) : '',
            String(title == null ? '' : title).slice(0, 500),
            String(body == null ? '' : body).slice(0, 1000),
            JSON.stringify(d),
            expiresAt,
            scopeA,
            scopeA ? String(d[scopeA]) : null,
            scopeB,
            scopeB ? String(d[scopeB]) : null,
          ]
        );
      } catch (mergeErr) {
        console.error('[Push] outbox merge failed, inserting instead:', mergeErr.message);
      }
      if (merged && merged.rowCount > 0) return true;
    }
    await pool.query(
      `INSERT INTO push_outbox (user_id, reason, title, body, data, next_attempt_at, expires_at, token_ids)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::int[])`,
      [
        userId,
        reason,
        String(title == null ? '' : title).slice(0, 500),
        String(body == null ? '' : body).slice(0, 1000),
        JSON.stringify(data && typeof data === 'object' ? data : {}),
        nextAttemptAt,
        expiresAt,
        Array.isArray(tokenIds) && tokenIds.length > 0 ? tokenIds : null,
      ]
    );
    startOutboxSweep();
    return true;
  } catch (err) {
    console.error('[Push] outbox enqueue failed:', err.message);
    return false;
  }
}

// A clean batch means every device we still hold a token for accepted the message, so
// every one of those tokens is demonstrably alive today.
function touchDeviceTokens(userId) {
  fireAndForget(
    'UPDATE device_tokens SET updated_at = NOW() WHERE user_id = $1',
    [userId],
    'token liveness touch'
  );
}

// The unread count behind the app icon badge.
async function unreadBadge(userId) {
  try {
    const r = await pool.query(
      `SELECT (
          (SELECT COUNT(*)
             FROM direct_messages dm
            WHERE dm.receiver_id = $1
              AND dm.read_status = FALSE
              AND COALESCE(dm.is_hidden, false) = false
              AND dm.sender_deleted_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM user_blocks b
                 WHERE (b.blocker_id = $1 AND b.blocked_id = dm.sender_id)
                    OR (b.blocker_id = dm.sender_id AND b.blocked_id = $1)
              )
              AND NOT EXISTS (
                SELECT 1 FROM users su WHERE su.id = dm.sender_id AND su.is_banned IS TRUE
              ))
        + (SELECT COUNT(*)
             FROM messages m
             JOIN flock_members fm ON fm.flock_id = m.flock_id
                                  AND fm.user_id = $1
                                  AND fm.status = 'accepted'
                                  -- Only memberships whose cursor has MOVED.
                                  -- Migration 056 starts every cursor at 0 and
                                  -- the app builds already installed never call
                                  -- PUT /flocks/:id/read, so counting cursor-0
                                  -- rows put every historical flock message on
                                  -- the icon badge of exactly the clients that
                                  -- can never clear it (code review,
                                  -- 2026-09-01). One real read arms the count
                                  -- for good; until then the DM half still
                                  -- carries the badge, as it always did.
                                  AND fm.last_read_message_id > 0
            WHERE m.id > COALESCE(fm.last_read_message_id, 0)
              AND m.sender_id IS NOT NULL
              AND m.sender_id != $1
              AND m.is_hidden IS NOT TRUE
              AND m.sender_deleted_at IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM user_blocks b
                 WHERE (b.blocker_id = $1 AND b.blocked_id = m.sender_id)
                    OR (b.blocker_id = m.sender_id AND b.blocked_id = $1)
              )
              AND NOT EXISTS (
                SELECT 1 FROM users su WHERE su.id = m.sender_id AND su.is_banned IS TRUE
              ))
       )::int AS n`,
      [userId]
    );
    const n = r.rows.length ? Number(r.rows[0].n) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch (err) {
    return null;
  }
}

// Every push in the app comes through here.
async function deliver(userId, title, body, data, opts = {}) {
  const type = data && data.type ? String(data.type) : '';
  if (type === 'safety_alert') return deliverSos('alarm', userId, title, body, data, opts);
  if (type === 'safety_alert_cancelled') return deliverSos('clear', userId, title, body, data, opts);
  return deliverOnce(userId, title, body, data, opts);
}

// The send itself is deliverOnce's, unchanged; the caller is released on the same
// deadline as every other push.
async function deliverSos(kind, userId, title, body, data, opts = {}) {
  const slot = holdSosSlot(kind, userId, title, body, data, opts.correctionFor || null);
  let result;
  try {
    result = await deliverOnce(userId, title, body, data,
      { ...opts, onAccepted: slot.accepted, onUncertain: slot.uncertain });
  } catch (err) {
    slot.answered();
    throw err;
  }
  if (result && !result.skipped && Array.isArray(opts.onlyIds)) slot.owed(opts.onlyIds);
  if (result && result.settled && typeof result.settled.then === 'function') {
    result.settled.then(() => slot.answered(), () => slot.answered());
  } else {
    slot.answered();
  }
  return result;
}

async function deliverOnce(userId, title, body, data, opts = {}) {
  const type = data && data.type ? String(data.type) : '';
  if (type === 'crowd_alert' && (await crowdAlertOptedOut(userId))) {
    return skip(userId, data, OUTCOME.OPTED_OUT);
  }
  const visibility = await checkVisibility(userId, data);
  if (!visibility.allowed) {
    if (!visibility.uncheckable) return skip(userId, data, OUTCOME.NOT_VISIBLE);
    // Still not sent: an unanswerable check fails closed.
    let queued = false;
    if (!opts.fromOutbox && UNCHECKABLE_RETRIED.has(type)) {
      queued = await enqueue(
        userId, title, body, data, 'retry',
        new Date(Date.now() + 60 * 1000), new Date(Date.now() + RETRY_TTL_MS),
        Array.isArray(opts.onlyIds) ? opts.onlyIds : null
      );
    }
    const out = skip(userId, data, OUTCOME.UNCHECKABLE);
    return queued ? { ...out, queued: true } : out;
  }

  // A release that passes here has started, and goes on.
  if (opts.fromOutbox && (type === 'safety_alert' || type === 'safety_alert_cancelled')) {
    const deadline = await sosDeadline(userId, data);
    if (deadline !== null && Date.now() >= deadline) return skip(userId, data, OUTCOME.EXPIRED);
  }
  // The sweep deletes a row this refuses.
  if (type === 'safety_alert' && (await alarmStoodDown(data))) {
    return skip(userId, data, OUTCOME.WITHDRAWN);
  }
  // Rule 3: no all-clear is laid over a newer alarm, whether it is the
  // stand-down's own, a released retry, or rule 4 sending it again.
  if (type === 'safety_alert_cancelled' && (await newerAlarmReached(userId, data))) {
    return skip(userId, data, OUTCOME.SUPERSEDED);
  }

  if (!RINGS_THROUGH_THE_NIGHT.has(type)) {
    const zone = await recipientZone(userId);
    const hour = localHourIn(zone);
    if (isQuietHour(hour)) {
      if (DROPPED_IN_QUIET_HOURS.has(type)) {
        return skip(userId, data, OUTCOME.QUIET_DROPPED, { quiet: true });
      }
      if (!opts.fromOutbox) {
        const releaseAt = quietWindowEnd(zone) || new Date(Date.now() + 60 * 60 * 1000);
        const held = await enqueue(
          userId, title, body, data, 'quiet',
          releaseAt, new Date(Date.now() + QUIET_TTL_MS)
        );
        // Could not persist the hold.
        if (held) return skip(userId, data, OUTCOME.QUIET_HELD, { quiet: true });
      } else {
        // Released early, the window moved under it (a DST shift), or a RETRY row crossed
        // into the night.
        return { skipped: true, reason: OUTCOME.QUIET_HELD, requeue: true, releaseAt: quietWindowEnd(zone) || null };
      }
    }
  }

  // The app icon badge, computed here because here is where every push in the app
  // converges.
  const badge = await unreadBadge(userId);
  const deviceData = forDevice(data);
  const payload = badge === null ? deviceData : { ...deviceData, badge };

  const skipTokens = opts.io ? attentiveTokens(opts.io, userId) : null;
  // A queued row names the devices it is still owed to; everything else goes
  // to every device, as it always did.
  const sendOpts = Array.isArray(opts.onlyIds) ? { skipTokens, onlyIds: opts.onlyIds } : { skipTokens };
  // An SOS push records, as it happens, each device taking a copy and each
  // send that may or may not have arrived (rule 4).
  if (typeof opts.onAccepted === 'function') sendOpts.onAccepted = opts.onAccepted;
  if (typeof opts.onUncertain === 'function') sendOpts.onUncertain = opts.onUncertain;
  const result = await firebaseService.sendPushToUser(userId, title, body, payload, sendOpts);

  // A send still out at the deadline (services/firebaseService.js) may yet land.
  if (result && result.settled && typeof result.settled.then === 'function') {
    const settled = result.settled.then(async (final) => {
      try {
        await afterSend(userId, title, body, data, type, opts, final);
      } catch (err) {
        console.error('[Push] late delivery bookkeeping failed:', err.message);
      }
      return final;
    });
    settled.catch((err) => console.error('[Push] late delivery bookkeeping failed:', err.message));
    return { ...result, settled };
  }
  await afterSend(userId, title, body, data, type, opts, result);
  return result;
}

function retryTargets(tally, sent) {
  if (tally && Array.isArray(tally.retryIds)) return tally.retryIds.length ? tally.retryIds : undefined;
  return sent === 0 ? null : undefined;
}

// What follows a send, once its answer is final: the liveness stamp, the
// retry, and the one ledger row.
async function afterSend(userId, title, body, data, type, opts, tally) {
  const sent = Number(tally && tally.sent) || 0;
  const failed = Number(tally && tally.failed) || 0;
  const attendedOnly = sent === 0 && failed === 0 && (Number(tally && tally.attended) || 0) > 0;

  if (sent > 0 && failed === 0) touchDeviceTokens(userId);

  if (failed > 0 && !opts.fromOutbox && !OWN_RETRY.has(type) && !NEVER_RETRIED.has(type)) {
    // Something answered with an error.
    const targets = retryTargets(tally, sent);
    const withdrawnAlarm = targets !== undefined && type === 'safety_alert' && (await alarmStoodDown(data));
    if (targets !== undefined && !withdrawnAlarm) {
      // One queued copy of an SOS push per device.
      if (Array.isArray(targets) && (type === 'safety_alert' || type === 'safety_alert_cancelled')) {
        await forgetQueuedSosCopies(userId, data, targets)
          .catch((err) => console.error('[Push] could not drop a queued SOS copy:', err.message));
      }
      await enqueue(
        userId, title, body, data, 'retry',
        new Date(Date.now() + 60 * 1000), new Date(Date.now() + RETRY_TTL_MS),
        targets
      );
    }
  }

  const outcome = sent > 0 ? OUTCOME.DELIVERED : failed > 0 ? OUTCOME.FAILED : attendedOnly ? OUTCOME.ONLINE : OUTCOME.NO_DEVICE;
  record(userId, data, outcome, {
    sent,
    failed,
  });
  // Not for a retry aimed at named devices.
  if (outcome === OUTCOME.NO_DEVICE && !Array.isArray(opts.onlyIds)) emailInstead(userId, data);
}

// No device at all is the one outcome where nothing can ever ring, however many times it
// is retried.
function emailInstead(userId, data) {
  try {
    // Required here, not at the top. emailService pages its own alarms
    // through opsAlert, which sends pushes through this file, and it requires
    // that lazily too: neither file ever needs the other at load time.
    // eslint-disable-next-line global-require
    const noDeviceEmail = require('./noDeviceEmail');
    if (!noDeviceEmail.KINDS.has(typeOf(data))) return;
    noDeviceEmail.emailInsteadOfPush(userId, data)
      .catch((err) => console.error('[Push] the email in place of a push failed:', err && err.message));
  } catch (err) {
    console.error('[Push] the email in place of a push failed:', err && err.message);
  }
}

function forgetOutboxRow(id) {
  fireAndForget('DELETE FROM push_outbox WHERE id = $1', [id], 'outbox cleanup');
}

// Narrow a row to the devices still owed it.
async function narrowOwed(id, deviceIds) {
  try {
    await pool.query('UPDATE push_outbox SET token_ids = $2::int[] WHERE id = $1', [id, deviceIds]);
    return true;
  } catch (err) {
    console.error('[Push] outbox narrow failed, dropping the row:', err.message);
    forgetOutboxRow(id);
    return false;
  }
}

function parkUntilSettled(row, settled) {
  fireAndForget(
    `UPDATE push_outbox SET next_attempt_at = GREATEST(next_attempt_at, NOW() + INTERVAL '5 minutes') WHERE id = $1`,
    [row.id],
    'outbox park'
  );
  settled
    .then(async (final) => {
      const sent = Number(final && final.sent) || 0;
      const failed = Number(final && final.failed) || 0;
      const owed = final && Array.isArray(final.retryIds) ? final.retryIds : [];
      const lastTry = row.attempts >= RETRY_MAX_ATTEMPTS;
      if (sent > 0 && owed.length > 0 && !lastTry) {
        await narrowOwed(row.id, owed);
        return;
      }
      if (sent > 0 || failed === 0 || lastTry) forgetOutboxRow(row.id);
    })
    .catch((err) => console.error('[Push] outbox settle failed:', err.message));
}

// The sweep. Claims due rows with FOR UPDATE SKIP LOCKED so a second Railway
// instance running the same sweep at the same second takes a different set,
// and advances next_attempt_at inside the claim so a crash between the claim
// and the send costs a delay rather than a duplicate.
async function sweepPushOutbox() {
  if (disabled()) return 0;

  let rows;
  try {
    const claimed = await pool.query(
      `WITH due AS (
         SELECT id FROM push_outbox
          WHERE next_attempt_at <= NOW()
          ORDER BY next_attempt_at
          LIMIT ${OUTBOX_BATCH}
          FOR UPDATE SKIP LOCKED
       )
       UPDATE push_outbox o
          SET attempts = o.attempts + 1,
              next_attempt_at = NOW() + CASE
                WHEN o.reason = 'quiet' THEN INTERVAL '30 minutes'
                ELSE INTERVAL '1 minute' * POWER(2, LEAST(o.attempts, 4))
              END
         FROM due
        WHERE o.id = due.id
    RETURNING o.id, o.user_id, o.reason, o.title, o.body, o.data, o.attempts, o.expires_at, o.token_ids`
    );
    rows = claimed.rows || [];
  } catch (err) {
    console.error('[Push] outbox claim failed:', err.message);
    return 0;
  }

  if (rows.length === 0) {
    idleSweeps += 1;
    if (idleSweeps >= OUTBOX_IDLE_SWEEPS) stopOutboxSweep();
    return 0;
  }
  idleSweeps = 0;

  const drop = [];
  for (const row of rows) {
    const data = row.data && typeof row.data === 'object' ? row.data : {};
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      // Recorded rather than deleted in silence, because "how often do we give up" is one
      // of the two numbers this whole ledger exists to make answerable.
      record(row.user_id, data, OUTCOME.EXPIRED, { quiet: row.reason === 'quiet' });
      drop.push(row.id);
      continue;
    }

    let result = null;
    try {
      // A merged quiet row names only its newest message.
      const repaired = row.reason === 'quiet' && data.merged === true
        ? await repairMergedHold(row.user_id, data)
        : null;
      result = await deliver(
        row.user_id,
        repaired && repaired.title ? repaired.title : row.title,
        repaired ? repaired.body : row.body,
        repaired ? repaired.data : data,
        // A row that names its devices goes to those and no others.
        Array.isArray(row.token_ids) ? { fromOutbox: true, onlyIds: row.token_ids } : { fromOutbox: true }
      );
    } catch (err) {
      console.error('[Push] outbox delivery threw:', err.message);
    }

    const sent = Number(result && result.sent) || 0;
    const stillQuiet = Boolean(result && result.requeue);
    if (stillQuiet) {
      // The claim moved next_attempt_at by the row's own backoff.
      const at = result.releaseAt instanceof Date && !Number.isNaN(result.releaseAt.getTime()) ? result.releaseAt : null;
      if (at) {
        await pool.query(
          /* The driver sends parameters untyped, so the server makes that same deduction
             at run time: this statement could never reschedule a row. */
          `UPDATE push_outbox
              SET next_attempt_at = $2::timestamptz,
                  reason = 'quiet',
                  expires_at = GREATEST(expires_at, $2::timestamptz + INTERVAL '1 hour')
            WHERE id = $1`,
          [row.id, at]
        ).catch((err) => console.error('[Push] outbox reschedule failed:', err.message));
      }
      continue;
    }
    if (result && result.settled && typeof result.settled.then === 'function') {
      parkUntilSettled(row, result.settled);
      continue;
    }
    if (sent > 0) {
      // Any whose send failed for a reason a retry can fix is still owed it, and only
      // those: the row is narrowed to them and keeps the backoff the claim gave it.
      const owed = Array.isArray(result.retryIds) ? result.retryIds : [];
      if (owed.length > 0 && row.attempts < RETRY_MAX_ATTEMPTS) {
        await narrowOwed(row.id, owed);
        continue;
      }
      drop.push(row.id);
      continue;
    }
    // A row the recipient will never be allowed to see is finished.
    if (result && result.skipped && result.reason === OUTCOME.UNCHECKABLE) {
      // The claim already moved next_attempt_at by this row's own backoff, so continuing
      // schedules the retry rather than spinning.
      if (row.attempts >= RETRY_MAX_ATTEMPTS) drop.push(row.id);
      continue;
    }
    if (result && result.skipped) { drop.push(row.id); continue; } // never becomes visible
    // Nothing failed and nothing sent means the account has no registered
    // device any more. Retrying that produces the same nothing forever.
    const failed = Number(result && result.failed) || 0;
    if (result && failed === 0) { drop.push(row.id); continue; }
    if (row.attempts >= RETRY_MAX_ATTEMPTS) drop.push(row.id);
  }

  if (drop.length) {
    await pool
      .query('DELETE FROM push_outbox WHERE id = ANY($1)', [drop])
      .catch((err) => console.error('[Push] outbox cleanup failed:', err.message));
  }
  return rows.length;
}

// Housekeeping, called from the crowd-alert sweep (every 15 minutes) rather than from a
// timer of its own.
const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;
let lastMaintenance = 0;

async function sweepPushMaintenance(force = false) {
  const now = Date.now();
  if (!force && now - lastMaintenance < MAINTENANCE_INTERVAL_MS) return false;
  lastMaintenance = now;

  const step = async (sql, params) => {
    try {
      return await pool.query(sql, params);
    } catch (err) {
      console.warn('[Push] maintenance step failed:', err.message);
      return null;
    }
  };

  await step(
    `DELETE FROM push_sends WHERE created_at < NOW() - ($1::int * INTERVAL '1 day')`,
    [LEDGER_RETENTION_DAYS]
  );
  await step("DELETE FROM push_outbox WHERE expires_at < NOW() - INTERVAL '1 day'");
  await step("DELETE FROM push_debounce WHERE sent_at < NOW() - INTERVAL '1 hour'");
  await step(
    `DELETE FROM device_tokens
      WHERE COALESCE(updated_at, created_at) < NOW() - ($1::int * INTERVAL '1 day')`,
    [TOKEN_MAX_IDLE_DAYS]
  );
  return true;
}

// Returned rather than printed so a panel, a script or a one-off can all use the same
// numbers.
async function pushDeliveryStats(days = 7) {
  const window = Number.isFinite(days) && days > 0 ? Math.min(Math.floor(days), 90) : 7;
  const r = await pool.query(
    `SELECT push_type, outcome,
            COUNT(*)::int                        AS pushes,
            COALESCE(SUM(devices_sent), 0)::int  AS devices_sent,
            COALESCE(SUM(devices_failed), 0)::int AS devices_failed
       FROM push_sends
      WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')
      GROUP BY push_type, outcome
      ORDER BY pushes DESC`,
    [window]
  );
  const rows = r.rows || [];
  const totals = { attempts: 0, delivered: 0, devicesReached: 0, failed: 0, held: 0, suppressed: 0 };
  for (const row of rows) {
    totals.attempts += row.pushes;
    totals.devicesReached += row.devices_sent;
    if (row.outcome === OUTCOME.DELIVERED) totals.delivered += row.pushes;
    else if (row.outcome === OUTCOME.FAILED || row.outcome === OUTCOME.EXPIRED) totals.failed += row.pushes;
    else if (row.outcome === OUTCOME.QUIET_HELD) totals.held += row.pushes;
    else totals.suppressed += row.pushes;
  }
  return { days: window, totals, byTypeAndOutcome: rows };
}

// Nothing below does any database work when push is not configured — several
// suites assert that a push-triggering route touches no unscripted query.
function disabled() {
  return !firebaseService.isEnabled();
}

// The cross-instance half of the chat debounce.
async function claimDebounce(key) {
  try {
    const r = await pool.query(
      `INSERT INTO push_debounce (debounce_key, sent_at)
       VALUES ($1, NOW())
       ON CONFLICT (debounce_key) DO UPDATE
          SET sent_at = NOW()
        WHERE push_debounce.sent_at < NOW() - ($2::int * INTERVAL '1 millisecond')
       RETURNING debounce_key`,
      [key, DEBOUNCE_MS]
    );
    return r.rowCount === 1;
  } catch (err) {
    // Fail open. See the caller's comment: a duplicate notification is a small
    // cost, a lost one is the failure this whole change exists to remove.
    return true;
  }
}

function releaseDebounce(key) {
  fireAndForget('DELETE FROM push_debounce WHERE debounce_key = $1', [key], 'debounce release');
}

async function alreadyInFrontOfThem(io, userId) {
  if (!isUserOnline(io, userId)) return false;
  if (disabled()) return true; // nothing to send anyway; do not spend a query
  return everyDeviceAttended(io, userId);
}

// Send push only if the notification is not already in front of the user
async function pushIfOffline(io, userId, title, body, data = {}) {
  if (await alreadyInFrontOfThem(io, userId)) {
    if (disabled()) return { skipped: true, reason: 'online' };
    return skip(userId, data, OUTCOME.ONLINE);
  }
  if (disabled()) return { skipped: true, reason: 'disabled' };
  return deliver(userId, title, body, data, { io });
}

// Send push only if user is offline AND not debounced
async function pushIfOfflineDebounced(io, userId, title, body, data = {}) {
  if (await alreadyInFrontOfThem(io, userId)) {
    if (disabled()) return { skipped: true, reason: 'online' };
    return skip(userId, data, OUTCOME.ONLINE);
  }
  if (disabled()) return { skipped: true, reason: 'disabled' };

  const key = debounceKey(userId, data);
  const now = Date.now();
  const lastSent = lastPushSent.get(key);
  if (lastSent && now - lastSent < DEBOUNCE_MS) {
    return skip(userId, data, OUTCOME.DEBOUNCED);
  }

  lastPushSent.set(key, now);

  // The second layer, and the reason this one is durable.
  const claimed = await claimDebounce(key);
  if (!claimed) {
    lastPushSent.delete(key);
    return skip(userId, data, OUTCOME.DEBOUNCED);
  }

  const result = await deliver(userId, title, body, data, { io });
  const nothingSent = !result || result.skipped || (result.sent === 0 && !result.settled);
  if (nothingSent) {
    lastPushSent.delete(key);
    releaseDebounce(key);
  }
  return result;
}

// The icon badge is an ABSOLUTE number that only ever travelled on an alert push, so it
// moved when a notification arrived and at no other time.
async function pushBadgeSync(userId) {
  if (disabled()) return { skipped: true, reason: 'disabled' };
  const badge = await unreadBadge(userId);
  if (badge === null) return { skipped: true, reason: 'unreadable' };
  try {
    return await firebaseService.sendBadgeToUser(userId, badge);
  } catch (err) {
    console.error('[Push] badge sync failed:', err && err.message ? err.message : err);
    return { sent: 0, failed: 0 };
  }
}

async function pushAlways(userId, title, body, data = {}) {
  if (disabled()) return { skipped: true, reason: 'disabled' };
  return deliver(userId, title, body, data);
}

module.exports = {
  pushBadgeSync,
  unreadBadge,
  isUserOnline,
  pushIfOffline,
  pushIfOfflineDebounced,
  pushAlways,
  canNotify,
  debounceKey,
  // sweepPushOutbox releases retries and quiet-hours holds; sweepPushMaintenance ages out
  // dead device tokens and trims the ledger.
  sweepPushOutbox,
  sweepPushMaintenance,
  // "Did pushes go out this week, and did they land."
  pushDeliveryStats,
  // Quiet hours, exported as pure functions so the window and the release
  // arithmetic are testable without a clock, a zone or a database.
  isQuietHour,
  localHourIn,
  quietWindowEnd,
  QUIET_START_HOUR,
  QUIET_END_HOUR,
  RINGS_THROUGH_THE_NIGHT,
  DROPPED_IN_QUIET_HOURS,
  NEVER_RETRIED,
  // The presence fix: which devices a live socket actually speaks for.
  attentiveTokens,
  repairMergedHold,
  // Whose clock quiet hours read (migration 085), and the device's own zone
  // without the default standing in for it.
  recipientZone,
  reportedZone,
  everyDeviceAttended,
  OUTCOME,
  // routes/flocks.js holds `lastInvitePush`, an in-process Map keyed
  // `${user_id}|flock_invite` with the same 30 second window as this file's.
  claimDebounce,
  releaseDebounce,
  // services/crowdAlerts.js uses it to filter recipients before burning the
  // once-per-flock claim; deliver() above re-checks it at send time.
  wantsCrowdAlerts,
  isPushConfigured: () => !disabled(),
  // What the server keeps off a device (see AN SOS ALARM MUST NOT OUTLIVE ITS
  // ALL-CLEAR), exported so a test can hold the list to what is stripped.
  SERVER_ONLY_KEYS,
  // Rule 3, for the stand-down's socket event, which routes/safety.js sends
  // itself: nobody a newer alarm from the sender has reached is told "OK".
  newerSosAlarmReached: newerAlarmReached,
  // How many SOS slots are open. A test reads it to see the register drain.
  _openSosSlots: () => sosSlots.size,
  // What a restart forgets: the SOS alarms this process sent, so a test can
  // make rule 4 build the push it needs from Postgres.
  _forgetSosContent: () => sosAlarmCopies.clear(),
  // How long a check that could not read Postgres waits before each retry;
  // null restores SOS_RECHECK_DELAYS_MS.
  _setSosRecheckDelays: (delays) => {
    sosRecheckDelays = Array.isArray(delays) ? delays : SOS_RECHECK_DELAYS_MS;
  },
  // How many times one device is corrected to one push, and the alert window that count
  // and rule 5 both run on, so a test can hold it to the stand-down's.
  SOS_CORRECTIONS_PER_KEY,
  SOS_ALERT_WINDOW_MS,
  _resetDebounce: () => {
    lastPushSent.clear();
    sosSlots.clear();
    sosAlarmCopies.clear();
    sosCorrections.clear();
    lastMaintenance = 0;
    stopOutboxSweep();
  },
};
