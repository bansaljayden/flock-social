// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { fakeProviders, serveBursts } = require('./helpers/toSocialSignIn');

// Apple's code exchange, with a fault injector.
let appleIsConfigured = false;
let appleExchangeFailures = 0;
let appleExchangeCalls = 0;
const { google, googleToken, appleToken } = fakeProviders('oauth-replay-atomicity', {
  isConfigured: () => appleIsConfigured,
  exchangeAppleCode: async () => {
    appleExchangeCalls += 1;
    await new Promise((r) => setImmediate(r));
    if (appleExchangeFailures > 0) {
      appleExchangeFailures -= 1;
      throw new Error('simulated Apple token endpoint outage');
    }
    return { refresh_token: `refresh-${appleExchangeCalls}` };
  },
});

const pool = require('../config/database');
const authRouter = require('../routes/auth');
const {
  oauthIdentityWasUsed, markOauthIdentityUsed,
  claimOauthIdentity, releaseOauthIdentityClaim,
  canonicalEmail,
} = authRouter.__testing;

function authSource() {
  return fs.readFileSync(path.join(__dirname, '..', 'routes', 'auth.js'), 'utf8');
}
// routes/auth.js with comments stripped: the comments NAME the calls some of
// these assertions forbid, which is what makes them good comments.
function authCode() {
  return authSource()
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

let users = [];
let nextUserId = 1;
let statements = [];
let queryFailures = 0;   // fault injector: N next queries throw

pool.query = async (text, params = []) => {
  const sql = String(text).replace(/\s+/g, ' ').trim();
  statements.push(sql);
  await new Promise((r) => setImmediate(r));

  // linkWaitlistConversion is fire-and-forget marketing bookkeeping riding every
  // successful signup.
  if (sql.startsWith('UPDATE waitlist SET converted_user_id')) return { rows: [], rowCount: 0 };

  if (queryFailures > 0) {
    queryFailures -= 1;
    throw new Error('simulated database blip');
  }

  if (/oauth_provider = 'google' AND oauth_id/.test(sql)) {
    return { rows: users.filter((u) => u.oauth_provider === 'google' && u.oauth_id === params[0]) };
  }
  if (/oauth_provider = 'apple' AND oauth_id/.test(sql)) {
    return { rows: users.filter((u) => u.oauth_provider === 'apple' && u.oauth_id === params[0]) };
  }
  if (sql.startsWith('SELECT * FROM users') && /split_part/.test(sql)) {
    const hit = users.find((u) => canonicalEmail(u.email) === canonicalEmail(params[0])) || null;
    return { rows: hit ? [hit] : [] };
  }
  if (sql.startsWith('INSERT INTO users')) {
    const google = /'google'/.test(sql);
    const row = google
      ? {
        id: nextUserId++, token_version: 0, is_banned: false, password: null,
        email: params[0], name: params[1], oauth_provider: 'google', oauth_id: params[2],
        profile_image_url: null, date_of_birth: params[3],
        email_verified: true, verified_email: params[4],
      }
      : {
        id: nextUserId++, token_version: 0, is_banned: false, password: null,
        email: params[0], name: params[1], oauth_provider: 'apple', oauth_id: params[2],
        apple_refresh_token: null, date_of_birth: params[3],
        email_verified: true, verified_email: params[4],
      };
    users.push(row);
    return { rows: [row], rowCount: 1 };
  }
  if (sql.startsWith('UPDATE users SET apple_refresh_token')) {
    const row = users.find((u) => u.id === params[1]);
    if (row) row.apple_refresh_token = params[0];
    return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
  }
  if (sql.startsWith('SELECT 1 FROM banned_identities')) return { rows: [] };
  if (sql.startsWith('DELETE FROM banned_identities')) return { rows: [], rowCount: 0 };
  if (sql.startsWith('UPDATE users SET date_of_birth')) {
    const row = users.find((u) => u.id === params[1]);
    if (row) row.date_of_birth = params[0];
    return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
  }

  throw new Error(`unstubbed query: ${sql.slice(0, 140)}`);
};

const app = express();
app.use(express.json());
app.set('io', { in: () => ({ disconnectSockets: () => {} }) });
app.use('/api/auth', authRouter);

const post = serveBursts(app);

function reset() {
  users = [];
  nextUserId = 1;
  statements = [];
  google.verifyCalls = 0;
  queryFailures = 0;
  appleIsConfigured = false;
  appleExchangeFailures = 0;
  appleExchangeCalls = 0;
}

const DOB = { date_of_birth: '2000-01-01' };

let issuedAt = Math.floor(Date.now() / 1000);
const nextIat = () => (issuedAt += 30);

// The point of the exercise: fire them all WITHOUT awaiting in between, so the
// requests are genuinely in flight together rather than serialised by the test.
function fireTogether(n, makeRequest) {
  const inFlight = [];
  for (let i = 0; i < n; i += 1) inFlight.push(makeRequest(i));
  return Promise.all(inFlight);
}

const tally = (responses) => responses.reduce((acc, r) => {
  acc[r.status] = (acc[r.status] || 0) + 1;
  return acc;
}, {});

test('the window is real — check-then-record admits BOTH presentations', async () => {
  const key = `r4a1-window-${crypto.randomBytes(8).toString('hex')}`;
  const exp = Math.floor(Date.now() / 1000) + 600;

  const oldShape = async () => {
    if (oauthIdentityWasUsed(key)) return 'refused';
    await new Promise((r) => setImmediate(r));
    markOauthIdentityUsed(key, exp);
    return 'signed in';
  };

  const results = await Promise.all([oldShape(), oldShape()]);
  assert.deepStrictEqual(results, ['signed in', 'signed in'],
    'the exploit no longer reproduces under this harness, so every route test below proves nothing — fix the harness, do not delete this test');
  releaseOauthIdentityClaim(key);
  assert.strictEqual(oauthIdentityWasUsed(key), false);
});

test('claimOauthIdentity is ONE synchronous step — the second caller loses', async () => {
  const key = `r4a1-claim-${crypto.randomBytes(8).toString('hex')}`;
  const exp = Math.floor(Date.now() / 1000) + 600;

  const newShape = async () => {
    if (!claimOauthIdentity(key, exp)) return 'refused';
    await new Promise((r) => setImmediate(r));
    return 'signed in';
  };

  const results = await Promise.all([newShape(), newShape(), newShape(), newShape()]);
  assert.strictEqual(results.filter((r) => r === 'signed in').length, 1,
    'exactly one of four simultaneous claims may win');
  assert.strictEqual(results.filter((r) => r === 'refused').length, 3);
  releaseOauthIdentityClaim(key);
});

test('a released claim is usable again, and only the winner can release it', () => {
  const key = `r4a1-release-${crypto.randomBytes(8).toString('hex')}`;
  const exp = Math.floor(Date.now() / 1000) + 600;

  assert.strictEqual(claimOauthIdentity(key, exp), true, 'first claim wins');
  assert.strictEqual(claimOauthIdentity(key, exp), false, 'second claim loses');
  releaseOauthIdentityClaim(key);
  assert.strictEqual(oauthIdentityWasUsed(key), false, 'release hands the credential back');
  assert.strictEqual(claimOauthIdentity(key, exp), true, 'and it can be claimed again');
  releaseOauthIdentityClaim(key);

  assert.strictEqual(claimOauthIdentity(null, exp), false);
  assert.doesNotThrow(() => releaseOauthIdentityClaim(null));
});

test('two simultaneous Google presentations yield exactly one session and one 401', async () => {
  reset();
  const credential = googleToken({ sub: 'g-race2', email: 'race2@gmail.com' });

  const responses = await fireTogether(2, () => post('/api/auth/google', { credential, ...DOB }));

  assert.deepStrictEqual(tally(responses), { 200: 1, 401: 1 },
    `two in-flight presentations of one credential must not both mint a session (got ${JSON.stringify(responses.map((r) => r.status))})`);
  assert.strictEqual(responses.filter((r) => r.json().token).length, 1, 'exactly one session token');
  assert.strictEqual(users.length, 1, 'and exactly one account');
});

test('two simultaneous Apple presentations yield exactly one session and one 401', async () => {
  reset();
  const identityToken = appleToken({ sub: 'a-race2', email: 'race2@icloud.com' });

  const responses = await fireTogether(2, () => post('/api/auth/apple', { identityToken, ...DOB }));

  assert.deepStrictEqual(tally(responses), { 200: 1, 401: 1 },
    `two in-flight presentations of one identity token must not both mint a session (got ${JSON.stringify(responses.map((r) => r.status))})`);
  assert.strictEqual(responses.filter((r) => r.json().token).length, 1, 'exactly one session token');
  assert.strictEqual(users.length, 1, 'and exactly one account');
});

test('ten simultaneous presentations mint exactly one session — both providers', async () => {
  for (const provider of ['google', 'apple']) {
    reset();
    const body = provider === 'google'
      ? { credential: googleToken({ sub: 'g-race10', email: 'race10@gmail.com' }), ...DOB }
      : { identityToken: appleToken({ sub: 'a-race10', email: 'race10@icloud.com' }), ...DOB };

    const responses = await fireTogether(10, () => post(`/api/auth/${provider}`, body));

    assert.deepStrictEqual(tally(responses), { 200: 1, 401: 9 },
      `${provider}: ten in-flight presentations of one credential (got ${JSON.stringify(responses.map((r) => r.status))})`);
    assert.strictEqual(users.length, 1, `${provider}: no duplicate account`);

    // The whole point of the finding: a fresh `iat` is sudo-mode proof, so the
    // count of sessions minted IS the count of account deletions reachable.
    const tokens = responses.map((r) => r.json().token).filter(Boolean);
    assert.strictEqual(tokens.length, 1, `${provider}: one credential, one session`);
  }
});

test('an existing account is just as protected as a new one — both providers', async () => {
  for (const provider of ['google', 'apple']) {
    reset();
    // The victim signs in normally first, so the concurrent burst below takes
    // the short "found by oauth_id" path rather than the account-creation one.
    const sub = provider === 'google' ? 'g-existing' : 'a-existing';
    const email = provider === 'google' ? 'existing@gmail.com' : 'existing@icloud.com';
    const first = provider === 'google'
      ? { credential: googleToken({ sub, email, iat: nextIat() }), ...DOB }
      : { identityToken: appleToken({ sub, email, iat: nextIat() }), ...DOB };
    assert.strictEqual((await post(`/api/auth/${provider}`, first)).status, 200);

    const captured = provider === 'google'
      ? { credential: googleToken({ sub, email, iat: nextIat() }), ...DOB }
      : { identityToken: appleToken({ sub, email, iat: nextIat() }), ...DOB };
    const responses = await fireTogether(8, () => post(`/api/auth/${provider}`, captured));

    assert.deepStrictEqual(tally(responses), { 200: 1, 401: 7 },
      `${provider}: got ${JSON.stringify(responses.map((r) => r.status))}`);
    assert.strictEqual(users.length, 1);
  }
});

test('a needsDob refusal releases the claim — Google', async () => {
  reset();
  const credential = googleToken({ sub: 'g-nodob', email: 'nodob@gmail.com' });

  const refused = await post('/api/auth/google', { credential });
  assert.strictEqual(refused.status, 403);
  assert.strictEqual(refused.json().needsDob, true);
  assert.strictEqual(users.length, 0);

  const retry = await post('/api/auth/google', { credential, ...DOB });
  assert.strictEqual(retry.status, 200,
    'claiming up front without releasing turns a needsDob refusal into a permanent lockout');
  assert.ok(retry.json().token);
});

test('a needsDob refusal releases the claim — Apple', async () => {
  reset();
  const identityToken = appleToken({ sub: 'a-nodob', email: 'nodob@icloud.com' });

  const refused = await post('/api/auth/apple', { identityToken });
  assert.strictEqual(refused.status, 403);
  assert.strictEqual(refused.json().needsDob, true);
  assert.strictEqual(users.length, 0);

  const retry = await post('/api/auth/apple', { identityToken, ...DOB });
  assert.strictEqual(retry.status, 200,
    'claiming up front without releasing turns a needsDob refusal into a permanent lockout');
  assert.ok(retry.json().token);
});

test('the year 403 spends nothing, so the same Apple sheet can finish the account', async () => {
  reset();
  appleIsConfigured = true;
  const identityToken = appleToken({ sub: 'a-onesheet', email: 'onesheet@icloud.com' });
  const sheet = {
    identityToken,
    authorizationCode: 'apple-code-onesheet',
    fullName: { givenName: 'Sam', familyName: 'Lee' },
  };

  const refused = await post('/api/auth/apple', sheet);
  assert.strictEqual(refused.status, 403);
  assert.strictEqual(refused.json().needsDob, true);
  assert.strictEqual(refused.json().dobGranularity, 'year');
  assert.strictEqual(appleExchangeCalls, 0,
    'the code was exchanged before the date check, so the one-use code is gone and the retry must fail');
  assert.strictEqual(users.length, 0);

  const finished = await post('/api/auth/apple', {
    ...sheet, date_of_birth: '2000-12-31', dob_granularity: 'year',
  });
  assert.strictEqual(finished.status, 200);
  assert.ok(finished.json().token);
  assert.strictEqual(appleExchangeCalls, 1, 'the code is exchanged exactly once, on the post that creates the row');
  assert.strictEqual(users.length, 1);
  assert.strictEqual(users[0].name, 'Sam Lee', 'the name from the first sheet reaches the account');

  // And the finished credential is spent: the release on refusal did not make
  // a used one replayable.
  const replay = await post('/api/auth/apple', { ...sheet, date_of_birth: '2000-12-31', dob_granularity: 'year' });
  assert.strictEqual(replay.status, 401);
});

test('a simulated upstream/database blip releases the claim — both providers', async () => {
  for (const provider of ['google', 'apple']) {
    reset();
    const body = provider === 'google'
      ? { credential: googleToken({ sub: 'g-blip', email: 'blip@gmail.com' }), ...DOB }
      : { identityToken: appleToken({ sub: 'a-blip', email: 'blip@icloud.com' }), ...DOB };

    // The very next query throws, which is a 500 out of the handler's catch — the class
    // of failure the release half exists for.
    queryFailures = 1;
    const blip = await post(`/api/auth/${provider}`, body);
    assert.strictEqual(blip.status, 500, `${provider}: the injected fault must reach the catch`);
    assert.strictEqual(users.length, 0);

    const retry = await post(`/api/auth/${provider}`, body);
    assert.strictEqual(retry.status, 200,
      `${provider}: a transient failure must leave the credential usable`);
    assert.ok(retry.json().token);
  }
});

test("Apple's code-exchange 503 releases the claim", async () => {
  reset();
  appleIsConfigured = true;
  appleExchangeFailures = 1;
  const identityToken = appleToken({ sub: 'a-503', email: 'outage@icloud.com' });

  const outage = await post('/api/auth/apple', { identityToken, authorizationCode: 'apple-code-1', ...DOB });
  assert.strictEqual(outage.status, 503);
  assert.strictEqual(outage.json().token, undefined);

  const retry = await post('/api/auth/apple', { identityToken, authorizationCode: 'apple-code-1', ...DOB });
  assert.strictEqual(retry.status, 200,
    'an Apple outage must not cost the user their identity token');
  assert.ok(retry.json().token);
  assert.strictEqual(appleExchangeCalls, 2);
});

test('releasing on failure does not reopen the replay — the successful use still sticks', async () => {
  reset();
  const credential = googleToken({ sub: 'g-sticky', email: 'sticky@gmail.com' });

  // needsDob refusal (released), then a real sign-in (claim kept), then the
  // replay the whole mechanism exists to refuse.
  assert.strictEqual((await post('/api/auth/google', { credential })).status, 403);
  assert.strictEqual((await post('/api/auth/google', { credential, ...DOB })).status, 200);
  const replay = await post('/api/auth/google', { credential, ...DOB });
  assert.strictEqual(replay.status, 401, 'the release half must not make a spent credential replayable');
  assert.strictEqual(replay.json().token, undefined);
});

test('a genuinely new token for the same user still signs in — both providers', async () => {
  reset();
  for (const provider of ['google', 'apple']) {
    const sub = provider === 'google' ? 'g-next' : 'a-next';
    const email = provider === 'google' ? 'next@gmail.com' : 'next@icloud.com';
    const mint = () => (provider === 'google'
      ? { credential: googleToken({ sub, email, iat: nextIat() }), ...DOB }
      : { identityToken: appleToken({ sub, email, iat: nextIat() }), ...DOB });

    const first = await post(`/api/auth/${provider}`, mint());
    assert.strictEqual(first.status, 200);
    const second = await post(`/api/auth/${provider}`, mint());
    assert.strictEqual(second.status, 200, `${provider}: the next real sign-in must still work`);
    assert.strictEqual(second.json().user.id, first.json().user.id);
  }
});

test('claimOauthIdentity contains no await between the read and the write', () => {
  // Comment-stripped: the comment inside the function says the word "await",
  // which is exactly what makes it a useful comment.
  const src = authCode();
  const body = /function claimOauthIdentity\([\s\S]*?\)\s*\{([\s\S]*?)\n\}/.exec(src);
  assert.ok(body, 'claimOauthIdentity must exist as a named function');
  assert.ok(!/\bawait\b/.test(body[1]),
    'an await inside the claim reopens the window it exists to close');
  assert.ok(/oauthIdentityWasUsed\(/.test(body[1]) && /markOauthIdentityUsed\(/.test(body[1]),
    'the claim must be the check AND the record, not one of them');
});

test('neither handler still checks at the top and records at the bottom', () => {
  const code = authCode();

  // The check-then-record shape is gone: nothing outside claimOauthIdentity
  // calls the bare predicate, and nothing calls the bare recorder either.
  const bareChecks = (code.match(/if \(oauthIdentityWasUsed\(/g) || []).length;
  assert.strictEqual(bareChecks, 1,
    'oauthIdentityWasUsed is a predicate for claimOauthIdentity to use, not a gate for a handler to use');

  const bareRecords = (code.match(/^\s*markOauthIdentityUsed\(/gm) || []).length;
  assert.strictEqual(bareRecords, 1,
    'markOauthIdentityUsed must be called only from claimOauthIdentity — a second call site is a record separated from its check');

  // And every credential branch claims, then releases in a finally.
  assert.strictEqual((code.match(/if \(!claimOauthIdentity\(/g) || []).length, 3,
    'the Google credential branch, the Google access-token branch and the Apple handler must all claim');
  assert.strictEqual(
    (code.match(/if \(claimedIdentity && !identityClaimCommitted\) releaseOauthIdentityClaim\(claimedIdentity\);/g) || []).length, 2,
    'both handlers must release the claim on every path that is not a completed sign-in');
  // Tied to the release, not counted across the file.
  const releaseInFinally = /\} finally \{[^}]*?if \(claimedIdentity && !identityClaimCommitted\) releaseOauthIdentityClaim\(claimedIdentity\);/g;
  assert.strictEqual((code.match(releaseInFinally) || []).length, 2,
    'each release must be the body of a finally: enumerating a dozen refusal branches is how one gets missed');
});
