// Who has Flock Pro, and what a free account gets. users.is_premium is the source of
// truth, and only routes/revenuecat.js writes it.
const pool = require('../config/database');
const { getUsedToday, nextUtcMidnightISO, PREMIUM_DAILY_LIMIT, FREE_DAILY_LIMIT } = require('./birdieUsage');
const { FREE_MONTHLY_FORECASTS, getUsedThisMonth } = require('./forecastUsage');

// THE FIRST WEEK IS NOT METERED. An account younger than this many days gets
// the forecast allowance and the Birdie daily cap that Pro gets, and nothing
// else Pro gets: crowd alerts read users.is_premium directly and stay Pro-only,
// is_premium is never written, and the Pro page never calls it Pro.
//
// WHO GETS IT (2026-09-24, after a review). Only an account whose
// email is verified (a password signup that clicked its link; Google and Apple
// accounts are verified at creation), and only once per identity: a new
// account whose address or Apple/Google identity already had a Flock account is
// created with users.grace_forfeited set (migration 076, routes/users.js
// forfeitGraceIfReturning). Without those two rules the week came back every
// time somebody deleted the account and signed up again, and a throwaway
// address that was never confirmed got it too.
const NEW_ACCOUNT_GRACE_DAYS = 7;

// A grace end from the database is only a grace end if it is a real date in the future.
function graceEndsAt(value) {
  if (value === null || value === undefined) return null;
  const t = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(t) || t <= Date.now()) return null;
  return new Date(t).toISOString();
}

const NO_GRACE = Object.freeze({ inGrace: false, graceEndsAt: null });

// Thrown by getEntitlements when the premium state could not be established.
// Carries its own status/code so routes/entitlements.js does not have to guess
// which failures are retryable, and so a real programming error still gets the
// 500 it deserves instead of being laundered into a friendly 503.
class EntitlementUnavailableError extends Error {
  constructor(reason) {
    super('Entitlement state could not be read');
    this.name = 'EntitlementUnavailableError';
    this.entitlementUnavailable = true;
    this.status = 503;
    this.code = 'ENTITLEMENT_UNAVAILABLE';
    this.reason = reason || 'lookup_failed';
  }
}

// It also means an unusable id never reaches Postgres: `WHERE id = 'abc'` is a
// 22P02 that would land in the catch below and read as "not a subscriber",
// which is fail-closed but indistinguishable from a real database outage.
function accountId(userId) {
  if (typeof userId !== 'number' && typeof userId !== 'string') return null;
  const n = Number(userId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// A boolean kill switch is ON only for the exact string "true".
const warnedFlags = new Set();
function warnOnce(key, message) {
  if (warnedFlags.has(key)) return false;
  warnedFlags.add(key);
  console.warn(message);
  return true;
}

// Most flags here default OFF, which is the safe direction for a gate that meters money.
function boolFlag(name, defaultValue = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  warnOnce(
    `flag:${name}`,
    `[entitlements] ${name}=${JSON.stringify(String(raw).slice(0, 32))} is not "true" or "false". Treating it as its default (${defaultValue ? 'ON' : 'OFF'}). This flag reads the exact strings "true" and "false" and nothing else.`
  );
  return defaultValue;
}

/**
 * The honest three-way answer about one account's Pro state, plus whether the account is
 * still in its unmetered first week.
 *
 * @returns {Promise<{premium: boolean, known: boolean, reason: string|null,
 *                    inGrace: boolean, graceEndsAt: string|null}>}
 *   known === false means the lookup did not happen or did not succeed. `premium`
 *   is false in that case, because a paid boundary must not open on a shrug —
 *   but a caller that can tell the user something better than "you have not
 *   paid" should branch on `known`, not on `premium`. An unknown state is never
 *   in grace either: grace is decided by the same row, and a failed read metes
 *   out neither the paid thing nor the free week.
 */
async function getPremiumState(userId) {
  const id = accountId(userId);
  if (id === null) return { premium: false, known: false, reason: 'identity', ...NO_GRACE };
  try {
    const r = await pool.query(
      `SELECT is_premium,
              CASE WHEN email_verified IS TRUE AND grace_forfeited IS NOT TRUE
                   THEN created_at::timestamptz + make_interval(hours => $2::int * 24)
              END AS grace_ends_at
         FROM users WHERE id = $1`,
      [id, NEW_ACCOUNT_GRACE_DAYS]
    );
    const rows = r && Array.isArray(r.rows) ? r.rows : [];
    // No row is a KNOWN answer: the account was deleted, and deleted accounts
    // are not subscribers. Only a failure to ask is unknown.
    if (rows.length === 0) return { premium: false, known: true, reason: 'no_such_user', ...NO_GRACE };
    const ends = graceEndsAt(rows[0].grace_ends_at);
    return { premium: rows[0].is_premium === true, known: true, reason: null, inGrace: ends !== null, graceEndsAt: ends };
  } catch (err) {
    // Never silent. The previous version of this function was a bare `catch {}`,
    // so a paid boundary could deny every subscriber in the fleet for as long as
    // one query was broken and nothing anywhere would say so.
    console.error(`Entitlement lookup failed for user ${id}:`, err?.message || err);
    return { premium: false, known: false, reason: 'lookup_failed', ...NO_GRACE };
  }
}

// Premium entitlement check. Fail-closed boolean: an id we cannot use and a
// lookup that throws both answer false, because this is read as "may this
// account have the paid thing".
//
// The two route consumers that used to derive a free-tier decision from this
// boolean — routes/ai.js (Birdie's daily meter) and routes/crowd.js
// (forecastAccess) — both branch on `known` now and answer a retryable 503 on
// an unknown state instead of metering, so a failed query no longer drops a
// paying subscriber to the free tier or pitches them the plan they already
// bought (__tests__/premiumKnownState.test.js pins both, and pins that the
// dormant paywall never runs the lookup at all). This function stays exported
// for boundaries where a fail-closed boolean is the whole question; anything
// user-facing wants the tri-state.
async function isPremium(userId) {
  return (await getPremiumState(userId)).premium;
}

// THE REVIEW ACCOUNT. The switch is global, and the build that first sells Pro
// has to be reviewed while it is still off: App Review must find the
// subscription, buy it in sandbox and see what it lifts, but turning the wall on
// for that review would meter every live user on a build that cannot sell
// anything. PAYWALL_PREVIEW_USER_IDS (numeric account ids, comma separated,
// meant for the App Review demo account) turns the wall on for those accounts
// only, with every gate and meter applied to them exactly as it will be to
// everyone. A caller with no signed-in account (the public demo, web
// checkout's availability check) passes no id and gets the global answer.
//
// THE PUBLIC DEMO IS NOT METERED WHILE ONLY THE REVIEW LIST IS, AND THAT IS ON
// PURPOSE. routes/publicCrowd.js calls paywallEnabled() with no id, so with
// PAYWALL_ENABLED off and a review account listed, flockcorp.com's live demo
// still shows the full forecast and every crowd level. That is not a way
// round the wall: with the global switch off, every account except the listed
// ones is unmetered too, so the demo is showing exactly what signing up would
// give, and there is nothing to buy that the demo gives away. The list exists
// so App Review can meet the wall on its own account, not to meter the
// public; metering the anonymous demo for one review account would change
// the site for every visitor. The demo's gates switch on with PAYWALL_ENABLED,
// the moment accounts are metered.
function previewUserIds() {
  const raw = typeof process.env.PAYWALL_PREVIEW_USER_IDS === 'string' ? process.env.PAYWALL_PREVIEW_USER_IDS : '';
  return new Set(raw.split(',').map((s) => s.trim()).filter((s) => /^[1-9][0-9]{0,9}$/.test(s)));
}

// A WALL WITH NO DOOR IN IT. users.is_premium has exactly one writer in this
// repo, the RevenueCat webhook, and that route answers 503 to everything when
// REVENUECAT_WEBHOOK_SECRET is unset. So turning the paywall on without the
// secret meters every account down to the free tier and makes it impossible for
// any of them to ever leave it: the purchase succeeds in the App Store, the
// entitlement event is refused, and the customer has paid for nothing. The
// webhook secret is set in production and PAYWALL_ENABLED is off, which is the
// correct dormant state; they have to be turned on in the right ORDER, and this
// is the only place in the process that can notice they were not.
function paywallEnabled(userId) {
  const on = boolFlag('PAYWALL_ENABLED') || (userId != null && previewUserIds().has(String(userId)));
  // Ask the webhook route what it considers configured rather than reading the variable
  // raw.
  const secretConfigured = require('../routes/revenuecat').configuredSecret();
  if (on && !secretConfigured) {
    warnOnce(
      'preflight:paywall-no-grant-path',
      '[entitlements] The paywall is on (PAYWALL_ENABLED=true, or an account on PAYWALL_PREVIEW_USER_IDS) but REVENUECAT_WEBHOOK_SECRET is unset. routes/revenuecat.js refuses every event without it, and it is the only writer of users.is_premium, so every metered account stays on the free tier and NO purchase can lift it. Set the webhook secret before metering anyone.'
    );
  }
  // The webhook's other half. Without RevenueCat's API key it cannot re-read a
  // subscriber, so it writes from each event's type in ARRIVAL order (see
  // REPLAY AND ORDERING in routes/revenuecat.js): a retried or late event can
  // leave the wrong Pro state, and an App Store event cannot see a paid web
  // subscription, or the reverse.
  if (on && secretConfigured && !require('./proBilling').revenueCatApiConfigured()) {
    warnOnce(
      'preflight:paywall-no-subscriber-read',
      '[entitlements] The paywall is on but REVENUECAT_SECRET_API_KEY is unset. routes/revenuecat.js then writes users.is_premium from each event in arrival order, so a late or retried event can leave the wrong Pro state, and a store purchase cannot see a web one. Set the RevenueCat secret API key before metering anyone.'
    );
  }
  return on;
}

// { isPremium, paywallEnabled,
//   graceEndsAt,                              // ISO, or null when not in the free week
//   birdie:   { limit, used, remaining,       // per day
//               resetsAt },                   // ISO, or null while chirps are left
//   forecast: { limit, used, remaining } }    // per calendar month
//
// birdie.resetsAt is the UTC midnight that ends the day `used` was counted on,
// when that count resets, and it is sent only once the day is spent: the same
// time the 429 and the reply that spends the last chirp carry (routes/ai.js). The app arms the timer
// that opens Birdie's box from it, and a relaunch with the day spent reads
// only this snapshot, so without it the box stayed shut past the reset.
async function getEntitlements(userId) {
  const enabled = paywallEnabled(userId);
  const state = await getPremiumState(userId);
  if (!state.known) throw new EntitlementUnavailableError(state.reason);
  const premium = state.premium;
  const grace = enabled && !premium && state.inGrace === true ? state.graceEndsAt : null;
  const metered = enabled && !premium && grace === null;
  const birdieLimit = metered ? FREE_DAILY_LIMIT : PREMIUM_DAILY_LIMIT;
  // One instant for the count and the reset.
  const nowMs = Date.now();
  const birdieUsed = getUsedToday(userId, nowMs);
  const birdieRemaining = Math.max(0, birdieLimit - birdieUsed);
  const forecastUsed = getUsedThisMonth(userId);
  return {
    isPremium: premium,
    paywallEnabled: enabled,
    graceEndsAt: grace,
    birdie: {
      limit: birdieLimit,
      used: birdieUsed,
      remaining: birdieRemaining,
      resetsAt: birdieRemaining === 0 ? nextUtcMidnightISO(nowMs) : null,
    },
    forecast: {
      limit: metered ? FREE_MONTHLY_FORECASTS : null,
      used: forecastUsed,
      remaining: metered ? Math.max(0, FREE_MONTHLY_FORECASTS - forecastUsed) : null,
    },
  };
}

module.exports = {
  isPremium,
  getPremiumState,
  paywallEnabled,
  getEntitlements,
  EntitlementUnavailableError,
  NEW_ACCOUNT_GRACE_DAYS,
  // Shared with services/venueEntitlements.js so both kill switches read their
  // env var the same way and warn about the same mis-spellings.
  boolFlag,
  warnOnce,
};
