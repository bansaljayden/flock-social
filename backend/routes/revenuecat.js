const express = require('express');
const crypto = require('crypto');
const pool = require('../config/database');
const proBilling = require('../services/proBilling');

const router = express.Router();

// A shared secret in the Authorization header, not a signature: whoever has it can send any event.
// Constant time, because this route has no rate limiter (retries must not be throttled).
function constantTimeEquals(presented, expected) {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Shorter reads as not set. Other files ask configuredSecret(), never the raw variable.
const MIN_SECRET_LENGTH = 16;

// Case-insensitive: the scheme name is not the secret.
const BEARER_PREFIX = /^Bearer[ \t]+/i;

const announced = new Set();
function announceOnce(key, message) {
  if (announced.has(key)) return;
  announced.add(key);
  console.error(message);
}

// Their dashboard holds `Bearer <secret>` and ours the bare secret. A prefix typed into ours is
// stripped, or every webhook would 401.
function configuredSecret() {
  const raw = process.env.REVENUECAT_WEBHOOK_SECRET;
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(BEARER_PREFIX, '').trim();
  if (!value) return null;
  if (value.length < MIN_SECRET_LENGTH) {
    announceOnce(
      `weak-secret:${value.length}`,
      `[RevenueCat] REVENUECAT_WEBHOOK_SECRET is ${value.length} characters. `
      + `This route has no rate limiter and is the only writer of users.is_premium, so a secret under `
      + `${MIN_SECRET_LENGTH} characters is treated as UNCONFIGURED and every webhook is refused with 503. `
      + `Set a long random value (openssl rand -hex 32).`
    );
    return null;
  }
  return value;
}

// Accepts the header with or without the scheme, both compared constant time.
function secretMatches(header, expected) {
  const presented = String(header == null ? '' : header).trim();
  if (constantTimeEquals(presented, expected)) return true;
  return constantTimeEquals(presented.replace(BEARER_PREFIX, ''), expected);
}

// Not one line per refusal, though.
const REFUSAL_LOG_INTERVAL_MS = 10 * 60 * 1000;
const REFUSAL_REASONS = {
  unconfigured: 'arrived while REVENUECAT_WEBHOOK_SECRET is unset, blank or too short (503)',
  no_header: 'carried no Authorization header (401)',
  mismatch: 'carried an Authorization value that did not match (401)',
};
// Fixed keys, set by this file and never by a request.
const refusalCounts = { unconfigured: 0, no_header: 0, mismatch: 0 };
let refusalsSince = null;
let refusalTimer = null;

function reportRefusals() {
  refusalTimer = null;
  const reasons = Object.keys(refusalCounts).filter((r) => refusalCounts[r] > 0);
  // The window closes, and the next refusal is reported at once.
  if (reasons.length === 0) return;
  const total = reasons.reduce((sum, r) => sum + refusalCounts[r], 0);
  console.error(
    `[RevenueCat] webhook refused ${total} ${total === 1 ? 'request' : 'requests'} since ${new Date(refusalsSince).toISOString()}: `
    + reasons.map((r) => `${refusalCounts[r]} ${REFUSAL_REASONS[r]}`).join('; ')
    + '. Nothing was written. If RevenueCat sent them, every purchase event is being refused and each is dropped '
    + 'after five retries: compare REVENUECAT_WEBHOOK_SECRET on this service with the Authorization value in the '
    + 'RevenueCat dashboard.'
  );
  for (const r of reasons) refusalCounts[r] = 0;
  refusalsSince = null;
  // Until then refusals are only counted.
  refusalTimer = setTimeout(reportRefusals, REFUSAL_LOG_INTERVAL_MS);
  refusalTimer.unref?.();
}

function noteRefusal(reason) {
  refusalCounts[reason] += 1;
  if (refusalsSince === null) refusalsSince = Date.now();
  if (!refusalTimer) reportRefusals();
}

// The identifier the client reads (frontend/src/services/purchases.js).
const PRO_ENTITLEMENT = process.env.REVENUECAT_ENTITLEMENT_ID || 'pro';

// Digits only: parseInt('4242junk') is 4242, a real account. Past int4 is a 400, because a 500 is
// retried.
const MAX_INT4 = 2147483647;
function userIdFrom(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value).trim();
  if (!/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= MAX_INT4 ? n : null;
}

// A purchase made before anybody signed in. Reached in production today, with the paywall still
// off.
const ANONYMOUS_ID_RE = /^\$RCAnonymousID:[A-Za-z0-9-]{1,64}$/;
function isAnonymousSubscriber(value) {
  return typeof value === 'string' && ANONYMOUS_ID_RE.test(value.trim());
}

// One request must not rewrite is_premium on thousands of rows.
const MAX_TRANSFER_IDS = 50;

// How many accounts one TRANSFER may re-read, whatever it names.
const MAX_TRANSFER_REREADS = 5;

// The ids among `ids` that are Flock accounts, in the order given.
async function flockAccounts(ids) {
  if (ids.length === 0) return [];
  const { rows } = await pool.query('SELECT id FROM users WHERE id = ANY($1::int[])', [ids]);
  const known = new Set(rows.map((r) => Number(r.id)));
  return ids.filter((id) => known.has(id));
}

// Names entitlements, and none of them is Pro.
function isForeignEntitlement(event) {
  const ids = Array.isArray(event.entitlement_ids)
    ? event.entitlement_ids
    : (event.entitlement_id ? [event.entitlement_id] : []);
  if (ids.length === 0) return false;
  return !ids.includes(PRO_ENTITLEMENT);
}

// An event type that is not here does nothing.
const PREMIUM_BY_EVENT = new Map([
  ['INITIAL_PURCHASE', true],
  ['RENEWAL', true],
  ['UNCANCELLATION', true],
  ['PRODUCT_CHANGE', true],
  ['EXPIRATION', false],
  ['SUBSCRIPTION_PAUSED', false],
]);

// Events arrive twice and out of order. With REVENUECAT_SECRET_API_KEY an event only prompts a read
// of the current state; without it the event's own type is written, which a late one can get wrong.

// Said in the log, because a key lost in a rotation breaks nothing visible.
function announceBodyTrust(type, ids) {
  announceOnce(
    'body-trust',
    `[RevenueCat] REVENUECAT_SECRET_API_KEY is not set or too short to be a key, so this ${String(type || 'event').slice(0, 40)} for [${ids}] `
    + 'and every event after it is applied from what the event says, with no RevenueCat re-read. The webhook secret '
    + 'is then the only check on users.is_premium, and late or retried events apply in arrival order. Set the '
    + 'RevenueCat secret API key. Said once per process.'
  );
}

// The client calls Purchases.logIn(userId), so app_user_id is our own user id.
router.post('/webhook', async (req, res) => {
  try {
    // Closed until a real secret exists, or anybody who found the URL could set users.is_premium.
    const expected = configuredSecret();
    if (!expected) {
      noteRefusal('unconfigured');
      return res.status(503).json({ error: 'Webhook not configured' });
    }
    if (!secretMatches(req.headers.authorization, expected)) {
      // Which kind of miss, and nothing about what was presented.
      noteRefusal(String(req.headers.authorization ?? '').trim() ? 'mismatch' : 'no_header');
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const event = req.body?.event || {};
    // So an array or an object cannot match by coercion.
    const type = typeof event.type === 'string' ? event.type : null;

    // Otherwise buying any other product would grant Pro, and its expiry would take Pro from a
    // paying subscriber.
    if (isForeignEntitlement(event)) {
      return res.json({ ok: true, ignored: 'entitlement' });
    }

    if (type === 'TEST') {
      return res.json({ ok: true, ignored: 'test' });
    }

    // Moves an entitlement between accounts, as a restore on a new login does.
    if (type === 'TRANSFER') {
      const oversized = (arr) => Array.isArray(arr) && arr.length > MAX_TRANSFER_IDS;
      if (oversized(event.transferred_from) || oversized(event.transferred_to)) {
        console.error(`[RevenueCat] TRANSFER naming more than ${MAX_TRANSFER_IDS} app_user_ids, refused`);
        return res.status(400).json({ error: 'Too many app_user_ids in transfer' });
      }
      const ids = (arr) => (Array.isArray(arr) ? arr : [])
        .map(userIdFrom)
        .filter((n) => n !== null);
      const from = ids(event.transferred_from);
      const to = ids(event.transferred_to);

      // Re-read every Flock account on both sides.
      if (proBilling.revenueCatApiConfigured()) {
        const named = [...new Set([...from, ...to])];
        const accounts = await flockAccounts(named);
        if (accounts.length > MAX_TRANSFER_REREADS) {
          console.error(`[RevenueCat] TRANSFER naming ${accounts.length} Flock accounts, more than the ${MAX_TRANSFER_REREADS} one transfer may re-read, refused`);
          return res.status(400).json({ error: 'Too many accounts in transfer' });
        }
        if (accounts.length === 0) return res.json({ ok: true, ignored: 'no_such_account' });
        // One after another, so a transfer holds one database connection at most.
        for (const id of accounts) {
          await syncFresh(id);
        }
        const skipped = named.length - accounts.length;
        console.log(`[RevenueCat] TRANSFER re-read [${accounts}]${skipped ? `, skipped ${skipped} id(s) with no Flock account` : ''}`);
        return res.json({ ok: true, source: 'subscriber' });
      }

      // From here the transfer is taken at its word.
      announceBodyTrust(type, [...new Set([...from, ...to])]);

      // Only the allowlisted accounts move, or a free TestFlight purchase restored elsewhere would
      // become real Pro.
      const sandbox = event.environment === 'SANDBOX';
      const moves = (id) => !sandbox || proBilling.sandboxAllowed(id);
      const giving = from.filter(moves);
      const getting = to.filter(moves);
      if (sandbox && giving.length === 0 && getting.length === 0) {
        return res.json({ ok: true, ignored: 'sandbox' });
      }

      // An id on both sides keeps it: overlap is ordinary. Revoking first would show a subscriber
      // the upgrade sheet in between.
      const receiving = new Set(getting);
      const revoking = giving.filter((id) => !receiving.has(id));

      // One statement, so a failure cannot leave neither account with Pro. The two sets never
      // overlap.
      if (revoking.length && getting.length) {
        await pool.query(
          `WITH revoked AS (
             UPDATE users SET is_premium = false
              WHERE id = ANY($1::int[]) AND is_premium IS DISTINCT FROM false
              RETURNING id
           )
           UPDATE users SET is_premium = true
            WHERE id = ANY($2::int[]) AND is_premium IS DISTINCT FROM true`,
          [revoking, getting]
        );
      } else if (revoking.length) {
        await pool.query(
          'UPDATE users SET is_premium = false WHERE id = ANY($1::int[]) AND is_premium IS DISTINCT FROM false',
          [revoking]
        );
      } else if (getting.length) {
        await pool.query(
          'UPDATE users SET is_premium = true WHERE id = ANY($1::int[]) AND is_premium IS DISTINCT FROM true',
          [getting]
        );
      }
      console.log(`[RevenueCat] TRANSFER from [${revoking}] to [${getting}]${sandbox ? ' (sandbox, allowlisted accounts only)' : ''}`);
      return res.json({ ok: true });
    }

    // Before userIdFrom, because this is a shape we recognise.
    if (isAnonymousSubscriber(event.app_user_id)) {
      console.warn(`[RevenueCat] ${String(type || 'event').slice(0, 40)} for an anonymous subscriber — no Flock account to apply it to, ignoring`);
      return res.json({ ok: true, ignored: 'anonymous' });
    }

    const appUserId = userIdFrom(event.app_user_id);
    if (!appUserId) return res.status(400).json({ error: 'Missing app_user_id' });

    // Ask, do not infer, once there are two stores.
    if (proBilling.revenueCatApiConfigured()) {
      // An account deleted while its subscription ran on still gets that subscription's EXPIRATION.
      const exists = await pool.query('SELECT 1 FROM users WHERE id = $1', [appUserId]);
      if (!exists.rows || exists.rows.length === 0) return res.json({ ok: true, ignored: 'no_such_account' });
      await syncFresh(appUserId);
      return res.json({ ok: true, source: 'subscriber' });
    }

    // From here the event is taken at its word.
    announceBodyTrust(type, [appUserId]);

    if (event.environment === 'SANDBOX' && !proBilling.sandboxAllowed(appUserId)) {
      return res.json({ ok: true, ignored: 'sandbox' });
    }

    // No default. A type this table has never heard of writes nothing.
    let premium = PREMIUM_BY_EVENT.has(type) ? PREMIUM_BY_EVENT.get(type) : null;
    // How a REFUND arrives; no EXPIRATION follows.
    if (type === 'CANCELLATION' && event.cancel_reason === 'CUSTOMER_SUPPORT') premium = false;

    if (premium !== null) {
      // A 500 triggers their retry queue.
      await pool.query(
        'UPDATE users SET is_premium = $1 WHERE id = $2 AND is_premium IS DISTINCT FROM $1',
        [premium, appUserId]
      );
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('RevenueCat webhook error:', err?.message || err);
    res.status(500).json({ error: 'Webhook failed' });
  }
});

module.exports = router;

// Holds a lock per account while it asks RevenueCat: a slow read from before a refund could
// otherwise commit last and leave the account Pro.
const PREMIUM_SYNC_LOCK_NAMESPACE = 81431;

async function syncPremiumFromRevenueCat(userId) {
  const id = userIdFrom(userId);
  if (!id) throw new Error('syncPremiumFromRevenueCat needs a Flock user id');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [PREMIUM_SYNC_LOCK_NAMESPACE, id]);
    const active = await proBilling.fetchProActive(id);
    await client.query(
      'UPDATE users SET is_premium = $1 WHERE id = $2 AND is_premium IS DISTINCT FROM $1',
      [active, id]
    );
    await client.query('COMMIT');
    return active;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
module.exports.syncPremiumFromRevenueCat = syncPremiumFromRevenueCat;

// One read runs and one waits, shared by whoever arrives meanwhile, so a burst cannot hold every
// database connection. A failed read is a 500 to each, and RevenueCat retries.
const syncQueues = new Map();
const settle = () => {};
function syncFresh(userId) {
  let queue = syncQueues.get(userId);
  if (queue && queue.waiting) return queue.waiting;
  if (!queue) {
    queue = { tail: null, waiting: null };
    syncQueues.set(userId, queue);
  }
  const before = queue.tail;
  const read = (before ? before.then(settle, settle) : Promise.resolve())
    .then(() => {
      // Started: anybody who asks from now on needs the read after this one.
      if (queue.waiting === read) queue.waiting = null;
      return syncPremiumFromRevenueCat(userId);
    })
    .finally(() => { if (queue.tail === read) syncQueues.delete(userId); });
  queue.tail = read;
  if (before) queue.waiting = read;
  return read;
}
module.exports.syncFresh = syncFresh;

// One view of "configured", shared rather than duplicated.
module.exports.configuredSecret = configuredSecret;

module.exports.__testing = {
  MAX_TRANSFER_REREADS,
  REFUSAL_LOG_INTERVAL_MS,
  noteRefusal,
  resetRefusals() {
    if (refusalTimer) clearTimeout(refusalTimer);
    refusalTimer = null;
    refusalsSince = null;
    for (const r of Object.keys(refusalCounts)) refusalCounts[r] = 0;
  },
};

// Said at boot, before any event can arrive.
if (process.env.NODE_ENV === 'production' && configuredSecret() && !proBilling.revenueCatApiConfigured()) {
  console.error(
    '[RevenueCat] REVENUECAT_SECRET_API_KEY is not set or too short to be a key, so POST /api/revenuecat/webhook writes users.is_premium '
    + 'from what each event says, with no RevenueCat re-read. Whoever holds REVENUECAT_WEBHOOK_SECRET can then grant '
    + 'or revoke Pro on any account, and late or retried events apply in arrival order. Set the RevenueCat secret '
    + 'API key on this service.'
  );
}
