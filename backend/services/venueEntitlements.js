// venue_subscriptions.expires_at carries the end date (NULL means there is no
// end date, said out loud rather than assumed) and resolveGrantedTier below
// applies it on every read. There is still no periodic job and there should not
// be one: a sweep is a promise to revoke soon, and "soon" is exactly the window
// in which an expired comp is still being served.
const pool = require('../config/database');
const { boolFlag, warnOnce } = require('./entitlements');

// Reads go through rankOf, never a bare index.
const TIER_ORDER = Object.assign(Object.create(null), { free: 0, premium: 1, pro: 2 });

function rankOf(tier) {
  return typeof tier === 'string' && Object.prototype.hasOwnProperty.call(TIER_ORDER, tier)
    ? TIER_ORDER[tier]
    : null;
}

// Two plans, three stored values (VENUE-PRICING.md section 4). A venue has a
// free account or Roost. `premium` was a $35 plan that was retired before
// anything could sell it. It stays a value the tier columns may hold, so no
// migration rewrites venue_profiles.tier and a comp written with the old word
// keeps working, and it means Roost: every tier this file resolves is 'free'
// or ROOST_TIER, never 'premium'. So the gates, the dashboard, the advisor
// and the Monday digest each see two plans, and none of them has a third case
// to get wrong. An unknown value is free, exactly as rankOf treats it.
const ROOST_TIER = 'pro';

function planOf(tier) {
  const rank = rankOf(tier);
  return rank !== null && rank > 0 ? ROOST_TIER : 'free';
}

function venueBillingEnabled() {
  const on = boolFlag('VENUE_BILLING_ENABLED');
  if (on && !process.env.ADMIN_USER_IDS) {
    warnOnce(
      'preflight:venue-billing-no-grant-path',
      '[venueEntitlements] VENUE_BILLING_ENABLED=true but ADMIN_USER_IDS is unset, so no account holds role=admin and POST /api/admin/venues/:userId/tier is unreachable. That route is the ONLY writer of venue_profiles.tier, so every venue is now pinned to the free tier with no way to grant one. Set ADMIN_USER_IDS before enforcing tiers.'
    );
  }
  return on;
}

// The statuses that KEEP a tier.
const GRANT_LIVE_STATUSES = new Set(['active', 'trialing', 'past_due']);

// Roost has a price from this moment (Terms 9.6): the start of September 25,
// 2026, New York time, where both live markets are. A venue account created
// before it signed up under Terms that said nothing in the dashboard costs
// money and promised at least 30 days' notice at the account's email before
// any charge. So once enforcement is on, such a venue keeps everything it has
// today (every feature, as while enforcement is off) until ROOST_NOTICE_DAYS
// after that notice is emailed, and keeps it for as long as the notice has not
// gone out at all. services/roostNotice.js sends the notice and writes
// venue_roost_notices (migration 077); services/venueBilling.js never lets the
// first charge land before the date the notice named.
const ROOST_PRICED_FROM = '2026-09-25T04:00:00.000Z';
const ROOST_NOTICE_DAYS = 30;

// A row without those columns (a query that does not select them) is in no window, so
// nothing that reads a tier any other way is widened by this.
function noticeWindowOpen(row, now) {
  if (!row || row.roost_legacy !== true) return false;
  if (row.roost_notice_until === null || row.roost_notice_until === undefined) return true;
  const until = new Date(row.roost_notice_until).getTime();
  return !(until <= (typeof now === 'number' ? now : Date.now()));
}

// A grant belongs to one venue (migration 119). venue_subscriptions is keyed on
// the owner's account, and a claim can be re-pointed at another Google listing
// (PUT /api/venue-profile resets verified, and the new listing can be verified
// in turn). A plan bought, or a comp given, for venue A was then served to
// venue B, because nothing on the grant said which venue it was for. Now
// venue_subscriptions.google_place_id says, and a grant is dead for any claim
// that names another listing. Only rows from a query that selects both
// columns (grant_place_id and place_id) are judged: a read that does not
// select them is the old answer, never a wider one, and a grant bound to no
// listing (written before the column, or for a claim with none) binds nothing.
function grantForAnotherListing(row) {
  if (!row || !Object.prototype.hasOwnProperty.call(row, 'grant_place_id')
    || !Object.prototype.hasOwnProperty.call(row, 'place_id')) return false;
  const bound = row.grant_place_id;
  if (bound === null || bound === undefined) return false;
  return bound !== (row.place_id ?? null);
}

// A Stripe grant is judged on the claim as it is now. The writer keeps the
// cache at free while the claim is unverified (services/venueBilling.js
// SYNC_SQL), and nothing raised it when the claim was verified afterwards: a
// plan made by hand for a claim still waiting on verification, or for a claim
// that had not linked its listing yet, was billed and served nothing until the
// subscription's next event, which on the yearly plan is a year away. The
// other way round, a claim un-verified while its cancellation could not reach
// Stripe kept a cache of pro. So a Stripe grant is served exactly while the
// claim is verified, read with the grant. Only a row from a query that selects
// the claim's verified flag and both listings is judged this way (TIER_SQL,
// the Monday digest); any other read keeps the cache rule, never a wider one.
const hasOwn = (row, key) => Object.prototype.hasOwnProperty.call(row, key);
function stripeGrantJudgedNow(row) {
  return row.grant_source === 'stripe' && hasOwn(row, 'verified')
    && hasOwn(row, 'grant_place_id') && hasOwn(row, 'place_id');
}

function resolveGrantedTier(row, now) {
  // Unknown / null / garbage tier is free, never a bypass.
  const cached = rankOf(row?.tier) === null ? 'free' : row.tier;
  if (!row || row.grant_tier === null || row.grant_tier === undefined) return planOf(cached);
  if (!GRANT_LIVE_STATUSES.has(row.grant_status)) return 'free';
  if (grantForAnotherListing(row)) return 'free';
  if (row.expires_at !== null && row.expires_at !== undefined) {
    const endsAt = new Date(row.expires_at).getTime();
    // NaN from an unparseable date fails this test and revokes, which is the
    // direction a date nobody can read should fail in.
    if (!(endsAt > (typeof now === 'number' ? now : Date.now()))) return 'free';
  }
  const granted = rankOf(row.grant_tier) === null ? 'free' : row.grant_tier;
  if (stripeGrantJudgedNow(row)) return row.verified === true ? planOf(granted) : 'free';
  return planOf(rankOf(granted) <= rankOf(cached) ? granted : cached);
}

const TIER_SQL = 'SELECT vp.tier, vs.tier AS grant_tier, vs.status AS grant_status, vs.source AS grant_source, vs.granted_reason, vs.granted_at, vs.expires_at, (vp.created_at IS NULL OR vp.created_at < $2::timestamptz) AS roost_legacy, vn.charge_not_before AS roost_notice_until, vs.google_place_id AS grant_place_id, vp.google_place_id AS place_id, vs.current_period_end, vs.cancel_at, vs.trial_end, vp.verified FROM venue_profiles vp LEFT JOIN venue_subscriptions vs ON vs.user_id = vp.user_id LEFT JOIN venue_roost_notices vn ON vn.user_id = vp.user_id WHERE vp.user_id = $1';

// A date column as ISO, or null.
function isoOrNull(v) {
  if (v === null || v === undefined) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// The full entitlement, for the surfaces that have to SAY what a venue holds and until
// when (GET /api/venue-profile).
async function getVenueEntitlement(userId) {
  const r = await pool.query(TIER_SQL, [userId, ROOST_PRICED_FROM]);
  // venue_profiles.user_id is UNIQUE (migration 001) and venue_subscriptions is
  // keyed on user_id, so this join returns exactly one row or none — no ORDER BY
  // is needed to make it deterministic. A driver that answered with no `rows` at
  // all throws here rather than reading as a missing profile, which is the
  // fail-closed direction: requireVenueTier turns a throw into a refusal.
  const rows = r.rows;
  if (!Array.isArray(rows)) throw new Error('venue tier lookup returned no rows array');
  const row = rows[0];
  const enabled = venueBillingEnabled();
  const now = Date.now();
  // What the venue holds by grant alone. Checkout asks this, not `tier`: a
  // venue inside its notice window is served everything and must still be
  // able to buy the plan that keeps it after the window.
  const paidTier = enabled ? resolveGrantedTier(row, now) : 'pro';
  const inNoticeWindow = enabled && noticeWindowOpen(row, now);
  const tier = inNoticeWindow ? 'pro' : paidTier;
  const stripeGrant = row?.grant_source === 'stripe';
  const shownEnd = stripeGrant && GRANT_LIVE_STATUSES.has(row.grant_status)
    ? (row.cancel_at ?? row.current_period_end ?? row.expires_at ?? null)
    : (row?.expires_at ?? null);
  return {
    tier,
    paidTier,
    // True for a venue account created before Roost had a price.
    legacy: row?.roost_legacy === true,
    // While true, the venue keeps everything and nothing is charged.
    inNoticeWindow,
    noticeUntil: inNoticeWindow && row.roost_notice_until
      ? new Date(row.roost_notice_until).toISOString()
      : null,
    // Null unless a grant row exists, so a caller can tell "granted, with no end
    // date" from "no grant on file" instead of guessing from a null.
    hasGrant: !!(row && row.grant_tier !== null && row.grant_tier !== undefined),
    grantedTier: row?.grant_tier ?? null,
    source: row?.grant_source ?? null,
    reason: row?.granted_reason ?? null,
    grantedAt: row?.granted_at ?? null,
    expiresAt: shownEnd,
    trialEnd: stripeGrant ? isoOrNull(row.trial_end) : null,
    currentPeriodEnd: stripeGrant ? isoOrNull(row.current_period_end) : null,
    cancelAt: stripeGrant ? isoOrNull(row.cancel_at) : null,
    status: row?.grant_status ?? null,
    // True only when there IS an end date and it has passed. A permanent grant
    // is not expired and neither is a venue with no grant at all.
    expired: tier === 'free' && !!row?.expires_at && rankOf(row?.grant_tier) > 0 && !grantForAnotherListing(row),
    // True when the grant on file was bought or given for another listing
    // than the one the claim names now, which is why it is not served.
    forAnotherListing: grantForAnotherListing(row),
  };
}

async function getVenueTier(userId) {
  return (await getVenueEntitlement(userId)).tier;
}

// Express middleware: 403 {code: 'UPGRADE_REQUIRED'} below the minimum tier
// (same contract Birdie uses; the frontend api client forwards err.code).
function tierUnavailableRefusal() {
  return {
    error: 'Could not check your venue plan just now. Try again.',
    code: 'UPGRADE_REQUIRED',
    reason: 'ENTITLEMENT_UNAVAILABLE',
    retryable: true,
  };
}

function tierUpgradeRefusal(minTier) {
  return {
    error: 'This feature needs a venue plan upgrade.',
    code: 'UPGRADE_REQUIRED',
    requiredTier: minTier,
  };
}

function requireVenueTier(minTier) {
  const minRank = rankOf(minTier);
  // A typo in a call site would otherwise produce a gate that denies everyone
  // once billing is on and nobody notices until a paying venue complains.
  if (minRank === null) throw new Error(`requireVenueTier: unknown tier "${minTier}"`);

  return async (req, res, next) => {
    // Not inside the try, and neither is the allow path below. `return next()`
    // used to sit inside it, which put every downstream failure inside the scope
    // of a catch whose only sensible answer is "upgrade your plan". Measured
    // rather than assumed: express 4 wraps each layer in its own try and turns a
    // downstream synchronous throw into next(err), so this was latent and not a
    // live leak — a route handler that throws still reaches the error handler as
    // a 500, before and after this change. It is moved anyway because the catch
    // must own exactly one statement (the tier lookup) for its answer to be
    // truthful, and because the version where it owned more was one express
    // internals change away from rewriting a server bug as a sales pitch.
    if (!venueBillingEnabled()) return next();
    // Mounted after authenticate everywhere today; if that ever stops being
    // true the gate must not read `undefined.id` and 500 into an open door.
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    let rank;
    try {
      rank = rankOf(await getVenueTier(req.user.id));
    } catch (err) {
      console.error('Venue tier check error:', err);
      // Fail closed on a paid boundary, and say which kind of no this is.
      if (res.headersSent) return next(err);
      return res.status(403).json(tierUnavailableRefusal());
    }

    // Explicit null check: `null >= 0` is true in JS, so an unrecognised tier
    // would have walked through any gate whose minimum is 'free'.
    if (rank !== null && rank >= minRank) return next();
    return res.status(403).json(tierUpgradeRefusal(minTier));
  };
}

// The same decision, for a caller that cannot be the middleware. Two today,
// both in table monitoring: routes/sensors.js gates its table routes AFTER its
// own verified-owner check and puts `has_tables` on the upgrade refusal (so
// the dashboard can show the lock to a free venue that has tables without
// being sent any table data), and services/sensorTables.js asks it before a
// table alert. Neither may be a second copy of the rules, so this asks the
// same questions in the same order as requireVenueTier: billing off lets every
// venue through without a lookup, the lookup is getVenueTier, and a lookup
// that FAILS is the retryable refusal, never "not on the plan".
async function checkVenueTier(userId, minTier) {
  const minRank = rankOf(minTier);
  if (minRank === null) throw new Error(`checkVenueTier: unknown tier "${minTier}"`);
  if (!venueBillingEnabled()) return { ok: true };
  let rank;
  try {
    rank = rankOf(await getVenueTier(userId));
  } catch (err) {
    console.error('Venue tier check error:', err);
    return { ok: false, unavailable: true, body: tierUnavailableRefusal() };
  }
  if (rank !== null && rank >= minRank) return { ok: true };
  return { ok: false, unavailable: false, body: tierUpgradeRefusal(minTier) };
}

// GRANT_LIVE_STATUSES as a frozen array, for any query that has to make this decision in
// SQL and bind the same vocabulary as a text[] parameter rather than retype it.
const GRANT_LIVE_STATUS_LIST = Object.freeze([...GRANT_LIVE_STATUSES]);

module.exports = {
  requireVenueTier,
  checkVenueTier,
  getVenueTier,
  getVenueEntitlement,
  resolveGrantedTier,
  venueBillingEnabled,
  noticeWindowOpen,
  GRANT_LIVE_STATUS_LIST,
  ROOST_PRICED_FROM,
  ROOST_NOTICE_DAYS,
};
