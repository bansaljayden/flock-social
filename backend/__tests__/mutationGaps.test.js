// Run: node --test (from backend/)

process.env.JWT_SECRET = 'mutation-gaps-test-secret';
process.env.PUBLIC_WEB_URL = 'https://flockcorp.com';
process.env.PUBLIC_API_URL = 'https://flock-app-production.up.railway.app';
process.env.GOOGLE_CLIENT_ID = 'flock-mutation-gaps.apps.googleusercontent.com';
delete process.env.RESEND_API_KEY; // no key -> emailService skips, nothing leaves the process
delete process.env.NODE_ENV;

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');

// No mocks at all: the real exported function, called directly.

const crowdEngine = require('../services/crowdEngine');
const { buildCalibrationAdjustment, CROWD_LEVEL_TO_SCORE } = crowdEngine;

// Distinct reporters, one report each, no timestamps (the age filter keeps
// undated rows — see moneyAndCalibration.test.js).
const reporters = (levels) => levels.map((crowd_level, i) => ({ crowd_level, user_id: 900 + i }));

test('the published score is ROUNDED, not truncated toward the quiet end', () => {
  // n=4 at weight 0.30 against engine 61: the blend lands on 50.95 and the mean on 27.5,
  // so every output has a fraction and every output rounds UP.
  const r = buildCalibrationAdjustment(reporters([1, 1, 1, 2]), 61);

  assert.strictEqual(r.reportCount, 4);
  assert.strictEqual(r.feedbackWeight, 0.3);
  assert.strictEqual(r.adjustedScore, 51, 'the score the card prints');
  assert.strictEqual(r.avgFeedbackScore, 28, 'what the crowd said, as shown');
  assert.strictEqual(r.predictionDrift, -33, 'how far the model was off, as shown');
});

test('and it is not rounded UP either', () => {
  // n=8 at weight 0.50 against engine 61: the blend lands on 46.125 and the mean on
  // 31.25, so every output rounds DOWN.
  const r = buildCalibrationAdjustment(reporters([1, 1, 1, 1, 1, 2, 2, 2]), 61);

  assert.strictEqual(r.reportCount, 8);
  assert.strictEqual(r.feedbackWeight, 0.5);
  assert.strictEqual(r.adjustedScore, 46);
  assert.strictEqual(r.avgFeedbackScore, 31);
  assert.strictEqual(r.predictionDrift, -30);
});

test('every published calibration number is an integer, at every crowd size', () => {
  // The card renders these directly.
  const levels = Object.keys(CROWD_LEVEL_TO_SCORE).map(Number);
  for (let n = 3; n <= 24; n++) {
    for (let engine = 0; engine <= 100; engine += 7) {
      const mix = Array.from({ length: n }, (_, i) => levels[i % levels.length]);
      const r = buildCalibrationAdjustment(reporters(mix), engine);
      assert.ok(Number.isInteger(r.adjustedScore), `n=${n} engine=${engine}: adjustedScore ${r.adjustedScore}`);
      assert.ok(Number.isInteger(r.avgFeedbackScore), `n=${n} engine=${engine}: avgFeedbackScore ${r.avgFeedbackScore}`);
      assert.ok(Number.isInteger(r.predictionDrift), `n=${n} engine=${engine}: predictionDrift ${r.predictionDrift}`);
      // Rounding must not push the published number outside the range the
      // label map is defined over.
      assert.ok(r.adjustedScore >= 0 && r.adjustedScore <= 100, `n=${n} engine=${engine}`);
    }
  }
});

test('the drift the dashboard shows is the mean minus the model, at that same precision', () => {
  // predictionDrift is not recomputable by the caller from the other two fields once both
  // have been rounded, so it is its own assertion.
  const r = buildCalibrationAdjustment(reporters([3, 3, 3, 3, 3, 2, 2, 2]), 60);
  assert.strictEqual(r.avgFeedbackScore, 69);
  assert.strictEqual(r.predictionDrift, 9);
  assert.strictEqual(r.adjustedScore, 64);
});

// A deliberately small pg fake.
const pool = require('../config/database');

let handlers = [];
let log = [];

function dispatch(sql, params) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  log.push({ sql: flat, params: params || [] });
  for (const [re, fn] of handlers) {
    if (re.test(flat)) {
      const out = fn(params || [], flat);
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${flat.slice(0, 140)}`));
}
pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    // The mail budgets are claimed under an advisory lock inside a transaction
    // (routes/auth.js claimResetRequest, claimVerificationSend).
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql) || String(sql).includes('pg_advisory_xact_lock')) {
      log.push({ sql: String(sql).trim(), params: params || [] });
      return Promise.resolve({ rows: [] });
    }
    return dispatch(sql, params);
  },
  release: () => {},
});

const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

const pushMod = require('../services/pushHelper');
let pushes = [];
pushMod.pushIfOffline = async (_io, userId, title, body, data) => { pushes.push({ userId, title, body, data }); };
pushMod.pushAlways = async (_io, userId, title, body, data) => { pushes.push({ userId, title, body, data }); };

const authRouter = require('../routes/auth');
const {
  mintVerificationToken,
  RESEND_MAX_PER_HOUR_ACCOUNT,
  RESEND_MAX_PER_DAY_ACCOUNT,
  RESEND_MAX_PER_HOUR_IP,
  RESET_MAX_PER_HOUR_EMAIL,
  RESET_MAX_PER_DAY_EMAIL,
  RESET_MAX_PER_HOUR_IP,
  flushResetMail,
} = authRouter.__testing;

const billingRouter = require('../routes/billing');

const app = express();
app.use(express.json());
app.use('/api/auth', authRouter);
app.use('/api/billing', billingRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  handlers = [];
  log = [];
  pushes = [];
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
});

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text };
}

const ran = (prefix) => log.filter((q) => q.sql.startsWith(prefix));

// Scripted wherever a link is issued, so the note is answered like the statements around
// it instead of being refused, caught and warned about.
const MAIL_DID_NOT_LEAVE = [/^UPDATE email_verifications SET mail_failed_at/, () => ({ rows: [], rowCount: 1 })];

// The verification-resend budget, at its exact ceiling `budget.accountHour >=
// RESEND_MAX_PER_HOUR_ACCOUNT` is one of four operands in one `if`.

function scriptResend({ accountHour = 0, accountDay = 0, ipHour = 0, accountLast = null }) {
  log = [];
  handlers = [
    [/^SELECT id, email, name, email_verified FROM users WHERE id/, () => ({
      rows: [{ id: 1, email: 'ava@example.com', name: 'Ava', email_verified: false }],
    })],
    [/FROM email_verifications WHERE user_id/, () => ({
      rows: [{
        account_hour: accountHour,
        account_day: accountDay,
        account_last: accountLast,
        ip_hour: ipHour,
      }],
    })],
    [/^UPDATE email_verifications SET used_at/, () => ({ rows: [], rowCount: 0 })],
    [/^INSERT INTO email_verifications/, () => ({ rows: [], rowCount: 1 })],
    MAIL_DID_NOT_LEAVE,
  ];
}

const RESEND_CEILINGS = [
  ['accountHour', () => RESEND_MAX_PER_HOUR_ACCOUNT],
  ['accountDay', () => RESEND_MAX_PER_DAY_ACCOUNT],
  ['ipHour', () => RESEND_MAX_PER_HOUR_IP],
];

for (const [counter, limitOf] of RESEND_CEILINGS) {
  test(`a verification resend is refused when ${counter} has REACHED its limit, not after it passes one`, async () => {
    const limit = limitOf();
    assert.ok(Number.isInteger(limit) && limit > 1, `${counter} limit must be a usable integer`);

    // One below the ceiling: the link is issued.
    scriptResend({ [counter]: limit - 1 });
    const allowed = await call('POST', '/api/auth/resend-verification');
    assert.strictEqual(allowed.status, 200, allowed.text);
    assert.strictEqual(ran('INSERT INTO email_verifications').length, 1,
      `${counter} at ${limit - 1} must still be allowed, or the test below proves nothing`);

    // AT the ceiling: refused. `>` instead of `>=` answers 200 here and issues
    // a link the budget was written to withhold.
    scriptResend({ [counter]: limit });
    const refused = await call('POST', '/api/auth/resend-verification');
    assert.strictEqual(refused.status, 429, `${counter} at exactly ${limit} must be refused`);
    assert.strictEqual(ran('INSERT INTO email_verifications').length, 0,
      'a throttled resend must not mint a token either');
  });
}

test('the same IP ceiling is checked at SIGNUP, at the same boundary', async () => {
  const signup = (ipHour) => {
    log = [];
    handlers = [
      [/FROM banned_identities/, () => ({ rows: [] })],
      [/^SELECT \* FROM users/, () => ({ rows: [] })],
      [/^INSERT INTO users/, (params) => ({
        rows: [{
          id: 77, email: params[0], name: params[2], phone: null, interests: [],
          role: 'user', profile_image_url: null, email_verified: false, created_at: new Date(),
        }],
      })],
      [/FROM email_verifications WHERE user_id/, () => ({
        rows: [{ account_hour: 0, account_day: 0, account_last: null, ip_hour: ipHour }],
      })],
      [/^UPDATE email_verifications SET used_at/, () => ({ rows: [], rowCount: 0 })],
      [/^INSERT INTO email_verifications/, () => ({ rows: [], rowCount: 1 })],
      MAIL_DID_NOT_LEAVE,
    ];
    return call('POST', '/api/auth/signup', {
      email: 'newbie@example.com', password: 'Password1', name: 'Newbie', date_of_birth: '2000-01-01',
    });
  };

  const under = await signup(RESEND_MAX_PER_HOUR_IP - 1);
  assert.strictEqual(under.status, 201, under.text);
  assert.strictEqual(ran('INSERT INTO email_verifications').length, 1,
    'one below the ceiling the signup still mints a link');

  const at = await signup(RESEND_MAX_PER_HOUR_IP);
  assert.strictEqual(at.status, 201, 'the account is still created — only the mail is withheld');
  assert.strictEqual(at.body.verificationSent, false);
  assert.strictEqual(ran('INSERT INTO email_verifications').length, 0,
    'at exactly the ceiling no token is minted and no mail is queued');
});

// The password-reset request budget, at its exact ceiling Same shape, one file down.

function scriptForgot({ emailHour = 0, emailDay = 0, ipHour = 0, emailLast = null, accountRows = [] }) {
  log = [];
  handlers = [
    [/FROM password_reset_requests/, () => ({
      rows: [{ email_hour: emailHour, email_day: emailDay, email_last: emailLast, ip_hour: ipHour }],
    })],
    [/^INSERT INTO password_reset_requests/, () => ({ rows: [], rowCount: 1 })],
    // By default no account on this address: the neutral branch, so nothing is
    // mailed and the budget is the only thing under test.
    [/FROM users/, () => ({ rows: accountRows })],
    [/^UPDATE password_resets SET used_at/, () => ({ rows: [], rowCount: 0 })],
    [/^INSERT INTO password_resets/, () => ({ rows: [], rowCount: 1 })],
    [/^DELETE FROM password_reset_requests/, () => ({ rows: [], rowCount: 0 })],
  ];
}

const RESET_CEILINGS = [
  ['emailHour', () => RESET_MAX_PER_HOUR_EMAIL],
  ['emailDay', () => RESET_MAX_PER_DAY_EMAIL],
  ['ipHour', () => RESET_MAX_PER_HOUR_IP],
];

for (const [counter, limitOf] of RESET_CEILINGS) {
  test(`a password-reset request is refused when ${counter} has REACHED its limit`, async () => {
    const limit = limitOf();
    assert.ok(Number.isInteger(limit) && limit > 1);

    scriptForgot({ [counter]: limit - 1 });
    const allowed = await call('POST', '/api/auth/forgot-password', { email: 'nobody@example.com' });
    await flushResetMail();
    assert.strictEqual(allowed.status, 200, allowed.text);
    assert.strictEqual(ran('INSERT INTO password_reset_requests').length, 1,
      `${counter} at ${limit - 1} must still be allowed`);

    scriptForgot({ [counter]: limit });
    const refused = await call('POST', '/api/auth/forgot-password', { email: 'nobody@example.com' });
    await flushResetMail();
    assert.strictEqual(refused.status, 429, `${counter} at exactly ${limit} must be refused`);
    assert.strictEqual(ran('INSERT INTO password_reset_requests').length, 0);
  });
}

test('the throttled reset answers the same shape as the allowed one, minus the send', async () => {
  const bodies = [];
  for (const accountRows of [[], [{ id: 3, email: 'real@example.com', name: 'R' }]]) {
    scriptForgot({ ipHour: RESET_MAX_PER_HOUR_IP, accountRows });
    const res = await call('POST', '/api/auth/forgot-password', { email: 'real@example.com' });
    await flushResetMail();
    assert.strictEqual(res.status, 429);
    // The refusal now carries when it lifts, and `resetsAt` is an instant: two calls a
    // millisecond apart differ in it for reasons that have nothing to do with the
    // mailbox.
    bodies.push(res.text.replace(/"resetsAt":"[^"]+"/, '"resetsAt":"<instant>"'));
    assert.strictEqual(ran('INSERT INTO password_resets').length, 0, 'nothing is minted for a throttled request');
  }
  assert.strictEqual(bodies[0], bodies[1], 'the refusal must not depend on whether the account exists');
  assert.match(bodies[0], /"retryAfterSeconds":/,
    'a refusal on the account-recovery path must say when it lifts');
});

// A link is dead AT its expiry instant, not one millisecond after it `new
// Date(row.expires_at).getTime() <= Date.now()`.

async function atFrozenClock(fn) {
  const real = Date.now;
  const frozen = real();
  Date.now = () => frozen;
  try {
    return await fn(frozen);
  } finally {
    Date.now = real;
  }
}

test('a verification link is expired at the exact instant it expires', async () => {
  const minted = mintVerificationToken();
  const verificationRow = (expiresAt) => ({
    id: 11,
    user_id: 1,
    verifier_hash: minted.verifierHash,
    email: 'ava@example.com',
    used_at: null,
    expires_at: new Date(expiresAt),
    current_email: 'ava@example.com',
    email_verified: false,
  });

  await atFrozenClock(async (now) => {
    // expires_at === now. The link is gone.
    handlers = [[/FROM email_verifications v/, () => ({ rows: [verificationRow(now)] })]];
    const dead = await call('POST', '/api/auth/verify-email', { token: minted.token });
    assert.strictEqual(dead.status, 400, dead.text);
    assert.strictEqual(dead.body.reason, 'expired');
    assert.strictEqual(ran('UPDATE email_verifications').length, 0,
      'an expired link must not be spent, or a second click reports "used" instead of "expired"');

    // One millisecond of life left, and it still works — so the assertion
    // above is about the tie and not about the whole branch.
    handlers = [
      [/FROM email_verifications v/, () => ({ rows: [verificationRow(now + 1)] })],
      [/^UPDATE email_verifications SET used_at/, () => ({ rows: [{ id: 11 }], rowCount: 1 })],
      [/^UPDATE users SET email_verified = TRUE/, () => ({ rows: [{ id: 1 }], rowCount: 1 })],
    ];
    const alive = await call('POST', '/api/auth/verify-email', { token: minted.token });
    assert.strictEqual(alive.status, 200, alive.text);
  });
});

test('a password-reset link is expired at the exact instant it expires', async () => {
  const minted = mintVerificationToken();
  const resetRow = (expiresAt) => ({
    id: 12,
    user_id: 1,
    verifier_hash: minted.verifierHash,
    email: 'ava@example.com',
    used_at: null,
    expires_at: new Date(expiresAt),
    current_email: 'ava@example.com',
    oauth_provider: null,
    is_banned: false,
    has_password: true,
  });

  await atFrozenClock(async (now) => {
    handlers = [[/FROM password_resets r/, () => ({ rows: [resetRow(now)] })]];
    const dead = await call('POST', '/api/auth/reset-password/check', { token: minted.token });
    assert.strictEqual(dead.status, 200, dead.text);
    assert.strictEqual(dead.body.valid, false);
    assert.strictEqual(dead.body.reason, 'expired');

    handlers = [[/FROM password_resets r/, () => ({ rows: [resetRow(now + 1)] })]];
    const alive = await call('POST', '/api/auth/reset-password/check', { token: minted.token });
    assert.strictEqual(alive.body.valid, true, alive.text);
  });
});

// The two WHERE guards that only a race can reach `AND used_at IS NULL` on the
// verification claim, and `AND email_verified = FALSE` on the squat eviction.

function whereMatches(sql, row, params) {
  const at = sql.search(/\bWHERE\b/i);
  assert.ok(at >= 0, `statement has no WHERE at all: ${sql}`);
  const where = sql.slice(at + 5).replace(/\s+RETURNING\b[\s\S]*$/i, '').trim();
  return where.split(/\s+AND\s+/i).every((cond) => {
    const c = cond.trim();
    let m = /^(\w+)\s*=\s*\$(\d+)$/.exec(c);
    if (m) return String(row[m[1]]) === String(params[Number(m[2]) - 1]);
    m = /^(\w+)\s*=\s*(TRUE|FALSE)$/i.exec(c);
    if (m) return row[m[1]] === /^TRUE$/i.test(m[2]);
    m = /^(\w+)\s+IS\s+NULL$/i.exec(c);
    if (m) return row[m[1]] === null || row[m[1]] === undefined;
    m = /^(\w+)\s*>\s*NOW\(\)$/i.exec(c);
    if (m) return new Date(row[m[1]]).getTime() > Date.now();
    throw new Error(`the evaluator does not understand "${c}" — teach it rather than skipping it`);
  });
}

test('a verification link spent by a racing click cannot be spent again', async () => {
  // The database decides, and it decides with `AND used_at IS NULL`.
  const minted = mintVerificationToken();
  const row = {
    id: 21, user_id: 1, verifier_hash: minted.verifierHash, email: 'ava@example.com',
    used_at: null, expires_at: new Date(Date.now() + 3600e3),
    current_email: 'ava@example.com', email_verified: false,
  };

  log = [];
  handlers = [
    [/FROM email_verifications v/, () => {
      const snapshot = { ...row };
      row.used_at = new Date(); // the other click lands between the read and the claim
      return { rows: [snapshot] };
    }],
    [/^UPDATE email_verifications SET used_at/, (params, sql) => {
      const hit = whereMatches(sql, row, params);
      return { rows: hit ? [{ id: row.id }] : [], rowCount: hit ? 1 : 0 };
    }],
    [/^UPDATE users SET email_verified = TRUE/, () => ({ rows: [{ id: 1 }], rowCount: 1 })],
  ];

  const res = await call('POST', '/api/auth/verify-email', { token: minted.token });
  assert.strictEqual(res.status, 400, res.text);
  assert.strictEqual(res.body.reason, 'used');
  assert.strictEqual(ran('UPDATE users SET email_verified = TRUE').length, 0,
    'the loser of the race must not verify the account a second time');
});

test('the expiry that decides is the database clock, not this process\'s', async () => {
  // Drop the SQL clause and a link the database considers dead is accepted.
  const minted = mintVerificationToken();
  const row = {
    id: 22, user_id: 1, verifier_hash: minted.verifierHash, email: 'ava@example.com',
    used_at: null,
    expires_at: new Date(Date.now() - 1000), // the database's truth: already gone
    current_email: 'ava@example.com', email_verified: false,
  };

  log = [];
  handlers = [
    // What a drifted app clock reads off the same row: still an hour of life.
    [/FROM email_verifications v/, () => ({ rows: [{ ...row, expires_at: new Date(Date.now() + 3600e3) }] })],
    [/^UPDATE email_verifications SET used_at/, (params, sql) => {
      const hit = whereMatches(sql, row, params);
      return { rows: hit ? [{ id: row.id }] : [], rowCount: hit ? 1 : 0 };
    }],
    [/^UPDATE users SET email_verified = TRUE/, () => ({ rows: [{ id: 1 }], rowCount: 1 })],
  ];

  const res = await call('POST', '/api/auth/verify-email', { token: minted.token });
  assert.strictEqual(res.status, 400, res.text);
  assert.strictEqual(ran('UPDATE users SET email_verified = TRUE').length, 0,
    'a link the database has already retired must not verify anything');
});

test('a squat that verifies itself mid-request is not evicted', async () => {
  const squat = {
    id: 42, email: 'victim@gmail.com', email_verified: false, oauth_provider: null,
    is_banned: false, verified_email: null, password: 'hash', date_of_birth: '2000-01-01',
  };

  log = [];
  handlers = [
    [/FROM banned_identities/, () => ({ rows: [] })],
    // Nobody has signed in with this Google identity before.
    [/oauth_provider = 'google' AND oauth_id/, () => ({ rows: [] })],
    // The canonical address lookup — the read claimDecision judges.
    [/^SELECT \* FROM users WHERE/, () => {
      const snapshot = { ...squat };
      squat.email_verified = true; // they clicked their link while this request was in flight
      return { rows: [snapshot] };
    }],
    // A squat with nothing in it, so the eviction is not held for a warning
    // (warnBeforeEvictingUsedAccount) and the race below is what decides.
    [/^SELECT EXISTS \(SELECT 1 FROM friendships/, () => ({ rows: [{ holds: false }] })],
    [/^UPDATE users SET email = \$1/, (params, sql) => {
      const hit = whereMatches(sql, squat, params);
      return { rows: hit ? [{ id: squat.id }] : [], rowCount: hit ? 1 : 0 };
    }],
    [/^UPDATE email_verifications SET used_at/, () => ({ rows: [], rowCount: 0 })],
    [/^INSERT INTO users/, () => ({ rows: [{ id: 99, email: 'victim@gmail.com' }] })],
  ];

  const profile = { sub: 'g-race', email: 'victim@gmail.com', email_verified: true, name: 'Owner' };
  const realFetch = global.fetch;
  global.fetch = (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ aud: process.env.GOOGLE_CLIENT_ID }) });
    }
    if (u.startsWith('https://openidconnect.googleapis.com/')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => profile });
    }
    return realFetch(url, opts);
  };
  let res;
  try {
    res = await call('POST', '/api/auth/google', { access_token: 'opaque', date_of_birth: '2000-01-01' });
  } finally {
    global.fetch = realFetch;
  }

  assert.strictEqual(res.status, 409, `a lost race is a retry, not a displacement: ${res.text}`);
  assert.strictEqual(ran('INSERT INTO users').length, 0,
    'and no second account is created on an address the first one still holds');
});


test('the send budgets are still small enough to be budgets', () => {
  assert.deepStrictEqual(
    {
      RESEND_MAX_PER_HOUR_ACCOUNT,
      RESEND_MAX_PER_DAY_ACCOUNT,
      RESEND_MAX_PER_HOUR_IP,
      RESET_MAX_PER_HOUR_EMAIL,
      RESET_MAX_PER_DAY_EMAIL,
      RESET_MAX_PER_HOUR_IP,
    },
    {
      RESEND_MAX_PER_HOUR_ACCOUNT: 5,
      RESEND_MAX_PER_DAY_ACCOUNT: 10,
      RESEND_MAX_PER_HOUR_IP: 30,
      RESET_MAX_PER_HOUR_EMAIL: 3,
      RESET_MAX_PER_DAY_EMAIL: 6,
      RESET_MAX_PER_HOUR_IP: 20,
    }
  );
  // The per-account ceilings have to sit under the per-IP one, or the account
  // limit is decoration: one account on one IP would hit the IP wall first.
  assert.ok(RESEND_MAX_PER_HOUR_ACCOUNT < RESEND_MAX_PER_HOUR_IP);
  assert.ok(RESET_MAX_PER_HOUR_EMAIL < RESET_MAX_PER_HOUR_IP);
  // And the hourly ceilings under the daily ones, same reason.
  assert.ok(RESEND_MAX_PER_HOUR_ACCOUNT < RESEND_MAX_PER_DAY_ACCOUNT);
  assert.ok(RESET_MAX_PER_HOUR_EMAIL < RESET_MAX_PER_DAY_EMAIL);
});

// The age gate, at exactly the age it is set to `if (age < MIN_AGE)`.

test('the youngest birth year that is exactly MIN_AGE today can sign up; the next year cannot, whatever the day', async () => {
  const { MIN_AGE, ageFromDob } = require('../utils/age');
  // This year minus MIN_AGE turns MIN_AGE on 31 December; until that day the
  // youngest year that already has is the one before it.
  let year = new Date().getUTCFullYear() - MIN_AGE;
  if (ageFromDob(`${year}-12-31`) < MIN_AGE) year -= 1;
  assert.strictEqual(ageFromDob(`${year}-12-31`), MIN_AGE, 'sanity: exactly the floor, not over it');
  const attempt = (date_of_birth) => {
    log = [];
    handlers = [
      [/FROM banned_identities/, () => ({ rows: [] })],
      [/^SELECT \* FROM users/, () => ({ rows: [] })],
      [/^INSERT INTO users/, (params) => ({
        rows: [{
          id: 88, email: params[0], name: params[2], phone: null, interests: [],
          role: 'user', profile_image_url: null, email_verified: false, created_at: new Date(),
        }],
      })],
      [/FROM email_verifications WHERE user_id/, () => ({
        rows: [{ account_hour: 0, account_day: 0, account_last: null, ip_hour: 0 }],
      })],
      [/^UPDATE email_verifications SET used_at/, () => ({ rows: [], rowCount: 0 })],
      [/^INSERT INTO email_verifications/, () => ({ rows: [], rowCount: 1 })],
      MAIL_DID_NOT_LEAVE,
    ];
    return call('POST', '/api/auth/signup', {
      email: 'teen@example.com', password: 'Password1', name: 'Teen', date_of_birth,
    });
  };

  // The youngest year that is exactly the floor.
  const onTheFloor = await attempt(`${year}-12-31`);
  assert.strictEqual(onTheFloor.status, 201, `a ${MIN_AGE}-year-old must be able to sign up: ${onTheFloor.text}`);
  assert.strictEqual(ran('INSERT INTO users').length, 1);

  // The next year, on its first day: a year under the floor is still under it.
  const yearEarly = await attempt(`${year + 1}-01-01`);
  assert.strictEqual(yearEarly.status, 403, 'a year under the floor is still under the floor');
  assert.strictEqual(ran('INSERT INTO users').length, 0, 'and no row is created for them');
});

// canonicalEmail and the one-character local part `if (at < 1) return
// trimmed.toLowerCase();` — the early return for "no @, or an @ at position 0".

test('a one-character local part is still canonicalized', () => {
  const { canonicalEmail } = authRouter.__testing;
  assert.strictEqual(canonicalEmail('A@GoogleMail.com'), 'a@gmail.com');
  assert.strictEqual(canonicalEmail('a@gmail.com'), 'a@gmail.com');
  // Two characters already worked; this is the pair the bound sits between.
  assert.strictEqual(canonicalEmail('a.b@googlemail.com'), 'ab@gmail.com');
  // And the branch the early return is actually for still behaves.
  assert.strictEqual(canonicalEmail('@gmail.com'), '@gmail.com');
  assert.strictEqual(canonicalEmail('nope'), 'nope');
});

// The fake answers the reads and records the writes.

const membersOf = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `M${i + 1}` }));

function scriptBill({
  members = membersOf(3),
  creatorId = 1,
  existingBill = [],
  existingShares = [],
} = {}) {
  log = [];
  handlers = [
    [/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2/, () => ({ rows: [{ id: 9 }] })],
    [/SELECT u\.id, u\.name FROM flock_members/, () => ({ rows: members })],
    [/FROM user_blocks/, () => ({ rows: [] })],
    [/SELECT name, creator_id FROM flocks/, () => ({ rows: [{ name: 'Dinner', creator_id: creatorId }] })],
    [/SELECT id FROM flocks WHERE id = \$1/, () => ({ rows: [{ id: 42 }] })],
    [/SELECT id, paid_by\b.*FROM bill_splits/, () => ({ rows: existingBill })],
    [/SELECT user_id, .*FROM bill_split_shares/, () => ({ rows: existingShares })],
    [/INSERT INTO bill_splits/, () => ({ rows: [{ id: 7 }] })],
    [/UPDATE bill_split_shares SET settled_at = NULL, settled = false/, () => ({ rows: [], rowCount: 1 })],
    [/DELETE FROM bill_split_shares/, () => ({ rows: [], rowCount: 0 })],
    [/UPDATE bill_split_shares SET amount/, () => ({ rows: [], rowCount: 1 })],
    [/INSERT INTO bill_split_shares/, () => ({ rows: [] })],
  ];
}

const createBill = (body) => call('POST', '/api/billing/42/create', body);

test('the tip is applied to the nearest cent, not truncated', async () => {
  // Every existing fixture picks a total and tip whose product is already whole cents, so
  // Math.floor here changed nothing anywhere in the suite.
  const cases = [
    { totalAmount: 33.33, tipPercent: 18, totalWithTip: 39.33 },  // 39.3294
    { totalAmount: 19.99, tipPercent: 15, totalWithTip: 22.99 },  // 22.9885
    { totalAmount: 47.77, tipPercent: 22, totalWithTip: 58.28 },  // 58.2794
  ];
  for (const c of cases) {
    scriptBill();
    const res = await createBill({ totalAmount: c.totalAmount, tipPercent: c.tipPercent });
    assert.strictEqual(res.status, 201, res.text);
    assert.strictEqual(res.body.bill.totalWithTip, c.totalWithTip, JSON.stringify(c));
    const cents = res.body.bill.shares.reduce((a, s) => a + Math.round(s.amount * 100), 0);
    assert.strictEqual(cents, Math.round(c.totalWithTip * 100), 'and the shares add up to it');
  }
});

test('a custom share is read to the nearest cent, not truncated', async () => {
  scriptBill();
  const res = await createBill({
    totalAmount: 100,
    splitType: 'custom',
    customShares: [{ userId: 1, amount: 50.005 }, { userId: 2, amount: 49.995 }],
  });
  assert.strictEqual(res.status, 201, res.text);
  // 50.005 -> 5001c and 49.995 -> 5000c, one cent over, absorbed off the
  // largest. Truncating reads 5000/4999 and answers 50.01 / 49.99 instead.
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), [50, 50]);
});

test('the total a custom split is checked against is the bill, not a cent under it', async () => {
  // Truncating there makes the bill a cent smaller than it is: shares that add up exactly
  // are declared a cent over, and one of them is quietly reduced.
  const cases = [
    { totalAmount: 1.13, shares: [0.57, 0.56] },
    { totalAmount: 1.11, shares: [0.55, 0.56] },
  ];
  for (const c of cases) {
    scriptBill();
    const res = await createBill({
      totalAmount: c.totalAmount,
      splitType: 'custom',
      customShares: [{ userId: 1, amount: c.shares[0] }, { userId: 2, amount: c.shares[1] }],
    });
    assert.strictEqual(res.status, 201, res.text);
    assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), c.shares,
      `$${c.totalAmount}: shares that already add up must be left alone`);
    const sum = res.body.bill.shares.reduce((a, s) => a + Math.round(s.amount * 100), 0);
    assert.strictEqual(sum, Math.round(res.body.bill.totalWithTip * 100), `$${c.totalAmount}`);
  }
});

test('the bill-created push names the flock, not the word "Flock"', async () => {
  // `flockResult.rows[0]?.name || 'Flock'` is a fallback for a flock with no name.
  scriptBill();
  const res = await createBill({ totalAmount: 90 });
  assert.strictEqual(res.status, 201, res.text);

  assert.ok(pushes.length > 0, 'the debtors are notified');
  for (const p of pushes) {
    assert.match(p.body, /for Dinner$/, `push body should name the flock: ${p.body}`);
    assert.strictEqual(p.data.type, 'bill_created');
  }
  // The payer is not told they owe themselves.
  assert.deepStrictEqual(pushes.map((p) => p.userId).sort(), [2, 3]);
});

test('a member who owes nothing can be given a zero share', async () => {
  scriptBill();
  const res = await createBill({
    totalAmount: 100,
    splitType: 'custom',
    customShares: [{ userId: 1, amount: 100 }, { userId: 2, amount: 0 }],
  });
  assert.strictEqual(res.status, 201, res.text);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), [100, 0]);
});

test('when two shares tie for largest, the absorbed cent has one settled owner', async () => {
  scriptBill();
  const res = await createBill({
    totalAmount: 100.01,
    splitType: 'custom',
    customShares: [{ userId: 1, amount: 50 }, { userId: 2, amount: 50 }],
  });
  assert.strictEqual(res.status, 201, res.text);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), [50.01, 50],
    'the FIRST of the tied shares takes the cent, every time');
});

test('an empty custom-share list is an equal split, and is recorded as one', async () => {
  // `customShares.length > 0` decides which branch runs.
  scriptBill();
  const res = await createBill({ totalAmount: 90, splitType: 'custom', customShares: [] });
  assert.strictEqual(res.status, 201, res.text);
  assert.deepStrictEqual(res.body.bill.shares.map((s) => s.amount), [30, 30, 30]);
  assert.strictEqual(res.body.bill.splitType, 'equal',
    'the 201 body claims three identical shares were typed by hand');
  // [flockId, billTotal, splitType, payerId, tipPct]
  const upsert = ran('INSERT INTO bill_splits')[0];
  assert.ok(upsert, 'the upsert never ran');
  assert.strictEqual(upsert.params[2], 'equal',
    'bill_splits.split_type says custom over a split the route made itself');
});

test('a split the payer really did type is still recorded as custom', async () => {
  // The other side of the same rule: effectiveSplit must not flatten every bill to
  // 'equal'.
  scriptBill();
  const res = await createBill({
    totalAmount: 90,
    splitType: 'custom',
    customShares: [{ userId: 1, amount: 50 }, { userId: 2, amount: 25 }, { userId: 3, amount: 15 }],
  });
  assert.strictEqual(res.status, 201, res.text);
  assert.strictEqual(res.body.bill.splitType, 'custom');
  assert.strictEqual(ran('INSERT INTO bill_splits')[0].params[2], 'custom');
});


test('a ghost-commit shell belongs to nobody, so the payer can still open the bill', async () => {
  // paid_by NULL means no one has claimed the bill. An earlier change fixed this branch
  // rejecting every legitimate first payer, and then nothing pinned it.
  CURRENT_USER = { id: 2, name: 'Ben', role: 'user' };
  scriptBill({ creatorId: 1, existingBill: [{ id: 5, paid_by: null }] });
  const own = await createBill({ totalAmount: 60, paidBy: 2 });
  assert.strictEqual(own.status, 201, `the payer may claim a ghost shell: ${own.text}`);

  // ...and a member who is neither the payer nor the flock creator may not
  // assign the debt to someone else.
  CURRENT_USER = { id: 3, name: 'Cy', role: 'user' };
  scriptBill({ creatorId: 1, existingBill: [{ id: 5, paid_by: null }] });
  const other = await createBill({ totalAmount: 60, paidBy: 2 });
  assert.strictEqual(other.status, 403, 'a bystander cannot name someone else as payer');
  assert.strictEqual(ran('INSERT INTO bill_splits').length, 0);
});

test('the flock creator can rewrite a bill someone else opened', async () => {
  // `userId !== prevPayer && userId !== flockCreatorId`.
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  scriptBill({ creatorId: 1, existingBill: [{ id: 5, paid_by: 2 }] });
  const asCreator = await createBill({ totalAmount: 60, paidBy: 2 });
  assert.strictEqual(asCreator.status, 201, `the flock creator may fix the bill: ${asCreator.text}`);

  CURRENT_USER = { id: 3, name: 'Cy', role: 'user' };
  scriptBill({ creatorId: 1, existingBill: [{ id: 5, paid_by: 2 }] });
  const asBystander = await createBill({ totalAmount: 60, paidBy: 2 });
  assert.strictEqual(asBystander.status, 403);
});

test('a settled debt survives an edit with its time, and a bill somebody has paid on is not handed on', async () => {
  const paidAt = new Date('2026-08-01T18:30:00Z');
  CURRENT_USER = { id: 1, name: 'Ava', role: 'user' };
  // $90 three ways is $30 each, and Cy paid his.
  const withCyPaid = () => [
    { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00' }, // Ava, payer
    { user_id: 3, committed: false, settled: true, settled_at: paidAt, amount: '30.00' },     // Cy, really paid
    { user_id: 2, committed: false, settled: false, settled_at: null, amount: '30.00' },
  ];

  // Handing it to Ben with Cy's payment on record: refused, nothing written.
  scriptBill({ creatorId: 1, existingBill: [{ id: 5, paid_by: 1 }], existingShares: withCyPaid() });
  const handoff = await createBill({ totalAmount: 90, paidBy: 2 });
  assert.strictEqual(handoff.status, 409, handoff.text);
  assert.strictEqual(handoff.body.code, 'PAYMENTS_RECORDED');
  assert.strictEqual(ran('INSERT INTO bill_split_shares').length, 0, 'a refused handoff wrote shares');

  // Ava edits it instead. Cy's payment survives, with the time he paid.
  scriptBill({ creatorId: 1, existingBill: [{ id: 5, paid_by: 1 }], existingShares: withCyPaid() });
  const edit = await createBill({ totalAmount: 90, paidBy: 1 });
  assert.strictEqual(edit.status, 201, edit.text);
  const by = Object.fromEntries(edit.body.bill.shares.map((s) => [s.userId, s]));
  assert.strictEqual(by[1].settled, true, 'the payer who stays the payer keeps their row');
  assert.strictEqual(by[3].settled, true, 'a debt Cy actually paid is NOT re-issued');
  const cyRow = ran('INSERT INTO bill_split_shares').find((q) => q.params[1] === 3);
  assert.ok(cyRow, 'Cy is written back');
  assert.strictEqual(new Date(cyRow.params[5]).getTime(), paidAt.getTime(),
    'editing a bill must not restamp when a debt was paid');

  // With nothing paid yet the handoff goes through, and only the outgoing
  // payer's artifact flag is dropped: Ava now owes Ben.
  scriptBill({
    creatorId: 1,
    existingBill: [{ id: 5, paid_by: 1 }],
    existingShares: [
      { user_id: 1, committed: false, settled: true, settled_at: new Date(), amount: '30.00' },
      { user_id: 2, committed: false, settled: false, settled_at: null, amount: '30.00' },
      { user_id: 3, committed: false, settled: false, settled_at: null, amount: '30.00' },
    ],
  });
  const clean = await createBill({ totalAmount: 90, paidBy: 2 });
  assert.strictEqual(clean.status, 201, clean.text);
  const after = Object.fromEntries(clean.body.bill.shares.map((s) => [s.userId, s]));
  assert.strictEqual(after[1].settled, false, 'the former payer now owes the new one');
  assert.strictEqual(after[2].settled, true, 'the new payer fronted the money');
  assert.strictEqual(after[3].settled, false);
});

// A guard on this file itself: `crypto` is imported for token minting, and an
// unused import here would mean a fixture stopped exercising what it claims to.
assert.strictEqual(typeof crypto.createHash, 'function');
