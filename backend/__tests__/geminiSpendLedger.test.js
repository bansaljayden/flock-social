// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'gemini-spend-ledger-test-secret';
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
delete process.env.PAYWALL_ENABLED;
delete process.env.NODE_ENV;

// The clock is pinned to the middle of a UTC day (helpers/pinnedClock.js) before anything
// below can read it.
const { pinClock } = require('./helpers/pinnedClock');
const pinnedClock = pinClock(Date.UTC(2026, 6, 15, 12, 0, 0));
test.after(() => pinnedClock.restore());

const BACKEND = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(BACKEND, 'server.js'), 'utf8');
const handlersSrc = fs.readFileSync(path.join(BACKEND, 'sockets', 'handlers.js'), 'utf8');
const aiSrc = fs.readFileSync(path.join(BACKEND, 'routes', 'ai.js'), 'utf8');

const { TOKEN_ALGORITHMS, signUserToken } = require('../middleware/auth');

const birdieUsage = require('../services/birdieUsage');
const {
  estimateGeminiTokens,
  geminiSpendStatus,
  __resetGeminiSpend,
  checkUserRateLimit,
  getUsedToday,
  PER_USER_HOURLY_TOKENS,
  PER_USER_DAILY_TOKENS,
  GLOBAL_DAILY_TOKENS,
  OUTPUT_RESERVE_TOKENS,
  CHARS_PER_TOKEN,
} = birdieUsage;

const realAllow = birdieUsage.allowGeminiCall;
const realSettle = birdieUsage.settleGeminiCall;

// routes/ai.js destructures these at load, so the module object is instrumented BEFORE
// the router is required.
let ledgerCalls = [];
let settleCalls = [];
let refuseFrom = null; // 1-based index of the first call to force a refusal on
birdieUsage.allowGeminiCall = (userId, tokens) => {
  const n = ledgerCalls.length + 1;
  const forced = refuseFrom !== null && n >= refuseFrom;
  const allowed = forced ? false : realAllow(userId, tokens);
  ledgerCalls.push({ n, userId, tokens, allowed, forced });
  return allowed;
};
birdieUsage.settleGeminiCall = (userId, estimated, actual) => {
  const added = realSettle(userId, estimated, actual);
  settleCalls.push({ userId, estimated, actual, added });
  return added;
};

// Harness for the real /api/ai router (same technique as paidCallBudgets)
const pool = require('../config/database');
pool.query = (sql) => {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  if (/FROM users WHERE id/.test(flat)) {
    return Promise.resolve({ rows: [{ name: 'Ava Lee', date_of_birth: '2000-01-01' }] });
  }
  return Promise.resolve({ rows: [], rowCount: 0 });
};

const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 7, name: 'Ava' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

// Gemini, faked. sendImpl decides whether a round emits a function call (which
// makes the tool loop go round again) or final text.
const genaiMod = require('@google/genai');
let sendCalls = [];
let sendImpl = null;
const fakeChat = {
  sendMessage: async (params) => {
    sendCalls.push(params);
    if (sendImpl) return sendImpl(params, sendCalls.length);
    return { candidates: [{ content: { parts: [{ text: 'oakwood, chill till 9' }] } }] };
  },
};
genaiMod.GoogleGenAI = function FakeGenAI() {
  return { chats: { create: () => fakeChat } };
};

// navigate_app is the one tool that touches no network and no other budget, so
// a tool loop built on it measures Gemini spend and nothing else.
const NAV_CALL = {
  candidates: [{ content: { parts: [{ functionCall: { id: 'c1', name: 'navigate_app', args: { tab: 'home' } } }] } }],
};
const FINAL_TEXT = { candidates: [{ content: { parts: [{ text: 'nest tab, go' }] } }] };
const toolRounds = (n) => (_p, call) => (call <= n ? NAV_CALL : FINAL_TEXT);

const aiRouter = require('../routes/ai');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api/ai', aiRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

let nextUserId = 1000;
test.beforeEach(() => {
  __resetGeminiSpend();
  ledgerCalls = [];
  settleCalls = [];
  sendCalls = [];
  sendImpl = null;
  refuseFrom = null;
  CURRENT_USER = { id: ++nextUserId, name: 'Ava' };
});

async function chat(body) {
  const res = await fetch(`${base}/api/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? { messages: [{ role: 'user', text: "what's the move tonight" }] }),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json };
}

const spent = (uid) => {
  const s = geminiSpendStatus(uid);
  return PER_USER_DAILY_TOKENS - s.userDayRemaining;
};


test('the estimate grows with the size of the prompt', () => {
  const small = estimateGeminiTokens(100);
  const large = estimateGeminiTokens(100_000);
  assert.ok(large > small * 10,
    'a per-CALL ceiling bounds how many questions are asked and says nothing about how expensive each one is');
  assert.strictEqual(small, Math.ceil(100 / CHARS_PER_TOKEN) + OUTPUT_RESERVE_TOKENS);
});

test('an unmeasurable prompt is still charged the output reserve, never zero', () => {
  for (const bad of [undefined, null, NaN, -5, 'lots', {}]) {
    assert.strictEqual(estimateGeminiTokens(bad), OUTPUT_RESERVE_TOKENS,
      `${String(bad)} must not estimate a free call`);
  }
  assert.ok(OUTPUT_RESERVE_TOKENS > 0,
    'a reply we have not seen yet is still billed, and at the higher output rate');
});


test('a refused call is charged nothing — all or nothing', () => {
  __resetGeminiSpend();
  const uid = 501;
  assert.strictEqual(realAllow(uid, PER_USER_HOURLY_TOKENS - 10), true);
  const before = geminiSpendStatus(uid);
  assert.strictEqual(realAllow(uid, 100), false, 'this call does not fit under the hourly ceiling');
  const after = geminiSpendStatus(uid);
  assert.strictEqual(after.globalUsed, before.globalUsed, 'a refused charge costs nothing globally');
  assert.strictEqual(after.userHourRemaining, before.userHourRemaining, 'nor against the account');
  // And a call that DOES fit still goes through, so the refusal was about size.
  assert.strictEqual(realAllow(uid, 10), true);
});

test('the per-account hourly ceiling holds, and one account running out refuses nobody else', () => {
  __resetGeminiSpend();
  assert.strictEqual(realAllow(502, PER_USER_HOURLY_TOKENS), true);
  assert.strictEqual(realAllow(502, 1), false, 'the hour is spent');
  assert.strictEqual(realAllow(503, 1), true, 'a per-account meter must not become a global outage');
});

test('the rolling hour is the first wall inside a single instant', () => {
  __resetGeminiSpend();
  const uid = 504;
  assert.ok(PER_USER_DAILY_TOKENS > PER_USER_HOURLY_TOKENS,
    'a daily ceiling below the hourly one would be unreachable and therefore a lie');
  let charged = 0;
  while (realAllow(uid, 1000)) charged += 1000;
  assert.strictEqual(charged, PER_USER_HOURLY_TOKENS, 'the hour is what bounds a burst');
  assert.strictEqual(geminiSpendStatus(uid).userDayRemaining, PER_USER_DAILY_TOKENS - charged);
});

test('waiting out the hour does not buy an unlimited day', () => {
  // Found by mutation: with time frozen, the rolling hour refuses first, so deleting the
  // DAILY ceiling entirely changed nothing any test could see.
  const uid = 505;
  const STEP_MS = 61 * 60 * 1000;
  const start = Date.UTC(2026, 6, 15, 1, 0, 0);
  const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
  const bursts = PER_USER_DAILY_TOKENS / PER_USER_HOURLY_TOKENS;
  assert.strictEqual(utcDay(start + bursts * STEP_MS), utcDay(start),
    'precondition: the refused burst must fall on the first burst\'s UTC day, or a day rollover could be what decides it');
  const realNow = Date.now;
  let clock = start;
  Date.now = () => clock;
  try {
    __resetGeminiSpend();
    let hours = 0;
    let charged = 0;
    // Each pass spends a full hourly allowance, then waits out the rolling hour.
    // The UTC day is not advanced, so only the daily ceiling can stop this.
    while (realAllow(uid, PER_USER_HOURLY_TOKENS)) {
      charged += PER_USER_HOURLY_TOKENS;
      clock += STEP_MS;
      if (++hours > 24) break;
    }
    assert.strictEqual(charged, PER_USER_DAILY_TOKENS,
      'the day is what stops a caller who is willing to wait between bursts');
    assert.strictEqual(geminiSpendStatus(uid).userDayRemaining, 0);
    assert.ok(geminiSpendStatus(uid).userHourRemaining > 0,
      'and it stops them while their hourly window is wide open, which is the point');
    assert.strictEqual(realAllow(uid, 1), false);
  } finally {
    Date.now = realNow;
  }
});

test('waiting out the hour does not wipe it either', () => {
  // The rolling hour must survive a UTC day rollover.
  __resetGeminiSpend();
  const uid = 507;
  assert.strictEqual(realAllow(uid, PER_USER_HOURLY_TOKENS), true);
  const src = fs.readFileSync(path.join(BACKEND, 'services', 'birdieUsage.js'), 'utf8');
  const charge = src.slice(src.indexOf('function chargeGemini'), src.indexOf('function allowGeminiCall'));
  assert.ok(!/entry\.hits = \[\]/.test(charge),
    'a day rollover must roll the day, not reset the rolling hour');
  assert.strictEqual(realAllow(uid, 1), false, 'the hour is still spent');
});

test('the GLOBAL ceiling refuses even a brand new account', () => {
  __resetGeminiSpend();
  // ~200 accounts' worth, the way a sock-puppet farm would spend it. This is the
  // ceiling utils/placesBudget.js has and Gemini did not have at all.
  let uid = 600;
  while (geminiSpendStatus(uid).globalRemaining >= PER_USER_HOURLY_TOKENS) {
    assert.strictEqual(realAllow(uid++, PER_USER_HOURLY_TOKENS), true);
  }
  const remaining = geminiSpendStatus(uid).globalRemaining;
  if (remaining > 0) assert.strictEqual(realAllow(uid++, remaining), true);
  assert.strictEqual(geminiSpendStatus(uid).globalRemaining, 0);
  assert.strictEqual(realAllow(999999, 1), false,
    'a fresh account must not be able to spend past the process ceiling');
});

test('a call larger than any allowance is refused, not thrown', () => {
  __resetGeminiSpend();
  // `tokens` is derived from user input here — somebody pasting an essay must be
  // throttled, not handed a 500.
  assert.strictEqual(realAllow(505, PER_USER_HOURLY_TOKENS + 1), false);
  assert.strictEqual(geminiSpendStatus(505).globalUsed, 0);
  for (const bad of [0, -1, 1.5, NaN, '100', null, undefined]) {
    assert.throws(() => realAllow(505, bad), /positive integer/,
      `${String(bad)} cannot come from estimateGeminiTokens, so it is a bug not a big prompt`);
  }
});

test('an unusable account id is refused and never shares a bucket', () => {
  __resetGeminiSpend();
  // Fail closed — this is a spending control.
  for (const bad of [null, undefined, 0, -1, 1.5, '', 'abc', true, [9], {}, NaN]) {
    assert.strictEqual(realAllow(bad, 100), false, `${String(bad)} is not an account`);
  }
  assert.strictEqual(geminiSpendStatus(1).globalUsed, 0, 'and none of them spent anything');
  // '5' and 5 are one account.
  assert.strictEqual(realAllow('5', 1000), true);
  assert.strictEqual(geminiSpendStatus(5).userHourRemaining, PER_USER_HOURLY_TOKENS - 1000);
});

test('settling charges the shortfall and never refunds an over-estimate', () => {
  __resetGeminiSpend();
  const uid = 506;
  assert.strictEqual(realAllow(uid, 1000), true);
  assert.strictEqual(realSettle(uid, 1000, 4000), 3000, 'the real figure was 3000 tokens higher');
  assert.strictEqual(geminiSpendStatus(uid).userHourRemaining, PER_USER_HOURLY_TOKENS - 4000);
  // Refunding would let a caller alternate one huge prompt with many tiny ones
  // and never settle up.
  assert.strictEqual(realSettle(uid, 1000, 10), 0);
  assert.strictEqual(geminiSpendStatus(uid).userHourRemaining, PER_USER_HOURLY_TOKENS - 4000);
  // No usage reported is "no information", not "zero tokens".
  for (const absent of [undefined, null, NaN, 'lots']) {
    assert.strictEqual(realSettle(uid, 1000, absent), 0);
  }
  assert.strictEqual(realSettle(null, 1000, 9e9), 0, 'and an unusable id settles nothing');
});


test('a tool loop charges the ledger once per Gemini call, not once per turn', async () => {
  sendImpl = toolRounds(3); // 3 rounds emitting a tool call, then final text
  const res = await chat();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(sendCalls.length, 4, 'precondition: this turn made four Gemini calls');
  assert.strictEqual(ledgerCalls.length, 4,
    'one unit for six billed calls is exactly the bug utils/placesBudget.js exists to prevent');
  for (const c of ledgerCalls) {
    assert.strictEqual(c.userId, CURRENT_USER.id, 'charged to the account steering the model');
    assert.ok(c.tokens >= OUTPUT_RESERVE_TOKENS);
  }
});

test('a four-call turn costs about four times what a one-call turn costs', async () => {
  const body = { messages: [{ role: 'user', text: 'where should we go' }] };
  const cheapUser = CURRENT_USER.id;
  await chat(body);
  const cheap = spent(cheapUser);
  assert.ok(cheap > 0);

  CURRENT_USER = { id: ++nextUserId, name: 'Ava' };
  // toolRounds counts from sendCalls.length, so the second turn needs a clean
  // slate or it inherits the first turn's call number and stops a round early.
  sendCalls = [];
  sendImpl = toolRounds(3);
  await chat(body);
  const dear = spent(CURRENT_USER.id);
  assert.strictEqual(sendCalls.length, 4, 'precondition: the second turn really made four calls');
  assert.ok(dear >= cheap * 4,
    `four calls must cost at least four times one call (${dear} vs ${cheap})`);
});

test('a long prompt costs more than a short one — the unit is tokens, not calls', async () => {
  const shortUser = CURRENT_USER.id;
  await chat({ messages: [{ role: 'user', text: 'hi' }] });
  const cheap = spent(shortUser);

  CURRENT_USER = { id: ++nextUserId, name: 'Ava' };
  await chat({ messages: [{ role: 'user', text: 'x'.repeat(4000) }] });
  const dear = spent(CURRENT_USER.id);
  assert.ok(dear > cheap + 900,
    `4,000 characters is ~1,000 tokens more than "hi" and must be charged as such (${dear} vs ${cheap})`);
});

test('a later tool round is charged more than an earlier one, because the whole conversation is re-sent', async () => {
  sendImpl = toolRounds(3);
  await chat();
  assert.strictEqual(ledgerCalls.length, 4);
  for (let i = 1; i < ledgerCalls.length; i++) {
    assert.ok(ledgerCalls[i].tokens > ledgerCalls[i - 1].tokens,
      `round ${i + 1} carries the conversation so far and must cost more than round ${i}`);
  }
});

test('the whole prompt is measured, not just the new message', async () => {
  // The system instruction and every tool declaration go up the wire on every call.
  await chat({ messages: [{ role: 'user', text: 'hi' }] });
  assert.strictEqual(ledgerCalls.length, 1);
  const systemChars = String(sendCalls[0].config.systemInstruction).length;
  assert.ok(ledgerCalls[0].tokens > systemChars / CHARS_PER_TOKEN,
    'the system prompt is re-sent every call and must be inside the charge');
});

test('the retry is charged as the second invoice it is', async () => {
  sendImpl = (_p, n) => {
    if (n === 1) { const e = new Error('overloaded'); e.status = 429; throw e; }
    return FINAL_TEXT;
  };
  const res = await chat();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(sendCalls.length, 2, 'precondition: a transient 429 still gets its one retry');
  assert.strictEqual(ledgerCalls.length, 2,
    'Google bills the first attempt too; a retry charged once is a call we got for free');
});

test('the charge lands BEFORE the call, so a refusal never reaches Gemini', async () => {
  refuseFrom = 1;
  const res = await chat();
  assert.strictEqual(res.status, 429);
  assert.strictEqual(sendCalls.length, 0,
    'an aborted paid request is still billed, so a charge-on-success design would spend money here');
  assert.strictEqual(ledgerCalls.length, 1, 'and the ledger was asked exactly once');
});

test('a ledger refusal is never retried', async () => {
  // The retry path treats 429/5xx as transient. A refusal from our OWN ceiling
  // must not look transient to it, or the ceiling retries itself.
  refuseFrom = 1;
  await chat();
  assert.strictEqual(ledgerCalls.length, 1, 'a second charge attempt for a call we declined to make');
  assert.strictEqual(sendCalls.length, 0);
});

test('a refusal mid tool loop stops the turn and still answers, rather than 500ing', async () => {
  sendImpl = toolRounds(4);
  refuseFrom = 3; // first two calls go through, the third is refused
  const res = await chat();
  assert.strictEqual(res.status, 200, 'the tool work is done; throwing it away helps nobody');
  assert.strictEqual(sendCalls.length, 2, 'the loop stopped at the ceiling instead of running on');
  assert.ok(typeof res.body.text === 'string' && res.body.text.length > 0);
  assert.ok(!/error|sorry|broken/i.test(res.body.text),
    'the user gets a sentence in Birdie‘s voice, not an apology for being down');
});

test('the turn still carries the system prompt, the tools and a fresh deadline', async () => {
  // Dropping the persona or the tool declarations while adding a meter would be a worse
  // bug than the one being fixed.
  sendImpl = toolRounds(2);
  await chat();
  assert.strictEqual(sendCalls.length, 3);
  for (const call of sendCalls) {
    assert.match(String(call.config.systemInstruction), /You are Birdie/);
    const names = (call.config.tools?.[0]?.functionDeclarations || []).map((d) => d.name);
    assert.ok(names.includes('search_venues'));
    assert.ok(call.config.abortSignal instanceof AbortSignal);
    assert.strictEqual(call.config.abortSignal.aborted, false);
  }
});

test('a ledger refusal looks like the 429 it is, and is still not retried', async () => {
  // The refusal now carries status 429, which is what it is, and the guard is what stops
  // it.
  const src = aiSrc.slice(aiSrc.indexOf('class GeminiBudgetError'), aiSrc.indexOf('const BIRDIE_BUSY_MESSAGE'));
  assert.match(src, /this\.status = 429/,
    'the refusal must be classified honestly, so the guard that skips the retry is load-bearing');
  refuseFrom = 1;
  const res = await chat();
  assert.strictEqual(res.status, 429);
  assert.strictEqual(ledgerCalls.length, 1,
    'a ceiling that retries itself is not a ceiling — one refusal, one charge attempt, no second try');
  assert.strictEqual(sendCalls.length, 0);
});

test('a payload we cannot measure is charged expensively, never free', () => {
  // The estimator is fed a character count.
  const decl = /const UNMEASURABLE_PAYLOAD_CHARS = ([\d_]+);/.exec(aiSrc);
  assert.ok(decl, 'routes/ai.js must declare a fallback size');
  const fallback = Number(decl[1].replace(/_/g, ''));
  assert.ok(fallback > 100_000,
    'the fallback must dwarf a normal prompt, or an unmeasurable payload is a discount');

  const fn = /function payloadChars\(payload\) \{[\s\S]*?\n\}/.exec(aiSrc);
  assert.ok(fn, 'routes/ai.js must measure its payloads in a named function');
  // eslint-disable-next-line no-new-func
  const payloadChars = new Function(
    'UNMEASURABLE_PAYLOAD_CHARS', `${fn[0]}\nreturn payloadChars;`)(fallback);

  const circular = {}; circular.self = circular;
  for (const bad of [undefined, circular, { n: 1n }, () => {}]) {
    assert.strictEqual(payloadChars(bad), fallback,
      `${String(bad)} cannot be measured and must be charged as if it were huge`);
  }
  assert.strictEqual(payloadChars('hello'), 5);
  assert.ok(estimateGeminiTokens(fallback) > 20_000,
    'and the fallback must translate into a charge big enough to actually bite');
});

test('what the model sends back is charged on the next round', async () => {
  // The reply becomes part of the prompt of the very next call, because the SDK re-sends
  // the whole conversation.
  const BIG = 'z'.repeat(60_000);
  sendImpl = (_p, call) => (call === 1
    ? { candidates: [{ content: { parts: [
        { text: BIG },
        { functionCall: { id: 'c1', name: 'navigate_app', args: { tab: 'home' } } },
      ] } }] }
    : FINAL_TEXT);
  await chat({ messages: [{ role: 'user', text: 'hi' }] });
  assert.strictEqual(ledgerCalls.length, 2);
  const grew = ledgerCalls[1].tokens - ledgerCalls[0].tokens;
  assert.ok(grew > BIG.length / CHARS_PER_TOKEN,
    `a 60,000-character reply must show up in the next charge, and it grew by only ${grew} tokens`);
});

test('the estimate is trued up from usageMetadata when the SDK reports one', async () => {
  sendImpl = () => ({ ...FINAL_TEXT, usageMetadata: { totalTokenCount: 250_000 } });
  await chat();
  assert.strictEqual(settleCalls.length, 1);
  assert.strictEqual(settleCalls[0].actual, 250_000);
  assert.ok(settleCalls[0].added > 200_000, 'the shortfall between estimate and reality is charged');
  assert.ok(spent(CURRENT_USER.id) >= 250_000,
    'an output-heavy reply must show up in the ledger, not be estimated away');
});

test('an absent usageMetadata leaves the estimate standing rather than zeroing it', async () => {
  await chat();
  assert.strictEqual(settleCalls.length, 1);
  assert.strictEqual(settleCalls[0].added, 0);
  assert.ok(spent(CURRENT_USER.id) > 0, 'the pre-call charge is still there');
});

test('a body with no message spends nothing, on either meter', async () => {
  // `messages.*.text` is optional in the validator, so `{ messages: [{}] }` is a
  // well-formed request with nothing to say.
  const uid = CURRENT_USER.id;
  const before = getUsedToday(uid);
  for (const body of [
    { messages: [{}] },
    { messages: [{ role: 'user' }] },
    { messages: [{ role: 'user', text: '   ' }] },
    { messages: [{ role: 'user', text: 'real' }, { role: 'user' }] },
  ]) {
    const res = await chat(body);
    assert.strictEqual(res.status, 400, `${JSON.stringify(body)} has nothing to send`);
  }
  assert.strictEqual(ledgerCalls.length, 0, 'the spend ledger was never touched');
  assert.strictEqual(sendCalls.length, 0, 'and Gemini was never reached');
  assert.strictEqual(geminiSpendStatus(uid).globalUsed, 0,
    'a request that cannot reach the vendor must not move the process-wide ceiling');
  assert.strictEqual(getUsedToday(uid), before,
    'nor should it cost the user one of their daily turns');
});

test('the location prefix never turns a missing message into the word "undefined"', async () => {
  const res = await chat({ messages: [{ role: 'user' }], location: { lat: 39.74, lng: -104.98 } });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(sendCalls.length, 0);
});


test('no spelling of the chat URL reaches the handler unmetered', async () => {
  // Any of those that still reaches the handler must still be charged.
  for (const spelling of [
    '/api/ai/chat',
    '/api/AI/chat',
    '/api/ai/chat/',
    '/api//ai/chat',
    '/api/ai//chat',
    '/api/ai/%63hat',
    '/api/ai/CHAT',
  ]) {
    ledgerCalls = [];
    sendCalls = [];
    CURRENT_USER = { id: ++nextUserId, name: 'Ava' };
    const res = await fetch(base + spelling, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', text: 'hi' }] }),
    });
    if (res.status === 404) { await res.text(); continue; } // never reached a handler
    await res.text();
    assert.ok(ledgerCalls.length > 0,
      `${spelling} reached the chat handler and must be charged — a meter a caller steps around by typing an extra slash is not a meter`);
    assert.strictEqual(ledgerCalls.length, sendCalls.length,
      `${spelling}: every Gemini call it made must have a charge`);
  }
});

test('the charge is not gated on a URL pattern at all', () => {
  // If a future edit ever moves this meter behind a route regex in routes/ai.js, it
  // inherits every spelling bug above.
  const chargeLine = /allowGeminiCall\(/.exec(aiSrc);
  assert.ok(chargeLine, 'routes/ai.js must charge the ledger');
  assert.ok(!/req\.(path|originalUrl|baseUrl)/.test(aiSrc),
    'routes/ai.js must not decide what to charge from the spelling of a URL');
});


function liftBilledImageKey() {
  const fn = /function billedImageKey\(req\) \{[\s\S]*?\n\}/.exec(serverSrc);
  assert.ok(fn, 'server.js must derive the bucket key in a named function');
  // eslint-disable-next-line no-new-func
  return new Function('jwt', 'TOKEN_ALGORITHMS', `${fn[0]}\nreturn billedImageKey;`)(jwt, TOKEN_ALGORITHMS);
}

function liftAiLimiter(keyFn) {
  const decl = /const aiLimiter = isDev \? [\s\S]*?\n\}\);/.exec(serverSrc);
  assert.ok(decl, 'server.js must declare aiLimiter');
  // eslint-disable-next-line no-new-func
  return new Function('rateLimit', 'isDev', 'billedAccountKey', `${decl[0]}\nreturn aiLimiter;`)(
    rateLimit, false, keyFn
  );
}

test('server.js has exactly ONE token-verifying key derivation', () => {
  assert.strictEqual((serverSrc.match(/jwt\.verify\(/g) || []).length, 1,
    'two readings of one header is the bug: a caller who can pick their bucket by adding a space to their own Authorization header is not metered by account at all');
  assert.match(serverSrc, /const billedAccountKey = billedImageKey;/,
    'the AI limiter must reuse that derivation rather than grow a second copy');
});

test('the AI limiter keys on the account, not the address', () => {
  const decl = /const aiLimiter = isDev \? [\s\S]*?\n\}\);/.exec(serverSrc)[0];
  assert.match(decl, /keyGenerator: billedAccountKey/,
    'a per-address ceiling on a paid upstream is bought around by rotating addresses');
  // And it is declared after the function it borrows, or the reference is dead.
  assert.ok(serverSrc.indexOf('function billedImageKey') < serverSrc.indexOf('const aiLimiter ='));
  assert.ok(serverSrc.indexOf('const aiLimiter =') < serverSrc.indexOf("app.use('/api/ai'"),
    'a limiter declared after its mount is a ReferenceError at boot');
});

test('rotating addresses buys no extra Birdie allowance, and one address is not one bucket', async () => {
  const keyFn = liftBilledImageKey();
  const limiter = liftAiLimiter(keyFn);
  const token = signUserToken({ id: 8181, token_version: 0 });

  const mini = express();
  mini.use((req, _res, next) => { Object.defineProperty(req, 'ip', { value: req.headers['x-test-ip'], configurable: true }); next(); });
  mini.use(limiter);
  mini.post('*', (_req, res) => res.status(201).json({ ok: true }));
  const s = http.createServer(mini);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  // A test that hangs on failure reads as a hung suite.
  try {
    const url = `http://127.0.0.1:${s.address().port}/api/ai/chat`;

    const hit = (auth, ip) => fetch(url, {
      method: 'POST',
      headers: { 'x-test-ip': ip, ...(auth ? { Authorization: auth } : {}) },
    }).then(async (r) => { await r.text(); return r.status; });

    let ok = 0;
    for (let i = 0; i < 40; i++) {
      // A new address every single request. The old per-IP limiter gave this
      // caller a fresh 30 a minute each time.
      if (await hit(`Bearer ${token}`, `198.51.100.${i}`) === 201) ok++;
    }
    assert.strictEqual(ok, 30, 'one account is one bucket however many addresses it comes from');

    // A header the router authenticates is a header this meter recognises: the
    // token is read `split(' ')[1]`, exactly as middleware/auth.js reads it.
    assert.strictEqual(await hit(`Bearer ${token} junk`, '203.0.113.1'), 429,
      'adding a space to your own header must not buy a fresh bucket');
    // A different account on the SAME address is unaffected.
    const other = signUserToken({ id: 8282, token_version: 0 });
    assert.strictEqual(await hit(`Bearer ${other}`, '198.51.100.0'), 201,
      'one school or one household on a shared address must not be one bucket');
  } finally {
    await new Promise((r) => s.close(r));
  }
});


test('the turn meter fails closed on an id it cannot use', () => {
  for (const bad of [null, undefined, 0, -1, '', 'abc', true, [9], {}]) {
    assert.strictEqual(checkUserRateLimit(bad).allowed, false, `${String(bad)} is not an account`);
  }
  assert.strictEqual(getUsedToday(null), 0);
});

test("'5' and 5 are one account in the turn meter too", () => {
  const before = getUsedToday(7777);
  assert.strictEqual(checkUserRateLimit('7777').allowed, true);
  assert.strictEqual(getUsedToday(7777), before + 1,
    'a client shown one number while the meter enforces another is how a limit gets debugged as a bug');
  assert.strictEqual(getUsedToday('7777'), before + 1,
    "reading a raw id makes '7777' a different account from 7777 on the way out");
});


test('the socket image comments no longer quote a limit that does not exist', () => {
  assert.ok(!/300 requests per 15 minutes/.test(handlersSrc),
    'the ten-times-too-small figure must not survive anywhere in this file');
  assert.ok(!/300\n\s*\/\/ requests per 15 minutes/.test(handlersSrc),
    'nor split across a line break');
  const mentions = handlersSrc.match(/3000 per 15\s*\n?\s*\/\/ minutes|3000 per 15 minutes/g) || [];
  assert.strictEqual(mentions.length, 2,
    'both image call sites must state the real general-limiter figure');
  assert.strictEqual((handlersSrc.match(/imageSpendLimiter/g) || []).length, 2,
    'and both must name the per-image meter that now exists');
});

test('the figure those comments quote is the figure server.js enforces', () => {
  // The figure this test exists to pin is max/windowMs, and that is unchanged.
  const apiLimiter = /const apiLimiter = [\s\S]*?\n\}\), 'apiLimiter'\);/.exec(serverSrc);
  assert.ok(apiLimiter, 'server.js must declare apiLimiter');
  assert.match(apiLimiter[0], /max: 3000/,
    'if this number moves, the two comments in sockets/handlers.js move with it');
  assert.match(apiLimiter[0], /windowMs: 15 \* 60 \* 1000/);
});


test('overflowing the tracked-account maps never drops the caller that caused it', () => {
  // Eviction is least-consumed-first, and a brand new entry has consumed nothing — so it
  // sorts first and is exactly the entry a post-insert eviction deletes.
  const src = fs.readFileSync(path.join(BACKEND, 'services', 'birdieUsage.js'), 'utf8');
  const MAX = Number(/const MAX_TRACKED_USERS = ([\d_]+);/.exec(src)[1].replace(/_/g, ''));

  __resetGeminiSpend();
  const FLOOD_BASE = 500_000;
  const total = MAX + 1;
  for (let i = 0; i < total; i++) {
    assert.strictEqual(realAllow(FLOOD_BASE + i, 100), true, `flood account ${i} should charge`);
  }
  const trigger = FLOOD_BASE + total - 1;
  assert.strictEqual(geminiSpendStatus(trigger).userHourRemaining, PER_USER_HOURLY_TOKENS - 100,
    'the account whose insert crossed the ceiling must still hold its own charge');
  assert.strictEqual(geminiSpendStatus(trigger).trackedUsers, total,
    'eviction is lazy: it runs on the NEXT insert, so nothing is dropped yet');

  // Now push past it so eviction genuinely runs, and check both that the map is
  // bounded and that an account inserted AFTER an eviction still keeps its own.
  for (let i = total; i < total + 5; i++) {
    assert.strictEqual(realAllow(FLOOD_BASE + i, 100), true, `post-eviction account ${i}`);
  }
  const after = FLOOD_BASE + total + 4;
  assert.ok(geminiSpendStatus(after).trackedUsers <= MAX, 'the map must actually have been bounded');
  assert.strictEqual(geminiSpendStatus(after).userHourRemaining, PER_USER_HOURLY_TOKENS - 100,
    'and the charge that ran the eviction is still recorded against its account');
  assert.strictEqual(geminiSpendStatus(after).globalUsed, (total + 5) * 100,
    'every charge reached the process-wide counter, evicted or not');

  for (let i = 0; i < total; i++) {
    const r = checkUserRateLimit(FLOOD_BASE + i);
    assert.strictEqual(r.allowed, true, `turn meter flood account ${i}`);
  }
  assert.strictEqual(getUsedToday(trigger), 1,
    'the turn meter must not lose the entry it just created either');
});

test('the eviction path is bounded work, not a scan on every call', () => {
  // Evicting down to exactly the ceiling means a map held at the ceiling pays a full sort
  // on EVERY charge — a self-inflicted CPU DoS for anyone able to keep it full.
  const src = fs.readFileSync(path.join(BACKEND, 'services', 'birdieUsage.js'), 'utf8');
  const max = Number(/const MAX_TRACKED_USERS = ([\d_]+);/.exec(src)[1].replace(/_/g, ''));
  const target = Number(/const EVICT_TARGET = ([\d_]+);/.exec(src)[1].replace(/_/g, ''));
  assert.ok(target < max, 'eviction must drop below the ceiling, not to it');
  assert.ok(max - target >= max * 0.05, 'and the gap must be big enough to amortise the sort');
  assert.ok(!/\.clear\(\)/.test(src.slice(src.indexOf('function evictLeastConsumed'), src.indexOf('function checkUserRateLimit'))),
    'never clear() a map to make room');
});

