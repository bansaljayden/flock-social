const express = require('express');
const crypto = require('crypto');
const pool = require('../config/database');
const proBilling = require('../services/proBilling');

const router = express.Router();

// RevenueCat authenticates with a static shared secret in an Authorization
// header. It is NOT a signature over the body, and nothing about the payload is
// verified: whoever holds the header value can send any event they like about
// any account they like. That single fact sets the shape of everything below.
//
//   * Body integrity is not a thing that exists to be checked. A "mutated body
//     with a valid signature" is not a distinct attack here, and neither is a
//     replayed request: an attacker who can replay one captured request already
//     holds the header it carried, and with the header they can forge a fresh
//     request instead. A nonce cache or a timestamp window would bound nothing
//     the secret does not already bound. See REPLAY AND ORDERING below for the
//     part that IS a real limit.
//
// Constant time, because /api/revenuecat is deliberately mounted with no rate
// limiter (webhook retries must never be throttled) and there is therefore
// nothing at all slowing down somebody timing this compare byte by byte.
function constantTimeEquals(presented, expected) {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// CROSS-FILE, and it needs someone to close it: services/entitlements.js
// paywallEnabled() warns when PAYWALL_ENABLED=true and the webhook secret is
// missing — the "wall with no door in it" preflight — but it tests
// `!process.env.REVENUECAT_WEBHOOK_SECRET`, raw. A blank or too-short value
// looks SET to that check and unconfigured to this one, so the preflight would
// stay quiet in exactly the case it exists to catch: metering every account
// while no purchase can lift any of them. That file is not this audit's to edit;
// the fix there is one line, calling this module's view of "configured" instead
// of its own.
const MIN_SECRET_LENGTH = 16;

// `Bearer` plus at least one space. Case-insensitive because the scheme name is
// not the secret and an operator typing `bearer` has not failed to authenticate.
const BEARER_PREFIX = /^Bearer[ \t]+/i;

const announced = new Set();
function announceOnce(key, message) {
  if (announced.has(key)) return;
  announced.add(key);
  console.error(message);
}

// A `Bearer ` prefix is stripped from the CONFIGURED value too. RevenueCat's
// dashboard field is free text and PAYWALL.md has the operator paste
// `Bearer <secret>` into it and the bare secret into Railway, minutes apart, by
// hand. Getting that pairing backwards or doubling it is the likeliest single
// mistake in the whole paywall flip, and its symptom is silent: purchases
// succeed in the App Store, every webhook 401s, and nobody who paid gets Pro.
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
  // Nothing new since the last line: the window closes, and the next refusal
  // is reported the moment it happens.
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
  // Refusals inside the next ten minutes are only counted, and this timer
  // reports them. Unref'd, so it never holds a process open.
  refusalTimer = setTimeout(reportRefusals, REFUSAL_LOG_INTERVAL_MS);
  refusalTimer.unref?.();
}

function noteRefusal(reason) {
  refusalCounts[reason] += 1;
  if (refusalsSince === null) refusalsSince = Date.now();
  if (!refusalTimer) reportRefusals();
}

// Which RevenueCat entitlement means "Flock Pro". Must match the identifier the
// client reads (frontend/src/services/purchases.js -> entitlements.active['pro']).
const PRO_ENTITLEMENT = process.env.REVENUECAT_ENTITLEMENT_ID || 'pro';

// users.id is SERIAL, i.e. int4. `parseInt` on its own says nothing about that
// range, so `{"app_user_id": "99999999999"}` reached `WHERE id = $2` as
// 99999999999 and came back a Postgres 22003 — a 500. RevenueCat treats a 5xx as
// a delivery failure and retries it, so a payload that can NEVER succeed is
// retried on their schedule until they give up, and the 500 sits in our logs
// looking like an outage. A caller-supplied id outside the column's range is a
// client error and has to be answered as one, the first time.
//
// Strict digits, too. `parseInt('4242junk')` is 4242, which means a mangled id
// silently resolved to a REAL user's row and flipped their is_premium. The one
// producer of this field is our own client calling Purchases.logIn(userId) with
// the numeric Flock user id, so a value that is not exactly digits is not an id
// we should be guessing at.
const MAX_INT4 = 2147483647;
function userIdFrom(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value).trim();
  if (!/^[0-9]+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= MAX_INT4 ? n : null;
}

// Live, not latent. REVENUECAT_WEBHOOK_SECRET is set in production, so the 503
// above does not answer first: RevenueCat's deliveries reach this branch today,
// with PAYWALL_ENABLED still off, and the first anonymous purchase it delivers
// is answered here rather than on the day the paywall is switched on.
const ANONYMOUS_ID_RE = /^\$RCAnonymousID:[A-Za-z0-9-]{1,64}$/;
function isAnonymousSubscriber(value) {
  return typeof value === 'string' && ANONYMOUS_ID_RE.test(value.trim());
}

// This is the only field on this route that reaches a query as a SET rather than
// as a single value, and it had no maximum of its own: the webhook parser in
// server.js is 256KB, so `transferred_to` could carry tens of thousands of ids
// and one request would rewrite is_premium on tens of thousands of rows. That
// ceiling is not this route's to own, and it moves whenever somebody tunes the
// parser for an unrelated reason.
const MAX_TRANSFER_IDS = 50;

// How many Flock accounts one TRANSFER may re-read from RevenueCat, which is a different
// question from how many ids it may name.
const MAX_TRANSFER_REREADS = 5;

// The ids among `ids` that are Flock accounts, in the order given.
async function flockAccounts(ids) {
  if (ids.length === 0) return [];
  const { rows } = await pool.query('SELECT id FROM users WHERE id = ANY($1::int[])', [ids]);
  const known = new Set(rows.map((r) => Number(r.id)));
  return ids.filter((id) => known.has(id));
}

// True when the event carries entitlement identifiers and none of them is the Pro
// entitlement.
function isForeignEntitlement(event) {
  const ids = Array.isArray(event.entitlement_ids)
    ? event.entitlement_ids
    : (event.entitlement_id ? [event.entitlement_id] : []);
  if (ids.length === 0) return false;
  return !ids.includes(PRO_ENTITLEMENT);
}

// The event mapping table Every event type RevenueCat sends is either in this table or it
// does nothing.
const PREMIUM_BY_EVENT = new Map([
  ['INITIAL_PURCHASE', true],
  ['RENEWAL', true],
  ['UNCANCELLATION', true],
  ['PRODUCT_CHANGE', true],
  ['EXPIRATION', false],
  ['SUBSCRIPTION_PAUSED', false],
]);

// IDEMPOTENCE, REPLAY AND ORDERING
//
// IDEMPOTENCE holds structurally, not defensively. RevenueCat redelivers on any
// non-200 (five times, at 5/10/20/40/80 minutes) and may redeliver anyway, so
// duplicates are normal traffic. Every write on this route is an ABSOLUTE
// assignment of a boolean — never a toggle, never a delta, never a read-modify-
// write — so applying the same event twice lands on exactly the state applying
// it once does. There is nothing to double. The `IS DISTINCT FROM` guard on the
// UPDATE makes that observable (a redelivery reports rowCount 0) and keeps a
// monthly RENEWAL storm from rewriting every subscriber's row to the value it
// already holds. It is `IS DISTINCT FROM` and not `<>` because is_premium is
// nullable — `<> true` skips a NULL row and would leave it unset for ever.
//
// REPLAY AND ORDERING. With REVENUECAT_SECRET_API_KEY set, which production
// has, order does not matter. Every event, TRANSFER included, is only a prompt
// to read the subscriber's whole state from RevenueCat and write THAT
// (syncPremiumFromRevenueCat, at the foot of this file). An INITIAL_PURCHASE
// whose delivery was retried for eighty minutes and lands after the EXPIRATION
// that superseded it writes "not premium", because that is what RevenueCat
// says now; a late EXPIRATION after a real RENEWAL writes "premium". A
// watermark column would add nothing on that path. Two re-reads racing each
// other are handled where the read happens.
//
// WITHOUT the key the handler falls back to writing from the event's type, and
// the fallback is applied in ARRIVAL order: users.is_premium is a bare boolean
// with no watermark, so a stale INITIAL_PURCHASE replayed after an EXPIRATION
// leaves the account premium until the next real event, and a late EXPIRATION
// after a RENEWAL drops a paying subscriber until the following month's
// renewal. That path is for a deployment that never configured the API key,
// and it is never taken quietly (WRITING FROM THE EVENT BODY, below). If the
// fallback ever has to carry real traffic, the fix is a per-account watermark:
// `users.premium_event_at TIMESTAMPTZ` written with is_premium, the UPDATE
// conditioned on `premium_event_at IS NULL OR premium_event_at < $3` from the
// event's own `event_timestamp_ms`, which RevenueCat supplies on every event.

// Which path an event takes is decided on every request by whether
// REVENUECAT_SECRET_API_KEY is configured. Without it the route stops asking
// RevenueCat and writes users.is_premium from what the event itself says: its
// type, its app_user_id, its environment, its transfer lists. The webhook
// secret is then the only thing between a caller and the column that decides
// who has paid, and late or retried events apply in arrival order. That switch
// used to happen with no log line at all. services/entitlements.js warns about
// it only while the paywall is on, and the webhook is live with the paywall
// off, so a key lost in a rotation would have gone unnoticed for as long as
// nothing visibly broke.
function announceBodyTrust(type, ids) {
  announceOnce(
    'body-trust',
    `[RevenueCat] REVENUECAT_SECRET_API_KEY is not set or too short to be a key, so this ${String(type || 'event').slice(0, 40)} for [${ids}] `
    + 'and every event after it is applied from what the event says, with no RevenueCat re-read. The webhook secret '
    + 'is then the only check on users.is_premium, and late or retried events apply in arrival order. Set the '
    + 'RevenueCat secret API key. Said once per process.'
  );
}

// RevenueCat webhook. Live in production: REVENUECAT_WEBHOOK_SECRET is set
// there, so this route accepts RevenueCat's events now, while the consumer
// paywall (PAYWALL_ENABLED) is still off. Flips users.is_premium on entitlement
// events. The client must call Purchases.logIn(userId) so RevenueCat's
// app_user_id IS our numeric user id.
router.post('/webhook', async (req, res) => {
  try {
    // Fail closed: absent, blank or too short are all "no boundary exists", and
    // this endpoint must accept nothing until one does — otherwise anyone who
    // found the URL could flip users.is_premium for any user id.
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
    // Narrowed to a string before anything compares or looks it up, so an array
    // or an object cannot reach a match by coercion.
    const type = typeof event.type === 'string' ? event.type : null;

    // Only the Pro entitlement moves users.is_premium (audit 2026-08-13). The
    // old handler flipped premium on ANY INITIAL_PURCHASE / RENEWAL and
    // revoked it on ANY EXPIRATION, so the first non-Pro product ever added to
    // the RevenueCat project (a consumable, a venue add-on, a cheaper tier)
    // would have granted Flock Pro for its price — and its expiration would
    // have revoked Pro from a paying subscriber.
    if (isForeignEntitlement(event)) {
      return res.json({ ok: true, ignored: 'entitlement' });
    }

    if (type === 'TEST') {
      return res.json({ ok: true, ignored: 'test' });
    }

    // TRANSFER moves an entitlement between accounts (a restore on a new login, or a
    // family/device handover).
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

      // Under the subscriber re-read, a transfer is a prompt to re-read every Flock
      // account on both sides.
      if (proBilling.revenueCatApiConfigured()) {
        const named = [...new Set([...from, ...to])];
        const accounts = await flockAccounts(named);
        if (accounts.length > MAX_TRANSFER_REREADS) {
          console.error(`[RevenueCat] TRANSFER naming ${accounts.length} Flock accounts, more than the ${MAX_TRANSFER_REREADS} one transfer may re-read, refused`);
          return res.status(400).json({ error: 'Too many accounts in transfer' });
        }
        if (accounts.length === 0) return res.json({ ok: true, ignored: 'no_such_account' });
        // One after another, each through the account's queue (syncFresh), so
        // a transfer holds at most one pooled connection at a time.
        for (const id of accounts) {
          await syncFresh(id);
        }
        const skipped = named.length - accounts.length;
        console.log(`[RevenueCat] TRANSFER re-read [${accounts}]${skipped ? `, skipped ${skipped} id(s) with no Flock account` : ''}`);
        return res.json({ ok: true, source: 'subscriber' });
      }

      // From here the transfer is taken at its word (WRITING FROM THE EVENT
      // BODY, above).
      announceBodyTrust(type, [...new Set([...from, ...to])]);

      // A SANDBOX TRANSFER MOVES NOTHING ANYBODY PAID FOR. TestFlight and App
      // Review restore purchases in Apple's sandbox, and RevenueCat reports that
      // as a TRANSFER like any other. This branch used to grant is_premium to
      // every transferred_to id before any sandbox rule was applied, so a free
      // sandbox purchase restored on a second login became production Pro on
      // that account. The rule INITIAL_PURCHASE gets below applies here too:
      // in the sandbox only the allowlisted accounts move, on either side. A
      // non-listed account cannot hold Pro from a sandbox purchase on this path,
      // so its Pro came from a real one and a sandbox transfer must not take it.
      const sandbox = event.environment === 'SANDBOX';
      const moves = (id) => !sandbox || proBilling.sandboxAllowed(id);
      const giving = from.filter(moves);
      const getting = to.filter(moves);
      if (sandbox && giving.length === 0 && getting.length === 0) {
        return res.json({ ok: true, ignored: 'sandbox' });
      }

      // An id on BOTH sides keeps its entitlement and is never revoked on the
      // way through. A subscriber's alias set is "every app_user_id this SDK has
      // been logged in as", so an overlap is ordinary rather than exotic. The
      // two statements below are separate and not in one transaction, so
      // revoking first and granting second left that account reading
      // is_premium = false in between — and every entitlement check in
      // services/entitlements.js is a fresh read with no cache, so a request
      // landing in that window showed a paying subscriber the upgrade sheet.
      const receiving = new Set(getting);
      const revoking = giving.filter((id) => !receiving.has(id));

      // Revoke and grant in ONE statement when both sides exist. They used to
      // be two autocommits, and the comment above only closed the
      // interleaving window (an id on both sides was never revoked). The
      // failure window stayed open: a revoke that committed followed by a
      // grant that threw left every transferred_from id non-premium and no
      // transferred_to id premium until RevenueCat's retry converged, and
      // services/entitlements.js reads the column fresh on every check, so a
      // paying subscriber saw the upgrade sheet in between. The two sets are
      // disjoint by construction (revoking = giving minus getting), which is what
      // lets one statement touch both without updating any row twice. A
      // one-sided transfer still issues only the statement it needs, so a
      // from-only or to-only event reads exactly as it did.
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

    // Checked before userIdFrom, because an anonymous id is a shape we RECOGNISE
    // rather than one we failed to parse. See isAnonymousSubscriber.
    if (isAnonymousSubscriber(event.app_user_id)) {
      console.warn(`[RevenueCat] ${String(type || 'event').slice(0, 40)} for an anonymous subscriber — no Flock account to apply it to, ignoring`);
      return res.json({ ok: true, ignored: 'anonymous' });
    }

    const appUserId = userIdFrom(event.app_user_id);
    if (!appUserId) return res.status(400).json({ error: 'Missing app_user_id' });

    // Ask, do not infer, once there are two stores.
    if (proBilling.revenueCatApiConfigured()) {
      // Only an account that exists is re-read, for the reason flockAccounts
      // gives. An event can name one that is gone: an account deleted while its
      // App Store subscription ran on still gets that subscription's
      // EXPIRATION. routes/stripeWebhook.js stops the same way.
      const exists = await pool.query('SELECT 1 FROM users WHERE id = $1', [appUserId]);
      if (!exists.rows || exists.rows.length === 0) return res.json({ ok: true, ignored: 'no_such_account' });
      await syncFresh(appUserId);
      return res.json({ ok: true, source: 'subscriber' });
    }

    // From here the event is taken at its word (WRITING FROM THE EVENT BODY,
    // above).
    announceBodyTrust(type, [appUserId]);

    if (event.environment === 'SANDBOX' && !proBilling.sandboxAllowed(appUserId)) {
      return res.json({ ok: true, ignored: 'sandbox' });
    }

    // No default. A type this table has never heard of writes nothing.
    let premium = PREMIUM_BY_EVENT.has(type) ? PREMIUM_BY_EVENT.get(type) : null;
    // A REFUND arrives as CANCELLATION with cancel_reason CUSTOMER_SUPPORT, and
    // RevenueCat removes the entitlement at once; no EXPIRATION follows.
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

// THE ONE WRITE THAT ASKS REVENUECAT. Used by the webhook above whenever the
// API key is configured (through syncFresh, below), by routes/stripeWebhook.js,
// and by routes/pro.js right after a web checkout so the buyer lands in the app
// already Pro.
//
// ONE SYNC PER ACCOUNT AT A TIME, AND THE LAST ONE READS LAST. Every caller
// writes an absolute is_premium, and two of them can overlap: Stripe's
// checkout.session.completed beside RevenueCat's own webhook for the same
// purchase, or a refund's event beside a retried renewal. Unserialised, a
// slow read taken before the refund could commit after a fast read taken
// after it and leave a refunded account Pro, with no later event left to
// correct it. (An earlier version read a "no" twice and never re-read a
// "yes", which narrowed the window in one direction and left it open in the
// one that gives Pro away.) So the read happens INSIDE a transaction that
// holds a per-account advisory lock: a second sync for the same account waits
// for the first to commit, then reads RevenueCat itself and writes that, so
// the last write is always the freshest read.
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

// ONE RE-READ PER ACCOUNT AT A TIME FROM THE WEBHOOK, AND NONE WAITING ON A
// CONNECTION. The webhook used to call syncPremiumFromRevenueCat directly, so
// every delivery for one account held one of the pool's twenty connections
// while it waited on the account lock behind the read already running. A burst
// of events for a single account, from a retry storm after an outage or from
// anyone holding the header, could take the whole pool, and every other
// route's queries then waited seconds or failed. routes/pro.js met the same
// hazard on POST /api/pro/sync and answered it with a per-account queue; this
// is that queue, for the webhook. At most one read runs and one waits, per
// account, and every delivery that arrives before the waiting one starts shares
// it. Each delivery is only a prompt to read the subscriber's current state
// (REPLAY AND ORDERING, above), and the shared read begins after all of them
// arrived, so a burst collapses into two reads and loses nothing. A failed read
// fails every delivery that shared it, each answers 500, and RevenueCat
// retries them. The advisory lock still orders these reads against the Stripe
// webhook's and routes/pro.js's.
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
// Exported so the other callers of syncPremiumFromRevenueCat can share this
// queue rather than keep their own: a webhook delivery and an in-app sync for
// the same account would then share one read.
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

// Said at boot, before any event can arrive (WRITING FROM THE EVENT BODY, above).
if (process.env.NODE_ENV === 'production' && configuredSecret() && !proBilling.revenueCatApiConfigured()) {
  console.error(
    '[RevenueCat] REVENUECAT_SECRET_API_KEY is not set or too short to be a key, so POST /api/revenuecat/webhook writes users.is_premium '
    + 'from what each event says, with no RevenueCat re-read. Whoever holds REVENUECAT_WEBHOOK_SECRET can then grant '
    + 'or revoke Pro on any account, and late or retried events apply in arrival order. Set the RevenueCat secret '
    + 'API key on this service.'
  );
}
