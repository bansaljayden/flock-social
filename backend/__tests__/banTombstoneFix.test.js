// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests';

const pool = require('../config/database');
const realQuery = pool.query;
const realConnect = pool.connect;

const usersRouter = require('../routes/users');
const {
  proofFailures,
  phoneChangeAttempts,
  emailChangeAttempts,
  BANNED_IDENTITY_MESSAGE,
} = usersRouter.__testing;
const { isIdentityBanned } = usersRouter;
const { UNVERIFIED_MESSAGE } = require('../middleware/auth');

// ── Fixture ──────────────────────────────────────────────────────────────────
const PASSWORD = 'CorrectHorse1';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4); // cheap rounds: this is a test

let USERS;
let tombstones;      // rows "written" to banned_identities
let sql;             // every statement the routes ran, in order
let unknown;         // statements the fixture did not model
let deletedUserIds;
// Ids whose ban "commits" between deleteAccount's first row fetch and the locked re-read
// inside the transaction.
let lateBan;

function reset() {
  USERS = {
    // verified_email matches email, so its address WAS proved and must be tombstoned on
    // deletion (the legitimate HIGH 1 case).
    10: {
      id: 10, email: 'proved@example.com', name: 'Proved', role: 'user',
      email_verified: true, verified_email: 'proved@example.com', is_banned: true,
      banned_at: new Date('2026-08-01T00:00:00Z'), token_version: 0, password: PASSWORD_HASH,
      phone: '(202) 555-0170', oauth_provider: null, oauth_id: null, apple_refresh_token: null, interests: [],
    },
    // UNVERIFIED banned password account squatting a victim's address.
    11: {
      id: 11, email: 'victim-squat@gmail.com', name: 'Squatter', role: 'user',
      email_verified: false, verified_email: null, is_banned: true,
      banned_at: new Date('2026-08-03T00:00:00Z'), token_version: 0, password: PASSWORD_HASH,
      phone: null, oauth_provider: null, oauth_id: null, apple_refresh_token: null, interests: [],
    },
    // VERIFIED banned account that proved its OWN mailbox and then moved onto a victim's
    // address.
    12: {
      id: 12, email: 'moved-onto-victim@gmail.com', name: 'Mover', role: 'user',
      email_verified: true, verified_email: 'attacker-own@gmail.com', is_banned: true,
      banned_at: new Date('2026-08-04T00:00:00Z'), token_version: 0, password: PASSWORD_HASH,
      phone: null, oauth_provider: null, oauth_id: null, apple_refresh_token: null, interests: [],
    },
    // UNVERIFIED, NOT banned password account. Used to prove the phone gate
    // (HIGH 2) and that name edits stay open to unverified accounts.
    13: {
      id: 13, email: 'unverified@example.com', name: 'Unverified', role: 'user',
      email_verified: false, verified_email: null, is_banned: false,
      banned_at: null, token_version: 0, password: PASSWORD_HASH,
      phone: null, oauth_provider: null, oauth_id: null, apple_refresh_token: null, interests: [],
    },
    // VERIFIED, NOT banned password account. The positive control: a legit
    // verified user can still set a fresh phone.
    14: {
      id: 14, email: 'verified@example.com', name: 'Verified', role: 'user',
      email_verified: true, verified_email: 'verified@example.com', is_banned: false,
      banned_at: null, token_version: 0, password: PASSWORD_HASH,
      phone: null, oauth_provider: null, oauth_id: null, apple_refresh_token: null, interests: [],
    },
  };
  tombstones = [];
  sql = [];
  unknown = [];
  deletedUserIds = [];
  lateBan = new Set();
  proofFailures.clearAll();
  phoneChangeAttempts.clearAll();
  // Process-global by design, so a test that does not clear it inherits the
  // previous test's count and fails somewhere unrelated.
  emailChangeAttempts.clearAll();
}
reset();

const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

function handle(text, params = []) {
  sql.push(text);
  const has = (s) => text.includes(s);

  // middleware/auth.js — the SELECT it dispatches on. Returns the full row, so
  // req.user.email_verified reflects the fixture (which HIGH 2 reads).
  if (has('is_banned, token_version FROM users WHERE id = $1')) {
    const u = USERS[params[0]];
    return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
  }
  // deleteAccount's account fetch (now trailing email_verified, verified_email).
  if (has('apple_refresh_token, is_banned, banned_at')) {
    const u = USERS[params[0]];
    if (u && has('FOR UPDATE') && lateBan.has(u.id)) {
      u.is_banned = true;
      u.banned_at = new Date();
    }
    return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
  }
  // PUT /profile's user fetch
  if (has('SELECT * FROM users WHERE id = $1')) {
    const u = USERS[params[0]];
    return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
  }
  // email uniqueness
  if (has('SELECT id FROM users WHERE LOWER(email)')) {
    const hit = Object.values(USERS).find(
      (u) => u.email.toLowerCase() === String(params[0]).toLowerCase() && u.id !== params[1]
    );
    return { rows: hit ? [{ id: hit.id }] : [], rowCount: hit ? 1 : 0 };
  }
  // phone uniqueness
  if (has('RIGHT(REGEXP_REPLACE(phone')) {
    const hit = Object.values(USERS).find((u) => u.id !== params[0] && u.phone && last10(u.phone) === params[1]);
    return { rows: hit ? [{ id: hit.id }] : [], rowCount: hit ? 1 : 0 };
  }
  if (has('UPDATE users')) {
    // Recognised by its SET list rather than by parameter count.
    const isProfile = has('SET name = COALESCE');
    const idParam = isProfile ? params[5] : params[params.length - 1];
    const u = USERS[idParam] || USERS[14];
    if (isProfile || params.length === 6) {
      if (params[0]) u.name = params[0];
      if (params[1]) u.email = params[1];
      if (params[2]) u.phone = params[2];
      if (params[6]) u.bio = params[6];
    }
    return { rows: [{ ...u }], rowCount: 1 };
  }

  // banned_identities (migration 012)
  if (has('SELECT 1 FROM banned_identities')) {
    const [emailHash, phoneHash, oauthHash] = params;
    const hit = tombstones.find((t) => t.expires_at > new Date()
      && ((emailHash && t.email_hash === emailHash)
        || (phoneHash && t.phone_hash === phoneHash)
        || (oauthHash && t.oauth_hash === oauthHash)));
    return { rows: hit ? [{ '?column?': 1 }] : [], rowCount: hit ? 1 : 0 };
  }
  if (has('INSERT INTO banned_identities')) {
    const [email_hash, phone_hash, oauth_hash, banned_at, days] = params;
    tombstones.push({
      email_hash, phone_hash, oauth_hash, banned_at,
      expires_at: new Date(Date.now() + days * 86400000),
    });
    return { rows: [], rowCount: 1 };
  }
  if (has('DELETE FROM banned_identities')) {
    const before = tombstones.length;
    tombstones = tombstones.filter((t) => t.expires_at > new Date());
    return { rows: [], rowCount: before - tombstones.length };
  }

  // The flocks this deletion cancels, read BEFORE the transaction so the members can be
  // told (see the cancellation fan-out in deleteAccount).
  if (has('FROM flocks f') && has('WHERE f.creator_id = $1')) return { rows: [], rowCount: 0 };
  // Whether the account ever bought Pro on the web; nobody here has.
  if (has('SELECT stripe_customer_id FROM users WHERE id = $1')) return { rows: [{ stripe_customer_id: null }], rowCount: 1 };
  // Nor a Roost customer; nobody here runs a venue.
  if (has('SELECT stripe_customer_id FROM venue_profiles WHERE user_id = $1')) return { rows: [], rowCount: 0 };

  // deletion transaction
  if (has('BEGIN') || has('COMMIT') || has('ROLLBACK')) return { rows: [], rowCount: 0 };
  // Its first statement locks every plan it will touch (routes/users.js,
  // ACCOUNT_FLOCK_LOCKS_SQL). This fixture owns no plans.
  if (has('SELECT id FROM flocks') && has('FOR UPDATE')) return { rows: [], rowCount: 0 };
  // And hands none on for a bill still owed (HAND_ON_OWED_PLANS_SQL).
  if (has('SET creator_id = heir.user_id')) return { rows: [], rowCount: 0 };
  // Every report naming the account, locked in id order before it is cleared
  // (ACCOUNT_REPORT_LOCKS_SQL). Nobody here filed or drew one.
  if (has('FROM content_reports') && has('FOR UPDATE')) return { rows: [], rowCount: 0 };
  if (has('UPDATE content_reports') || has('UPDATE moderation_actions')) return { rows: [], rowCount: 0 };
  if (has('DELETE FROM messages')) return { rows: [], rowCount: 0 };
  // Reported content in plans the deletion cascades is copied out first
  // (utils/reportEvidence.js). This fixture owns no plans.
  if (has('INSERT INTO content_report_evidence')) return { rows: [], rowCount: 0 };
  // A venue owner's review replies are erased with the account (migration 083).
  if (has('UPDATE venue_reviews')) return { rows: [], rowCount: 0 };
  if (has('DELETE FROM users WHERE id = $1')) {
    const existed = Boolean(USERS[params[0]]);
    if (existed) { deletedUserIds.push(params[0]); delete USERS[params[0]]; }
    return { rows: existed ? [{ id: params[0] }] : [], rowCount: existed ? 1 : 0 };
  }

  // A revoke drops the device rows too (2026-09-04).

  if (/DELETE FROM device_tokens WHERE user_id = \$1/.test(String(text))) return { rows: [], rowCount: 0 };

  // The first week once per identity (migration 076): signup asks and every deletion
  // records, after the COMMIT.
  if (has('grace_spent_identities')) return { rows: [], rowCount: 0 };

  unknown.push(text);
  return { rows: [], rowCount: 0 };
}

pool.query = async (text, params) => handle(typeof text === 'string' ? text : text.text, params);
pool.connect = async () => ({
  query: async (text, params) => handle(typeof text === 'string' ? text : text.text, params),
  release() {},
});

// ── App under test ───────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use('/api/users', usersRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => server.close(resolve)));
test.after(() => {
  pool.query = realQuery;
  pool.connect = realConnect;
  return pool.end().catch(() => {});
});
test.beforeEach(reset);

function tokenFor(id, { ageSeconds = 0 } = {}) {
  return jwt.sign(
    { userId: id, tv: USERS[id]?.token_version || 0, iat: Math.floor(Date.now() / 1000) - ageSeconds },
    process.env.JWT_SECRET
  );
}

async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json, text };
}

const ranSql = (fragment) => sql.some((s) => s.includes(fragment));
const assertModelled = () => assert.deepStrictEqual(unknown, [], 'fixture did not model a query the route ran');


test('deleting a VERIFIED banned account tombstones its proven email', async () => {
  const res = await call('DELETE', '/api/users/me', tokenFor(10), { password: PASSWORD });
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(deletedUserIds, [10]);
  assert.strictEqual(tombstones.length, 1);
  assert.ok(tombstones[0].email_hash, 'a proven address must be tombstoned');
  assert.strictEqual(await isIdentityBanned({ email: 'proved@example.com' }), true);
  assertModelled();
});

test('deleting an UNVERIFIED banned squat does NOT tombstone the victim email', async () => {
  // The squat proved nothing, so nothing about that address may survive it.
  const res = await call('DELETE', '/api/users/me', tokenFor(11), { password: PASSWORD });
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(deletedUserIds, [11], 'the banned squat itself is still deleted');

  // No email tombstone was written (no phone/oauth either, so nothing at all).
  assert.deepStrictEqual(tombstones, [], 'an unverified address must not be branded');
  assert.strictEqual(await isIdentityBanned({ email: 'victim-squat@gmail.com' }), false,
    'the real owner must still be able to sign up');
  assert.strictEqual(await isIdentityBanned({ email: 'victim-squat+tag@gmail.com' }), false, 'gmail alias too');
  assertModelled();
});

test('a verified account that MOVED onto a victim address tombstones the PROVED one, not the held one', async () => {
  // So the rule is not "tombstone nothing when the two disagree".
  const res = await call('DELETE', '/api/users/me', tokenFor(12), { password: PASSWORD });
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(deletedUserIds, [12]);

  assert.strictEqual(tombstones.length, 1, 'the proved address must leave a tombstone');
  assert.ok(tombstones[0].email_hash, 'the proved address must be hashed');
  assert.strictEqual(await isIdentityBanned({ email: 'attacker-own@gmail.com' }), true,
    'the address this account actually proved carries the ban');
  assert.strictEqual(await isIdentityBanned({ email: 'attacker-own+tag@gmail.com' }), true, 'gmail alias too');

  // The half that has not changed, and must not: the victim's mailbox was never
  // proved by this row, so it stays free.
  assert.strictEqual(await isIdentityBanned({ email: 'moved-onto-victim@gmail.com' }), false,
    'an address the row merely held must never be branded');
  assertModelled();
});

test('a ban that commits mid-deletion is still tombstoned', async () => {
  // The decision now reads the row again inside the transaction, FOR UPDATE.
  lateBan.add(14);
  const res = await call('DELETE', '/api/users/me', tokenFor(14), { password: PASSWORD });
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(deletedUserIds, [14]);
  assert.ok(ranSql('FOR UPDATE'), 'the ban decision must be made on a locked read');
  assert.strictEqual(tombstones.length, 1, 'the ban landed before the row did, so it must outlive it');
  assert.strictEqual(await isIdentityBanned({ email: 'verified@example.com' }), true);
  assertModelled();
});

test('a deletion with no ban in sight still records nothing', async () => {
  // The control for the test above: re-reading the row must not turn every
  // deletion into a tombstone.
  const res = await call('DELETE', '/api/users/me', tokenFor(14), { password: PASSWORD });
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(deletedUserIds, [14]);
  assert.deepStrictEqual(tombstones, [], 'a clean account is never fingerprinted');
  assertModelled();
});


test('an unverified account cannot claim a phone number', async () => {
  // The number is free (nobody holds it), so the uniqueness check would have waved it
  // through.
  const res = await call('PUT', '/api/users/profile', tokenFor(13), {
    phone: '+12025550150', current_password: PASSWORD,
  });
  assert.strictEqual(res.status, 403, res.text);
  assert.strictEqual(res.body.error, UNVERIFIED_MESSAGE);
  assert.strictEqual(res.body.emailVerificationRequired, true);
  assert.strictEqual(USERS[13].phone, null, 'the number must not be written');
  assert.ok(!ranSql('UPDATE users'), 'nothing may be persisted');
  assert.ok(!ranSql('RIGHT(REGEXP_REPLACE(phone'), 'must reject before the uniqueness probe even runs');
  assertModelled();
});

test('an unverified account can still edit its display name', async () => {
  // The gate is scoped to phone. Locking an unverified account out of renaming
  // itself would be a usability regression and is not what the finding asks for.
  const res = await call('PUT', '/api/users/profile', tokenFor(13), {
    name: 'Renamed', current_password: PASSWORD,
  });
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(USERS[13].name, 'Renamed');
  assertModelled();
});

test('a VERIFIED account can still set a fresh phone number', async () => {
  // The positive control: the HIGH 2 fix must not break legitimate verified
  // users setting a number for the first time.
  const res = await call('PUT', '/api/users/profile', tokenFor(14), {
    phone: '+12025550151', current_password: PASSWORD,
  });
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(USERS[14].phone, '+12025550151');
  assertModelled();
});


test('a phone number tombstoned by a ban is refused at the profile route', async () => {
  // Deleting the verified banned account (id 10) writes a phone tombstone for
  // 202-555-0170.
  const del = await call('DELETE', '/api/users/me', tokenFor(10), { password: PASSWORD });
  assert.strictEqual(del.status, 200, del.text);
  assert.ok(tombstones[0].phone_hash, 'the deletion must have left a phone tombstone');

  const res = await call('PUT', '/api/users/profile', tokenFor(14), {
    phone: '+1 (202) 555-0170', current_password: PASSWORD,
  });
  assert.strictEqual(res.status, 403, res.text);
  assert.strictEqual(res.body.error, BANNED_IDENTITY_MESSAGE);
  assert.strictEqual(USERS[14].phone, null, 'the tombstoned number must not be written');
  assert.ok(!ranSql('UPDATE users'));
  assertModelled();
});


test('a tombstoned email cannot be re-claimed through the profile route', async () => {
  const del = await call('DELETE', '/api/users/me', tokenFor(10), { password: PASSWORD });
  assert.strictEqual(del.status, 200, del.text);
  assert.ok(tombstones[0].email_hash, 'the deletion must have left an email tombstone');

  const res = await call('PUT', '/api/users/profile', tokenFor(14), {
    email: 'proved@example.com', current_password: PASSWORD,
  });
  assert.strictEqual(res.status, 403, res.text);
  assert.strictEqual(res.body.error, BANNED_IDENTITY_MESSAGE);
  assert.strictEqual(USERS[14].email, 'verified@example.com', 'the address must not move');
  assert.ok(!ranSql('UPDATE users'), 'nothing may be persisted');
  assertModelled();
});

test('an un-tombstoned address is still accepted at the profile route', async () => {
  const del = await call('DELETE', '/api/users/me', tokenFor(10), { password: PASSWORD });
  assert.strictEqual(del.status, 200, del.text);

  const res = await call('PUT', '/api/users/profile', tokenFor(14), {
    email: 'somewhere-fresh@example.com', current_password: PASSWORD,
  });
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(USERS[14].email, 'somewhere-fresh@example.com');
  assert.strictEqual(res.body.emailVerificationRequired, true, 'the moved row is unverified again');
  assertModelled();
});

test('email changes are metered, so the uniqueness check is not an address-book oracle', async () => {
  // — the same question POST /api/auth/signup is behind the 10/min auth limiter for.
  for (let i = 0; i < 10; i += 1) {
    const res = await call('PUT', '/api/users/profile', tokenFor(14), {
      email: `probe-${i}@example.com`, current_password: PASSWORD,
    });
    assert.ok(res.status === 200 || res.status === 400, `unexpected ${res.status}: ${res.text}`);
  }
  const locked = await call('PUT', '/api/users/profile', tokenFor(14), {
    email: 'probe-11@example.com', current_password: PASSWORD,
  });
  assert.strictEqual(locked.status, 429, locked.text);

  // Scoped to the address change: renaming yourself is not metered, and another
  // account is not locked out by this one.
  const name = await call('PUT', '/api/users/profile', tokenFor(14), { name: 'Still Me', current_password: PASSWORD });
  assert.strictEqual(name.status, 200, name.text);
  const other = await call('PUT', '/api/users/profile', tokenFor(13), { name: 'Also Fine', current_password: PASSWORD });
  assert.strictEqual(other.status, 200, other.text);
});

test('an un-tombstoned number is still accepted at the profile route', async () => {
  // The tombstone check must not become a blanket refusal: a number that was
  // never banned still goes through.
  const del = await call('DELETE', '/api/users/me', tokenFor(10), { password: PASSWORD });
  assert.strictEqual(del.status, 200, del.text);

  const res = await call('PUT', '/api/users/profile', tokenFor(14), {
    phone: '+12025550188', current_password: PASSWORD,
  });
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(USERS[14].phone, '+12025550188');
  assertModelled();
});
