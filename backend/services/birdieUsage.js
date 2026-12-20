//   2. THE SPEND LEDGER — allowGeminiCall(). Counts TOKENS, per Gemini API
//      call. This is the FINANCIAL control, the direct equivalent of
//      utils/placesBudget.js, and it exists because the turn meter is not one.

const usageStore = require('./usageStore');

const userRateLimits = new Map();

const PREMIUM_DAILY_LIMIT = 150; // was USER_DAILY_LIMIT — applies when paywall off or user is premium
const FREE_DAILY_LIMIT = 10;     // applies when paywall on and user is not premium
const USER_PER_MIN_LIMIT = 15;   // everyone, always

const MAX_TRACKED_USERS = 20000;
const EVICT_TARGET = 18000;

// The UTC day an instant falls in, now unless told otherwise.
function todayKey(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
}

// A positive integer or nothing. Number(null), Number('') and Number([]) are all 0, so a loose
// check would give every unknown caller one shared allowance.
function accountKey(userId) {
  if (typeof userId !== 'number' && typeof userId !== 'string') return null;
  const n = Number(userId);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Age is the wrong key, because an attacker spends their allowance and only THEN floods
// the map, which makes their entry the oldest one there.
function evictLeastConsumed(map, spentOf) {
  if (map.size <= MAX_TRACKED_USERS) return;
  const bySpend = [...map.entries()].sort((a, b) => spentOf(a[1]) - spentOf(b[1]));
  for (const [k] of bySpend) {
    if (map.size <= EVICT_TARGET) break;
    map.delete(k);
  }
}

function checkUserRateLimit(userId, dailyLimit = PREMIUM_DAILY_LIMIT) {
  // One read of the clock, so the minute window and the day are one instant's.
  const now = Date.now();
  const key = todayKey(now);

  const id = accountKey(userId);
  if (id === null) {
    return { allowed: false, reason: 'identity', error: 'hold up, gimme a sec' };
  }

  if (!userRateLimits.has(id)) {
    // Room first, then the insert — see evictLeastConsumed.
    evictLeastConsumed(userRateLimits, (v) => (v.day === key ? v.dailyCount : 0));
    userRateLimits.set(id, { day: key, dailyCount: 0, recentTimestamps: [] });
  }

  const limit = userRateLimits.get(id);

  // Reset daily count if new day
  if (limit.day !== key) {
    limit.day = key;
    limit.dailyCount = 0;
  }

  if (limit.dailyCount >= dailyLimit) {
    return { allowed: false, reason: 'daily', day: key, error: `you've been chatting up a storm 🐦 catch up tomorrow!` };
  }

  // Check per-minute limit
  const oneMinAgo = now - 60000;
  limit.recentTimestamps = limit.recentTimestamps.filter(ts => ts > oneMinAgo);
  if (limit.recentTimestamps.length >= USER_PER_MIN_LIMIT) {
    return { allowed: false, reason: 'minute', error: 'easy there, gimme a sec to catch up' };
  }

  // Allow and record
  limit.dailyCount++;
  limit.recentTimestamps.push(now);
  persistDay(id);
  return { allowed: true, remaining: dailyLimit - limit.dailyCount, chargeDay: key };
}

// Hands one daily chirp back.
function refundTurn(userId, chargeDay) {
  const id = accountKey(userId);
  if (id === null) return;
  const limit = userRateLimits.get(id);
  if (!limit) return;
  if (limit.day !== (chargeDay || todayKey())) return;
  if (limit.dailyCount > 0) {
    limit.dailyCount -= 1;
    persistDay(id);
  }
}

// How many Birdie messages this user has used today (0 if none or stale day).
function getUsedToday(userId, nowMs = Date.now()) {
  const id = accountKey(userId);
  if (id === null) return 0;
  const limit = userRateLimits.get(id);
  if (!limit || limit.day !== todayKey(nowMs)) return 0;
  return limit.dailyCount;
}

// ISO timestamp of the UTC midnight that ends the day `nowMs` falls in, which
// is when that day's counts reset. The next one, unless told otherwise.
function nextUtcMidnightISO(nowMs = Date.now()) {
  const now = new Date(nowMs);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

// Clean up stale entries every hour (unref so this never keeps the process alive).
setInterval(() => {
  const key = todayKey();
  for (const [userId, limit] of userRateLimits) {
    if (limit.day !== key) userRateLimits.delete(userId);
  }
  const now = Date.now();
  for (const [userId, entry] of geminiUserSpend) {
    if (entry.day === geminiDayKey) continue;
    if (liveHourTokens(entry, now) === 0) geminiUserSpend.delete(userId);
  }
}, 3600000).unref();

// The spend ledger — tokens, per Gemini call.

const HOUR_MS = 60 * 60 * 1000;

// WHERE THE PER-USER NUMBERS COME FROM, AND WHY THEY ARE NOT TIGHTER. Every
// call re-sends the ~2,000-token system prompt and tool declarations, so even a
// trivial exchange costs about 2,500 tokens per call. A tool-heavy turn runs the
// full six rounds: ~15,000 tokens. The TURN meter already allows 150 turns a
// day, so an entirely legitimate heavy day is ~2.25M tokens. Setting the daily
// figure below that would mean this ledger throttling ordinary use, which is the
// failure a money control must not have — it would look like Birdie being
// broken, and the next person to debug it would raise the ceiling without
// reading why it was there. 4M leaves real headroom above the heaviest honest
// day. The abusive shape from the header (24 maximal messages driven through six
// rounds, ~200,000 tokens for one "message") gets about 20 turns a day instead
// of 150, and about 5 an hour, which is the bite that matters.
const PER_USER_HOURLY_TOKENS = 1_000_000;
const PER_USER_DAILY_TOKENS = 4_000_000;
const GLOBAL_DAILY_TOKENS = 30_000_000;

// Estimating an input size from characters.
const CHARS_PER_TOKEN = 4;

// What we reserve for a reply we have not seen yet.
const OUTPUT_RESERVE_TOKENS = 512;

const geminiUserSpend = new Map(); // account id -> { hits: [{t, tokens}], day, dayTokens }
let geminiDayKey = todayKey();
let geminiDayTokens = 0;

function rollGeminiDay() {
  const today = todayKey();
  if (today !== geminiDayKey) {
    geminiDayKey = today;
    geminiDayTokens = 0;
  }
}

function liveHourTokens(entry, now) {
  entry.hits = entry.hits.filter((h) => now - h.t < HOUR_MS);
  let total = 0;
  for (const h of entry.hits) total += h.tokens;
  return total;
}

/**
 * Estimate what one Gemini call will cost, in tokens, from the number of characters going
 * up the wire.
 */
function estimateGeminiTokens(promptChars) {
  const chars = Number.isFinite(promptChars) && promptChars > 0 ? promptChars : 0;
  return Math.ceil(chars / CHARS_PER_TOKEN) + OUTPUT_RESERVE_TOKENS;
}

function chargeGemini(id, tokens, now) {
  let entry = geminiUserSpend.get(id);
  if (!entry) {
    // Room first, then the insert — see evictLeastConsumed.
    evictLeastConsumed(geminiUserSpend, (v) => (v.day === geminiDayKey ? v.dayTokens : 0));
    entry = { hits: [], day: geminiDayKey, dayTokens: 0 };
    geminiUserSpend.set(id, entry);
  }
  if (entry.day !== geminiDayKey) {
    // utils/probeBudget.js documents the same trap.
    entry.day = geminiDayKey;
    entry.dayTokens = 0;
  }
  entry.hits.push({ t: now, tokens });
  entry.dayTokens += tokens;
  geminiDayTokens += tokens;
  persistDay(id);
  return entry;
}

// One stored row per account per UTC day carries BOTH ledgers' day figures: the messages
// the turn meter counted and the tokens the spend ledger charged.
function persistDay(id) {
  // Skip building the row at all until boot has loaded the table.
  if (!usageStore.isEnabled()) return;
  const day = todayKey();
  const turns = userRateLimits.get(id);
  const spend = geminiUserSpend.get(id);
  usageStore.persist({
    userId: id,
    meter: 'birdie',
    period: day,
    used: turns && turns.day === day ? turns.dailyCount : 0,
    tokens: spend && spend.day === day ? spend.dayTokens : 0,
    venues: [],
  });
}

// Loads one stored row for TODAY (UTC) into both ledgers; a row for any other day is
// ignored.
function __hydrate(row) {
  const id = accountKey(row && row.user_id);
  const day = todayKey();
  if (id === null || !row || row.period !== day) return false;
  const usedNum = Number(row.used);
  const used = Number.isInteger(usedNum) && usedNum > 0 ? usedNum : 0;
  // BIGINT arrives from node-postgres as a string.
  const tokNum = Number(row.tokens);
  const tokens = Number.isFinite(tokNum) && tokNum > 0 ? Math.floor(tokNum) : 0;

  if (!userRateLimits.has(id)) {
    // Room first, then the insert — see evictLeastConsumed.
    evictLeastConsumed(userRateLimits, (v) => (v.day === day ? v.dailyCount : 0));
    userRateLimits.set(id, { day, dailyCount: 0, recentTimestamps: [] });
  }
  const limit = userRateLimits.get(id);
  if (limit.day !== day) {
    limit.day = day;
    limit.dailyCount = 0;
  }
  limit.dailyCount = Math.max(limit.dailyCount, used);

  rollGeminiDay();
  let entry = geminiUserSpend.get(id);
  if (!entry) {
    evictLeastConsumed(geminiUserSpend, (v) => (v.day === geminiDayKey ? v.dayTokens : 0));
    entry = { hits: [], day: geminiDayKey, dayTokens: 0 };
    geminiUserSpend.set(id, entry);
  }
  if (entry.day !== geminiDayKey) {
    entry.day = geminiDayKey;
    entry.dayTokens = 0;
  }
  if (tokens > entry.dayTokens) {
    geminiDayTokens += tokens - entry.dayTokens;
    entry.dayTokens = tokens;
  }
  return true;
}

/** Charge the Gemini spend ledger for ONE call, BEFORE the call is made. */
function allowGeminiCall(userId, tokens) {
  // `tokens` is DERIVED FROM USER INPUT here, which is the one place this module
  // deliberately parts company with utils/placesBudget.js.
  if (!Number.isInteger(tokens) || tokens < 1) {
    throw new Error(`birdieUsage: tokens must be a positive integer, got ${String(tokens)}`);
  }
  const id = accountKey(userId);
  if (id === null) return false;
  if (tokens > PER_USER_HOURLY_TOKENS) return false;

  rollGeminiDay();
  if (geminiDayTokens + tokens > GLOBAL_DAILY_TOKENS) return false;

  const now = Date.now();
  const entry = geminiUserSpend.get(id);
  if (entry) {
    if (entry.day !== geminiDayKey) {
      entry.day = geminiDayKey;
      entry.dayTokens = 0;
    }
    // Prune first and WRITE BACK even on a refusal, so an idle-then-refused
    // account does not keep a stale hour of timestamps alive.
    const hourUsed = liveHourTokens(entry, now);
    if (hourUsed + tokens > PER_USER_HOURLY_TOKENS) return false;
    if (entry.dayTokens + tokens > PER_USER_DAILY_TOKENS) return false;
  }

  chargeGemini(id, tokens, now);
  return true;
}

/** True the estimate up after the call, from the SDK's usageMetadata. */
function settleGeminiCall(userId, estimatedTokens, actualTokens) {
  const id = accountKey(userId);
  if (id === null) return 0;
  if (!Number.isFinite(actualTokens) || !Number.isFinite(estimatedTokens)) return 0;
  const delta = Math.ceil(actualTokens - estimatedTokens);
  if (!(delta > 0)) return 0;
  rollGeminiDay();
  chargeGemini(id, delta, Date.now());
  return delta;
}

/**
 * Non-consuming read, for tests and diagnostics. Never gate on this and then
 * call Gemini — read-then-act is not the same as allowGeminiCall()'s single
 * synchronous charge.
 */
function geminiSpendStatus(userId) {
  rollGeminiDay();
  const now = Date.now();
  const id = accountKey(userId);
  const entry = id === null ? null : geminiUserSpend.get(id);
  const hourUsed = entry ? liveHourTokens(entry, now) : 0;
  const dayUsed = entry && entry.day === geminiDayKey ? entry.dayTokens : 0;
  return {
    day: geminiDayKey,
    globalUsed: geminiDayTokens,
    globalRemaining: Math.max(0, GLOBAL_DAILY_TOKENS - geminiDayTokens),
    userHourRemaining: id === null ? 0 : Math.max(0, PER_USER_HOURLY_TOKENS - hourUsed),
    userDayRemaining: id === null ? 0 : Math.max(0, PER_USER_DAILY_TOKENS - dayUsed),
    trackedUsers: geminiUserSpend.size,
    limits: {
      perUserHourly: PER_USER_HOURLY_TOKENS,
      perUserDaily: PER_USER_DAILY_TOKENS,
      globalDaily: GLOBAL_DAILY_TOKENS,
    },
    // Say it out loud everywhere the numbers are read: this is process-local.
    inMemory: true,
    // ...and whether the day figures are also being kept across restarts
    // (services/usageStore.js, false until boot has loaded the stored rows).
    persisted: usageStore.isEnabled(),
  };
}

// Tests only. Production code must never reset a spending counter.
function __resetGeminiSpend() {
  geminiUserSpend.clear();
  geminiDayKey = todayKey();
  geminiDayTokens = 0;
}

module.exports = {
  checkUserRateLimit,
  refundTurn,
  getUsedToday,
  nextUtcMidnightISO,
  PREMIUM_DAILY_LIMIT,
  FREE_DAILY_LIMIT,
  USER_PER_MIN_LIMIT,
  // The spend ledger
  estimateGeminiTokens,
  allowGeminiCall,
  settleGeminiCall,
  geminiSpendStatus,
  __resetGeminiSpend,
  __hydrate,
  PER_USER_HOURLY_TOKENS,
  PER_USER_DAILY_TOKENS,
  GLOBAL_DAILY_TOKENS,
  OUTPUT_RESERVE_TOKENS,
  CHARS_PER_TOKEN,
};
