// This is a financial control, not an abuse control — the same sentence
// utils/placesBudget.js opens with, and this file is deliberately its twin.

const { createUserBudget } = require('./probeBudget');

const VISION_USER_HOURLY = 30;
const VISION_USER_DAILY = 60;
const VISION_GLOBAL_DAILY = 2000;

// $1.50 per 1,000 images. Kept in one place so the log lines, the status read
// and the tests quote one number rather than three copies of it.
const VISION_UNIT_PRICE_USD = 0.0015;

// Warn before the wall, not only at it.
const GLOBAL_WARN_AT = Math.floor(VISION_GLOBAL_DAILY * 0.8);

// One error line per leg per minute; the rest are counted and reported on the
// next one. See "Exhaustion is loud on purpose" above.
const LOG_THROTTLE_MS = 60 * 1000;

const userBudget = createUserBudget({
  name: 'vision-safesearch',
  hourly: VISION_USER_HOURLY,
  daily: VISION_USER_DAILY,
});

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

let dayKey = utcDay();
let dayCount = 0;
let warnedToday = false;
const lastLog = { global: 0, account: 0, identity: 0 };
const suppressed = { global: 0, account: 0, identity: 0 };

function usd(units) {
  return (units * VISION_UNIT_PRICE_USD).toFixed(2);
}

function rollDay() {
  const today = utcDay();
  if (today !== dayKey) {
    dayKey = today;
    dayCount = 0;
    warnedToday = false;
  }
}

// Loud, greppable, and not floodable.
function isMeterableId(userId) {
  if (typeof userId !== 'number' && typeof userId !== 'string') return false;
  const n = Number(userId);
  return Number.isInteger(n) && n > 0;
}

function reportExhaustion(scope, userId) {
  const now = Date.now();
  if (now - lastLog[scope] < LOG_THROTTLE_MS) {
    suppressed[scope] += 1;
    return;
  }
  const alsoSuppressed = suppressed[scope];
  suppressed[scope] = 0;
  lastLog[scope] = now;
  const tail = alsoSuppressed > 0
    ? ` (${alsoSuppressed} further refusals in the last minute were not logged)`
    : '';
  if (scope === 'identity') {
    console.error(
      `🛡️ MONEY: refused a Cloud Vision screen for an unusable account id (${JSON.stringify(userId)}). ` +
      'Nothing was billed and the upload was REJECTED. This is a caller passing a bad userId, ' +
      `not a budget being spent — fix the call site.${tail}`
    );
  } else if (scope === 'global') {
    console.error(
      `🛡️ MONEY: Cloud Vision GLOBAL daily budget EXHAUSTED (${dayCount}/${VISION_GLOBAL_DAILY} calls, ` +
      `~$${usd(dayCount)} on ${dayKey} UTC). EVERY image upload in the app is now being REJECTED ` +
      'until 00:00 UTC. That is fail-closed BY DESIGN — see utils/visionBudget.js before changing it. ' +
      `Find out who spent it before raising the ceiling.${tail}`
    );
  } else {
    console.error(
      `🛡️ MONEY: account ${String(userId)} exhausted its Cloud Vision budget ` +
      `(${VISION_USER_HOURLY}/hour, ${VISION_USER_DAILY}/day, ~$${usd(VISION_USER_DAILY)}/day). ` +
      'Its image uploads are being REJECTED. One account cannot reach the global ' +
      `${VISION_GLOBAL_DAILY}/day ceiling; ${Math.ceil(VISION_GLOBAL_DAILY / VISION_USER_DAILY)} ` +
      `cooperating accounts can.${tail}`
    );
  }
}

/**
 * Charge the shared paid-Vision budget for ONE SafeSearch call.
 *
 * Charge BEFORE the fetch, and only for a call that is actually going to be
 * made — the rule utils/placesBudget.js states. An image refused for free
 * (animated, malformed, oversized, no provider configured) must never reach
 * this function.
 */
function allowVisionCall(userId) {
  rollDay();

  if (dayCount >= VISION_GLOBAL_DAILY) {
    reportExhaustion('global');
    return { allowed: false, scope: 'global' };
  }

  if (userId != null && !userBudget.allow(userId)) {
    const scope = isMeterableId(userId) ? 'account' : 'identity';
    reportExhaustion(scope, userId);
    return { allowed: false, scope };
  }

  dayCount += 1;

  if (!warnedToday && dayCount >= GLOBAL_WARN_AT) {
    warnedToday = true;
    console.error(
      `🛡️ MONEY: Cloud Vision global daily budget is ${Math.round((dayCount / VISION_GLOBAL_DAILY) * 100)}% spent ` +
      `(${dayCount}/${VISION_GLOBAL_DAILY} calls, ~$${usd(dayCount)} on ${dayKey} UTC). ` +
      'At 100% every image upload in the app is REJECTED. This warning fires once per UTC day.'
    );
  }

  return { allowed: true, scope: null };
}

/** Non-consuming read, for tests and diagnostics. */
function visionBudgetStatus(userId) {
  rollDay();
  const perUser = userId == null
    ? { hourly: VISION_USER_HOURLY, daily: VISION_USER_DAILY }
    : userBudget.remaining(userId);
  return {
    day: dayKey,
    globalUsed: dayCount,
    globalRemaining: Math.max(0, VISION_GLOBAL_DAILY - dayCount),
    globalSpendUsd: Number(usd(dayCount)),
    userRemaining: perUser,
    limits: {
      perUserHourly: VISION_USER_HOURLY,
      perUserDaily: VISION_USER_DAILY,
      globalDaily: VISION_GLOBAL_DAILY,
      unitPriceUsd: VISION_UNIT_PRICE_USD,
      globalDailyMaxSpendUsd: Number(usd(VISION_GLOBAL_DAILY)),
      perUserDailyMaxSpendUsd: Number(usd(VISION_USER_DAILY)),
    },
    // Say it out loud everywhere the numbers are read: this is process-local.
    inMemory: true,
  };
}

// Tests only. Production code must never reset a spending counter.
function __resetVisionBudget() {
  userBudget.reset();
  dayKey = utcDay();
  dayCount = 0;
  warnedToday = false;
  lastLog.global = 0;
  lastLog.account = 0;
  lastLog.identity = 0;
  suppressed.global = 0;
  suppressed.account = 0;
  suppressed.identity = 0;
}

module.exports = {
  allowVisionCall,
  visionBudgetStatus,
  __resetVisionBudget,
  VISION_USER_HOURLY,
  VISION_USER_DAILY,
  VISION_GLOBAL_DAILY,
  VISION_UNIT_PRICE_USD,
};
