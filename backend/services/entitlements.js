// Who has Flock Pro, and what a free account gets. users.is_premium is the source of
// truth, and only routes/revenuecat.js writes it.
const pool = require('../config/database');
const { getUsedToday, nextUtcMidnightISO, PREMIUM_DAILY_LIMIT, FREE_DAILY_LIMIT } = require('./birdieUsage');
const { FREE_MONTHLY_FORECASTS, getUsedThisMonth } = require('./forecastUsage');

// The first week is not metered: an account younger than this gets Pro's forecast allowance and
// Birdie cap, and nothing else of Pro's. is_premium is never written, and crowd alerts stay Pro
// only.
// Only for a verified email (Google and Apple accounts are verified at creation), and once per
// identity: a returning address or Apple/Google identity is created with users.grace_forfeited set
// (migration 076, routes/users.js forfeitGraceIfReturning), so deleting the account does not bring
// the week back.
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
 * One account's Pro state, and whether it is still in its free first week.
 * @returns {Promise<{premium: boolean, known: boolean, reason: string|null, inGrace: boolean,
 * graceEndsAt: string|null}>}
 * known === false means the lookup failed. premium is then false, because a paid boundary must not
 * open on a failed read; a caller that can say something better than "you have not paid" branches
 * on known. An unknown state is never in grace.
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
    // Never silent: otherwise one broken query would deny every subscriber with nothing saying so.
    console.error(`Entitlement lookup failed for user ${id}:`, err?.message || err);
    return { premium: false, known: false, reason: 'lookup_failed', ...NO_GRACE };
  }
}

// Fail-closed: an id we cannot use and a lookup that throws both answer false. Anything a
// person sees should read the tri-state instead (`known`), so a failed query never shows a
// subscriber the plan they already bought.
async function isPremium(userId) {
  return (await getPremiumState(userId)).premium;
}

// PAYWALL_PREVIEW_USER_IDS (account ids, comma separated) turns the paywall on for those accounts
// only, so App Review can find, buy and use Pro while the global switch is off.
// A caller with no account (the public demo, the web checkout check) passes no id and gets the
// global answer, so one review account does not meter the demo for every visitor.
function previewUserIds() {
  const raw = typeof process.env.PAYWALL_PREVIEW_USER_IDS === 'string' ? process.env.PAYWALL_PREVIEW_USER_IDS : '';
  return new Set(raw.split(',').map((s) => s.trim()).filter((s) => /^[1-9][0-9]{0,9}$/.test(s)));
}

// users.is_premium has one writer, the RevenueCat webhook, which refuses every event without
// its secret. With the paywall on and no secret, a purchase succeeds in the App Store and the
// buyer stays on the free tier, so that state is said in the log.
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
  // "Replay and ordering" in routes/revenuecat.js): a retried or late event can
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

// { isPremium, paywallEnabled, graceEndsAt, birdie: { limit, used, remaining, resetsAt }, forecast:
// { limit, used, remaining } }. graceEndsAt is an ISO time, or null outside the free week. Birdie
// counts by day and forecasts by calendar month.
// birdie.resetsAt is the UTC midnight that ends the day, sent only once the day is spent: the app
// arms the timer that opens Birdie's box from it, and a relaunch reads only this snapshot.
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
