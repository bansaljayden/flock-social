'use strict';
// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('noDeviceEmailRealDb');
const DB_NAME = 'flock_no_device_email_test';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-no-device-email-real-db';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.RESEND_API_KEY;
delete process.env.PUBLIC_WEB_URL;
delete process.env.PUBLIC_API_URL;
// No stand-in zone: with none reported by a device, a push is sent at any
// hour, so nothing here depends on when the suite runs.
delete process.env.PUSH_QUIET_DEFAULT_TZ;

let pg;
let pool;
let dataDir;
let server;
let base;
let noDeviceEmail;
let pushHelper;
let firebaseService;
let mintUnsubscribeToken;
let signUserToken;

// ---- the email stand-in ----------------------------------------------------
const sent = [];
let sendMode = 'ok'; // 'ok' | 'refused' | 'unknown' | 'no_mailer'
const emailService = require('../services/emailService');
const suppression = require('../services/emailSuppression');
emailService.sendEmail = async (message) => {
  const allowed = await suppression.checkSendAllowed(message.to, message.category);
  if (allowed.blocked) return { sent: false, suppressed: true, reason: allowed.reason, refused: true };
  if (sendMode === 'refused') return { sent: false, error: 'provider said no', refused: true };
  if (sendMode === 'unknown') return { sent: false, error: 'socket hang up' };
  if (sendMode === 'no_mailer') return { sent: false, skipped: true };
  sent.push(message);
  return { sent: true };
};

// ---- the push provider stand-in: configured, and this account has no device
const provider = { calls: 0, answer: { sent: 0, failed: 0 } };

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-no-device-email-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'noDeviceEmailRealDb', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  pool = require('../config/database');
  const { migrate } = require('../db/migrate');
  await migrate(pool);

  firebaseService = require('../services/firebaseService');
  firebaseService.isEnabled = () => true;
  firebaseService.sendPushToUser = async () => {
    provider.calls += 1;
    return { ...provider.answer };
  };
  pushHelper = require('../services/pushHelper');
  noDeviceEmail = require('../services/noDeviceEmail');
  ({ mintUnsubscribeToken } = require('../services/emailUnsubscribe'));

  ({ signUserToken } = require('../middleware/auth'));

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());
  app.set('io', io);
  app.use('/api/unsubscribe', require('../routes/unsubscribe'));
  app.use('/api/friends', require('../routes/friends'));
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  delete process.env.NO_DEVICE_EMAIL_ENABLED;
  if (server) await new Promise((r) => server.close(r));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'noDeviceEmailRealDb');
});

test.beforeEach(async () => {
  sent.length = 0;
  sendMode = 'ok';
  provider.calls = 0;
  provider.answer = { sent: 0, failed: 0 };
  process.env.NO_DEVICE_EMAIL_ENABLED = 'true';
  noDeviceEmail.__test.senderBudget.reset();
  suppression.resetCache();
  await pool.query('DELETE FROM push_sends WHERE id > 0');
  await pool.query("DELETE FROM email_suppressions WHERE email <> ''");
});

// ---- helpers ---------------------------------------------------------------
let seq = 0;
async function user(name, { verified = true, banned = false, code = null, proof = 'link' } = {}) {
  seq += 1;
  const email = `nde${seq}@flocktest.dev`;
  const r = await pool.query(
    `INSERT INTO users (email, password, name, email_verified, verified_email, is_banned, friend_code, oauth_provider)
     VALUES ($1::varchar, 'x', $2, $3::boolean, CASE WHEN $3::boolean THEN $1::varchar ELSE NULL END, $4, $5, $6) RETURNING id, email, name`,
    [email, name, verified, banned, code, verified && proof === 'provider' ? 'google' : null]
  );
  if (verified && proof === 'link') await usedLink(r.rows[0].id, email);
  return r.rows[0];
}

// A row in the links table with used_at set. That is what a click leaves, and
// also what a link leaves when a newer one replaces it.
async function usedLink(userId, email) {
  seq += 1;
  await pool.query(
    `INSERT INTO email_verifications (user_id, selector, verifier_hash, email, expires_at, used_at)
     VALUES ($1, $2, 'h', $3, NOW() + INTERVAL '1 day', NOW())`,
    [userId, `sel-${seq}-${userId}`, email]
  );
}

// A friendship row, and the push data its door would send.
async function request(from, to, status = 'pending', { door = 'code' } = {}) {
  await pool.query(
    'INSERT INTO friendships (requester_id, addressee_id, status, via_code) VALUES ($1, $2, $3, $4)',
    [from.id, to.id, status, door === 'code']
  );
  return { type: 'friend_request', fromUserId: String(from.id) };
}

async function befriend(a, b) {
  await pool.query(
    "INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'accepted')",
    [a.id, b.id]
  );
}

// Somebody both of them are friends with.
async function commonFriend(a, b, opts) {
  const x = await user('Casey Common', opts);
  await befriend(x, a);
  await befriend(b, x);
  return x;
}

async function plan(host, { name = 'Friday tacos', status = 'planning', when = null } = {}) {
  const r = await pool.query(
    `INSERT INTO flocks (name, creator_id, status, event_time)
     VALUES ($1, $2, $3, CASE WHEN $4::text IS NULL THEN NULL
                              ELSE (NOW() AT TIME ZONE 'UTC') + $4::interval END)
     RETURNING id`,
    [name, host.id, status, when]
  );
  const id = r.rows[0].id;
  await pool.query("INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, 'accepted')", [id, host.id]);
  return id;
}

// An invite row, and the push data for it.
async function invite(flockId, from, to, status = 'invited', { link = 'friends' } = {}) {
  await pool.query('INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, $3)', [flockId, to.id, status]);
  if (link === 'friends') await befriend(from, to);
  if (link === 'common') await commonFriend(from, to);
  return { type: 'flock_invite', flockId: String(flockId), fromUserId: String(from.id) };
}

async function signedIn(name, opts) {
  const u = await user(name, opts);
  return { ...u, token: signUserToken(u) };
}

async function post(path, who, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${who.token}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const viaCode = async (from, to) => (await pool.query(
  'SELECT status, via_code FROM friendships WHERE requester_id = $1 AND addressee_id = $2', [from.id, to.id]
)).rows[0];

async function ledger(userId) {
  const r = await pool.query(
    "SELECT push_type, outcome FROM push_sends WHERE user_id = $1 AND outcome = 'emailed' ORDER BY id",
    [userId]
  );
  return r.rows;
}

async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

const quiet = (ms = 250) => new Promise((r) => setTimeout(r, ms));


test('with the switch off nothing is sent and nothing is written', async () => {
  delete process.env.NO_DEVICE_EMAIL_ENABLED;
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'off' });
  process.env.NO_DEVICE_EMAIL_ENABLED = 'yes';
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'off' }, 'only the literal true turns it on');
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);
});


test('a pending friend request mails the recipient once, as optional mail, with the stop link', async () => {
  const maya = await user('Maya Patel', { code: 'FLOCK-ABCD2345' });
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });
  assert.strictEqual(sent.length, 1);
  const m = sent[0];
  assert.strictEqual(m.to, sam.email);
  assert.strictEqual(m.category, 'activity');
  assert.ok(suppression.OPTIONAL_CATEGORIES.has(m.category), 'an unsubscribe stops it');
  assert.strictEqual(m.subject, 'Maya Patel wants to be friends on Flock');
  assert.ok(m.text.startsWith('Hi Sam,\n\nMaya Patel sent you a friend request on Flock.'), m.text);
  // The asker's own friend link, which the iPhone app opens on their card.
  assert.ok(m.text.includes('Answer the request: https://www.flockcorp.com/add/FLOCK-ABCD2345'), m.text);
  assert.ok(m.html.includes('href="https://www.flockcorp.com/add/FLOCK-ABCD2345"'));
  // The stop link: in the body, and as the one-click header.
  const stop = m.headers['List-Unsubscribe'].replace(/^<|>$/g, '');
  assert.match(stop, /^https:\/\/api\.flockcorp\.com\/api\/unsubscribe\/activity\?token=/);
  assert.strictEqual(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(m.text.includes(`Stop these emails: ${stop}`));
  assert.ok(m.text.endsWith('Flock Social LLC, 2610 Long Ridge Dr, Hellertown, PA 18055'));
  assert.deepStrictEqual(await ledger(sam.id), [{ push_type: 'friend_request', outcome: 'emailed' }]);
});

test('an asker with no friend link sends the button to the Requests tab', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam)), { sent: true });
  assert.ok(sent[0].text.includes('Answer the request: https://www.flockcorp.com/app?tab=requests'), sent[0].text);
});

test('a request that is no longer waiting mails nobody', async () => {
  const maya = await user('Maya Patel');
  for (const status of ['accepted', 'declined']) {
    const sam = await user('Sam Lee');
    const data = await request(maya, sam, status);
    assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' }, status);
  }
  // And a request in the other direction is not this one.
  const sam = await user('Sam Lee');
  await request(sam, maya);
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(sam.id, { type: 'friend_request', fromUserId: String(maya.id) }),
    { skipped: 'not_eligible' }
  );
  assert.strictEqual(sent.length, 0);
});

test('an unconfirmed address, a banned recipient and a banned asker mail nobody', async () => {
  const maya = await user('Maya Patel');
  const unconfirmed = await user('Sam Lee', { verified: false });
  const banned = await user('Sam Lee', { banned: true });
  const troll = await user('Troll', { banned: true });
  const sam = await user('Sam Lee');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(unconfirmed.id, await request(maya, unconfirmed)), { skipped: 'not_eligible' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(banned.id, await request(maya, banned)), { skipped: 'not_eligible' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(troll, sam)), { skipped: 'not_eligible' });
  assert.strictEqual(sent.length, 0);
  assert.strictEqual((await pool.query("SELECT COUNT(*)::int AS n FROM push_sends WHERE outcome = 'emailed'")).rows[0].n, 0);
});

test('the verified flag alone is not a proved address', async () => {
  const maya = await user('Maya Patel');
  const BEFORE = "TIMESTAMPTZ '2026-08-01 12:00:00+00'";
  const refused = async (person) => {
    assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(person.id, await request(maya, person)), { skipped: 'not_eligible' });
  };

  // A used link does not rescue it (used_at is also stamped on a link that a newer one
  // replaced), and nor does a provider.
  const older = await user('Sam Lee', { proof: 'none' });
  const olderWithLink = await user('Sam Lee', { proof: 'link' });
  const olderProvider = await user('Sam Lee', { proof: 'provider' });
  for (const person of [older, olderWithLink, olderProvider]) {
    await pool.query(`UPDATE users SET created_at = ${BEFORE} WHERE id = $1`, [person.id]);
    await refused(person);
  }

  // What a seed script leaves: made since, the flag on, the proved address
  // filled in, and no link and no provider behind either.
  await refused(await user('Sam Lee', { proof: 'none' }));

  // A link that was used up, for an address the account no longer holds.
  const otherAddress = await user('Sam Lee', { proof: 'none' });
  await usedLink(otherAddress.id, 'an.earlier.address@flocktest.dev');
  await refused(otherAddress);

  // A link for this address that is still unused: mailed and never opened.
  const unopened = await user('Sam Lee', { proof: 'none' });
  await pool.query(
    `INSERT INTO email_verifications (user_id, selector, verifier_hash, email, expires_at)
     VALUES ($1, $2, 'h', $3, NOW() + INTERVAL '1 day')`,
    [unopened.id, `sel-unopened-${unopened.id}`, unopened.email]
  );
  await refused(unopened);

  // The row proved one address and now holds another.
  const moved = await user('Sam Lee');
  await pool.query("UPDATE users SET email = 'somebody.else@flocktest.dev' WHERE id = $1", [moved.id]);
  await refused(moved);

  // The flag is on and no proved address is recorded at all.
  const blank = await user('Sam Lee');
  await pool.query('UPDATE users SET verified_email = NULL WHERE id = $1', [blank.id]);
  await refused(blank);

  assert.strictEqual(sent.length, 0);
  assert.strictEqual((await pool.query("SELECT COUNT(*)::int AS n FROM push_sends WHERE outcome = 'emailed'")).rows[0].n, 0);

  // An account made since, with a link behind the address it holds whatever
  // the capitals, is mailed. So is one a provider vouched for.
  const byLink = await user('Sam Lee', { proof: 'link' });
  await pool.query('UPDATE users SET verified_email = upper(email) WHERE id = $1', [byLink.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(byLink.id, await request(maya, byLink)), { sent: true });
  const byProvider = await user('Sam Lee', { proof: 'provider' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(byProvider.id, await request(maya, byProvider)), { sent: true });
  assert.strictEqual(sent.length, 2);
});

test('the claim itself refuses what the first look would have refused', async () => {
  // The first look is a shortcut. The statement that writes the claim reads
  // every rule again from its own snapshot, so it is tried here on its own.
  const { FRIEND_REQUEST_CLAIM_SQL, FLOCK_INVITE_CLAIM_SQL } = noDeviceEmail.__test;
  const maya = await user('Maya Patel');
  const claims = async (id) => (await ledger(id)).length;

  const withDevice = await user('Sam Lee');
  await request(maya, withDevice);
  await pool.query("INSERT INTO device_tokens (user_id, token, device_type) VALUES ($1, $2, 'ios')", [withDevice.id, `tok-claim-${withDevice.id}`]);
  let r = await pool.query(FRIEND_REQUEST_CLAIM_SQL, [withDevice.id, maya.id, 'friend_request', 24]);
  assert.strictEqual(r.rows.length, 0);
  assert.strictEqual(await claims(withDevice.id), 0);

  const stopped = await user('Sam Lee');
  await request(maya, stopped);
  await pool.query("INSERT INTO email_suppressions (email, reason) VALUES ($1, 'unsubscribe')", [stopped.email]);
  r = await pool.query(FRIEND_REQUEST_CLAIM_SQL, [stopped.id, maya.id, 'friend_request', 24]);
  assert.deepStrictEqual([r.rows[0].suppressed, r.rows[0].claim_id], [true, null]);
  assert.strictEqual(await claims(stopped.id), 0);

  const mailedToday = await user('Sam Lee');
  await request(maya, mailedToday);
  await pool.query("INSERT INTO push_sends (user_id, push_type, outcome) VALUES ($1, 'flock_invite', 'emailed')", [mailedToday.id]);
  r = await pool.query(FRIEND_REQUEST_CLAIM_SQL, [mailedToday.id, maya.id, 'friend_request', 24]);
  assert.deepStrictEqual([r.rows[0].seen_today, r.rows[0].claim_id], [true, null]);
  assert.strictEqual(await claims(mailedToday.id), 1, 'only the row this test wrote');

  // And when everything holds, the same statement returns the row and the claim.
  const sam = await user('Sam Lee');
  await request(maya, sam);
  r = await pool.query(FRIEND_REQUEST_CLAIM_SQL, [sam.id, maya.id, 'friend_request', 24]);
  assert.strictEqual(r.rows[0].to_email, sam.email);
  assert.ok(Number(r.rows[0].claim_id) > 0);
  assert.deepStrictEqual(await ledger(sam.id), [{ push_type: 'friend_request', outcome: 'emailed' }]);

  const noor = await user('Noor Khan');
  const flockId = await plan(maya, { name: 'Bowling', when: '2 days' });
  await invite(flockId, maya, noor);
  r = await pool.query(FLOCK_INVITE_CLAIM_SQL, [noor.id, maya.id, flockId, 'flock_invite', 24]);
  assert.strictEqual(r.rows[0].plan_name, 'Bowling');
  assert.ok(Number(r.rows[0].claim_id) > 0);
  await pool.query('UPDATE flocks SET status = $2 WHERE id = $1', [flockId, 'cancelled']);
  await pool.query("DELETE FROM push_sends WHERE user_id = $1 AND outcome = 'emailed'", [noor.id]);
  r = await pool.query(FLOCK_INVITE_CLAIM_SQL, [noor.id, maya.id, flockId, 'flock_invite', 24]);
  assert.strictEqual(r.rows.length, 0);
  assert.strictEqual(await claims(noor.id), 0);
});

test('a block in either direction is read here too, not only by the push path', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const noor = await user('Noor Khan');
  const fromMaya = await request(maya, sam);
  const fromNoor = await request(noor, sam);
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [sam.id, maya.id]);
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [noor.id, sam.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, fromMaya), { skipped: 'not_eligible' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, fromNoor), { skipped: 'not_eligible' });
  assert.strictEqual(sent.length, 0);
});

test('an invite waits for a recipient who has since chosen friends only', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const flockId = await plan(maya, { when: '2 days' });
  // Not friends, and not strangers either: they have a friend in common, so
  // the only thing that refuses below is Sam's own choice.
  const data = await invite(flockId, maya, sam, 'invited', { link: 'common' });
  const open = await pool.query(noDeviceEmail.__test.FLOCK_INVITE_SQL, [sam.id, maya.id, flockId]);
  assert.strictEqual(open.rows[0].to_email, sam.email, 'while invites are open, this one is mailed');
  await pool.query('UPDATE users SET invites_friends_only = true WHERE id = $1', [sam.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' });
  assert.strictEqual(sent.length, 0);
  // From a friend it still goes.
  await befriend(maya, sam);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });
});

test('the do-not-mail list is read from the table, not from a five-minute memory of it', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  // The shared lookup now remembers "not on the list" for this address.
  assert.strictEqual(await suppression.suppressionReason(sam.email), null);
  // The row arrives another way: a second process, or the provider's webhook.
  await pool.query("INSERT INTO email_suppressions (email, reason) VALUES ($1, 'unsubscribe')", [sam.email]);
  assert.strictEqual(await suppression.suppressionReason(sam.email), null, 'the shared lookup has not noticed');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'suppressed' });
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);
});

test('a stop under another spelling of the same Gmail box stops the email', async () => {
  const maya = await user('Maya Patel');
  // A Google account keeps the provider's spelling. The waitlist, where this
  // person stopped Flock email, kept the form without dots or a tag.
  const move = async (person, address) => {
    await pool.query('UPDATE users SET email = $1, verified_email = $1 WHERE id = $2', [address, person.id]);
    return { ...person, email: address };
  };
  seq += 1;
  const sam = await move(await user('Sam Lee', { proof: 'provider' }), `Sam.Lee${seq}+flock@googlemail.com`);
  await pool.query("INSERT INTO email_suppressions (email, reason) VALUES ($1, 'unsubscribe')", [`samlee${seq}@gmail.com`]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam)), { skipped: 'suppressed' });
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);

  // Anywhere else a dot is part of the address: these are two people.
  seq += 1;
  const kim = await move(await user('Kim Park', { proof: 'provider' }), `kim.park${seq}@flocktest.dev`);
  await pool.query("INSERT INTO email_suppressions (email, reason) VALUES ($1, 'unsubscribe')", [`kimpark${seq}@flocktest.dev`]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(kim.id, await request(maya, kim)), { sent: true });
  assert.strictEqual(sent[0].to, kim.email);
});

test('the mailbox expression is the one sign-in uses', () => {
  const flat = (sql) => sql.replace(/\s+/g, ' ');
  assert.strictEqual(flat(noDeviceEmail.__test.canonicalSql('email')), flat(require('../routes/auth').EMAIL_CANONICAL_SQL));
});

test('an account frozen as under 13 is not emailed, and one with no date or an older one is', async () => {
  const maya = await user('Maya Patel');
  const born = async (person, yearsAgo, daysLater = 0) => {
    await pool.query(
      `UPDATE users SET date_of_birth = (((NOW() AT TIME ZONE 'UTC')::date - make_interval(years => $2::int))::date + $3::int)
        WHERE id = $1`,
      [person.id, yearsAgo, daysLater]
    );
    return person;
  };
  // Twelve, and thirteen tomorrow.
  for (const child of [await born(await user('Sam Lee'), 12), await born(await user('Sam Lee'), 13, 1)]) {
    assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(child.id, await request(maya, child)), { skipped: 'not_eligible' });
  }
  assert.strictEqual(sent.length, 0);

  // Thirteen today.
  const teen = await born(await user('Sam Lee'), 13);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(teen.id, await request(maya, teen)), { sent: true });
  // No date on file, which is every account made in the iPhone app.
  const undated = await user('Sam Lee');
  assert.strictEqual((await pool.query('SELECT date_of_birth FROM users WHERE id = $1', [undated.id])).rows[0].date_of_birth, null);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(undated.id, await request(maya, undated)), { sent: true });
});

test('a database that cannot answer sends nothing', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  const realQuery = pool.query;
  pool.query = async () => { throw new Error('connection terminated'); };
  let out;
  try {
    out = await noDeviceEmail.emailInsteadOfPush(sam.id, data);
  } finally {
    pool.query = realQuery;
  }
  assert.deepStrictEqual(out, { skipped: 'error' });
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);
});

// Runs `change` once, at the moment the service asks the pool for the client it will take
// the recipient's lock on.
function inTheGap(change) {
  const realConnect = pool.connect;
  let armed = true;
  pool.connect = function gapConnect(callback) {
    if (callback || !armed) return realConnect.apply(pool, arguments);
    armed = false;
    return change().then(() => realConnect.call(pool));
  };
  return () => { pool.connect = realConnect; };
}

test('what changed while the call waited for its turn is seen before anything is claimed', async () => {
  const maya = await user('Maya Patel');

  // A phone registers between the first look and the lock.
  const sam = await user('Sam Lee');
  const forSam = await request(maya, sam);
  let restore = inTheGap(() => pool.query(
    "INSERT INTO device_tokens (user_id, token, device_type) VALUES ($1, $2, 'ios')", [sam.id, `tok-late-${sam.id}`]
  ));
  try {
    assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, forSam), { skipped: 'not_eligible' });
  } finally {
    restore();
  }
  assert.strictEqual((await pool.query('SELECT COUNT(*)::int AS n FROM device_tokens WHERE user_id = $1', [sam.id])).rows[0].n, 1, 'the change did happen in the gap');

  // The request is taken back in the same gap.
  const noor = await user('Noor Khan');
  const forNoor = await request(maya, noor);
  restore = inTheGap(() => pool.query('DELETE FROM friendships WHERE requester_id = $1 AND addressee_id = $2', [maya.id, noor.id]));
  try {
    assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(noor.id, forNoor), { skipped: 'not_eligible' });
  } finally {
    restore();
  }

  // The address changes in the same gap: the old one is not mailed.
  const pat = await user('Pat Quinn');
  const forPat = await request(maya, pat);
  restore = inTheGap(() => pool.query(
    "UPDATE users SET email = 'pat.new@flocktest.dev', email_verified = false, verified_email = NULL WHERE id = $1", [pat.id]
  ));
  try {
    assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(pat.id, forPat), { skipped: 'not_eligible' });
  } finally {
    restore();
  }

  assert.strictEqual(sent.length, 0);
  assert.strictEqual((await pool.query("SELECT COUNT(*)::int AS n FROM push_sends WHERE outcome = 'emailed'")).rows[0].n, 0);
});

test('the category every send names is the optional one', () => {
  assert.strictEqual(suppression.ACTIVITY_CATEGORY, 'activity');
  assert.ok(suppression.OPTIONAL_CATEGORIES.has('activity'));
});

test('an account that has a device is not emailed, whatever the push path reported', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  await pool.query("INSERT INTO device_tokens (user_id, token, device_type) VALUES ($1, $2, 'ios')", [sam.id, `tok-has-device-${sam.id}`]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam)), { skipped: 'not_eligible' });
  const flockId = await plan(maya);
  // Maya's request to Sam is still waiting, so the link for the invite is a
  // friend in common.
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await invite(flockId, maya, sam, 'invited', { link: 'common' })), { skipped: 'not_eligible' });
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);
});

test('an address that cannot receive mail is never claimed for', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  // Proved, and still not somewhere mail can go.
  await pool.query("UPDATE users SET email = 'relay-placeholder@apple.invalid', verified_email = 'relay-placeholder@apple.invalid' WHERE id = $1", [sam.id]);
  await usedLink(sam.id, 'relay-placeholder@apple.invalid');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam)), { skipped: 'unmailable' });
  assert.deepStrictEqual(await ledger(sam.id), []);
});

test('an unanswered invite to a plan that is still on mails the plan by name', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const flockId = await plan(maya, { name: 'Friday tacos', when: '2 days' });
  const data = await invite(flockId, maya, sam);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });
  const m = sent[0];
  assert.strictEqual(m.subject, 'Maya Patel invited you to Friday tacos');
  assert.ok(m.text.includes('Maya Patel invited you to Friday tacos on Flock.'), m.text);
  assert.ok(m.text.includes(`See the plan: https://www.flockcorp.com/app?invite=${flockId}`), m.text);
  assert.deepStrictEqual(await ledger(sam.id), [{ push_type: 'flock_invite', outcome: 'emailed' }]);
});

test('an invite that is answered, called off, finished, already started, or from outside the plan mails nobody', async () => {
  const maya = await user('Maya Patel');
  const outsider = await user('Olive Outside');
  const cases = [
    ['accepted', { status: 'planning' }, 'accepted', maya],
    ['declined', { status: 'planning' }, 'declined', maya],
    ['cancelled plan', { status: 'cancelled' }, 'invited', maya],
    ['completed plan', { status: 'completed' }, 'invited', maya],
    ['plan already started', { status: 'confirmed', when: '-3 hours' }, 'invited', maya],
    ['asker is not in the plan', { status: 'planning' }, 'invited', outsider],
  ];
  for (const [label, planOpts, memberStatus, from] of cases) {
    const sam = await user('Sam Lee');
    const flockId = await plan(maya, planOpts);
    const data = await invite(flockId, from, sam, memberStatus);
    assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' }, label);
  }
  assert.strictEqual(sent.length, 0);
});

test('ids that are not ids, a request to oneself and other kinds are refused before any read', async () => {
  const maya = await user('Maya Patel');
  for (const [userId, data] of [
    [maya.id, { type: 'dm_message', fromUserId: '2' }],
    [maya.id, { type: 'friend_request', fromUserId: String(maya.id) }],
    [maya.id, { type: 'friend_request', fromUserId: '1 OR 1=1' }],
    [maya.id, { type: 'friend_request' }],
    ['abc', { type: 'friend_request', fromUserId: '2' }],
    [maya.id, { type: 'flock_invite', fromUserId: '2' }],
    [maya.id, { type: 'flock_invite', fromUserId: '2', flockId: '-4' }],
    [maya.id, { type: 'flock_rsvp', fromUserId: '2' }],
    [maya.id, { type: 'flock_rsvp', fromUserId: String(maya.id), flockId: '4' }],
    [maya.id, { type: 'guest_rsvp', fromUserId: 'guest:x', flockId: '4' }],
  ]) {
    const out = await noDeviceEmail.emailInsteadOfPush(userId, data);
    assert.ok(out.skipped === 'kind' || out.skipped === 'ids', JSON.stringify([data, out]));
  }
  assert.strictEqual(sent.length, 0);
});


test('a request from somebody with no link to the recipient waits in the app and is not mailed', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam, 'pending', { door: 'id' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' });
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);
  assert.deepStrictEqual(await viaCode(maya, sam), { status: 'pending', via_code: false }, 'and the request is still there');

  // The same row, had it come through Sam's own code: the door is the only
  // thing that differs.
  await pool.query('UPDATE friendships SET via_code = TRUE WHERE requester_id = $1 AND addressee_id = $2', [maya.id, sam.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });
});

test('a friend in common is a link, whichever of them asked the other', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam, 'pending', { door: 'id' });
  await commonFriend(maya, sam);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });

  // The rows the other way round: the common friend asked Sam, and Maya asked
  // the common friend.
  const noor = await user('Noor Khan');
  const lee = await user('Lee Park');
  const fromNoor = await request(noor, lee, 'pending', { door: 'id' });
  await commonFriend(lee, noor);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(lee.id, fromNoor), { sent: true });
});

test('a friend of only one of them, a request not yet accepted and a banned account are not a link', async () => {
  const maya = await user('Maya Patel');

  // Somebody Maya is friends with and Sam is not.
  const sam = await user('Sam Lee');
  const mayasFriend = await user('Maya Friend');
  await befriend(maya, mayasFriend);
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam, 'pending', { door: 'id' })),
    { skipped: 'not_eligible' }, 'a friend of the asker alone'
  );

  // Somebody who accepted Maya, and whom the recipient has only asked.
  const noor = await user('Noor Khan');
  const asked = await user('Asked Only');
  await befriend(maya, asked);
  await request(noor, asked, 'pending');
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(noor.id, await request(maya, noor, 'pending', { door: 'id' })),
    { skipped: 'not_eligible' }, 'a request to the common person that nobody accepted'
  );

  // A friend in common who has been banned vouches for nobody.
  const lee = await user('Lee Park');
  const data = await request(maya, lee, 'pending', { door: 'id' });
  const common = await commonFriend(maya, lee);
  await pool.query('UPDATE users SET is_banned = TRUE WHERE id = $1', [common.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(lee.id, data), { skipped: 'not_eligible' }, 'banned common friend');
  await pool.query('UPDATE users SET is_banned = FALSE WHERE id = $1', [common.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(lee.id, data), { sent: true }, 'and the same friend, not banned, is one');
  assert.strictEqual(sent.length, 1);
});

test('a plan both said yes to is a link, and a plan the recipient was only invited to is not', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam, 'pending', { door: 'id' });
  // Maya makes a plan and invites Sam. Inviting somebody must not be what
  // makes the inviter known to them.
  const flockId = await plan(maya, { when: '2 days' });
  await invite(flockId, maya, sam, 'invited', { link: 'none' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' });
  // Nor does a plan Sam turned down.
  await pool.query("UPDATE flock_members SET status = 'declined' WHERE flock_id = $1 AND user_id = $2", [flockId, sam.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' });
  // Sam says yes to it.
  await pool.query("UPDATE flock_members SET status = 'accepted' WHERE flock_id = $1 AND user_id = $2", [flockId, sam.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });
});

test('a plan invite from a stranger is not mailed, and from a friend, a friend of a friend or a fellow member it is', async () => {
  const maya = await user('Maya Patel');

  const sam = await user('Sam Lee');
  const first = await plan(maya, { name: 'Friday tacos', when: '2 days' });
  const stranger = await invite(first, maya, sam, 'invited', { link: 'none' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, stranger), { skipped: 'not_eligible' }, 'no link');
  assert.deepStrictEqual(await ledger(sam.id), []);
  // A request Sam has not answered is not a link either.
  await request(maya, sam, 'pending');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, stranger), { skipped: 'not_eligible' }, 'a pending request');
  await pool.query("UPDATE friendships SET status = 'accepted' WHERE requester_id = $1 AND addressee_id = $2", [maya.id, sam.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, stranger), { sent: true }, 'friends');

  const noor = await user('Noor Khan');
  const second = await plan(maya, { name: 'Bowling', when: '2 days' });
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(noor.id, await invite(second, maya, noor, 'invited', { link: 'common' })),
    { sent: true }, 'a friend in common'
  );

  // Lee and Maya were both in an earlier plan; Maya invites Lee to a new one.
  const lee = await user('Lee Park');
  const earlier = await plan(maya, { name: 'Last week', status: 'completed' });
  await invite(earlier, maya, lee, 'accepted', { link: 'none' });
  const third = await plan(maya, { name: 'Mini golf', when: '2 days' });
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(lee.id, await invite(third, maya, lee, 'invited', { link: 'none' })),
    { sent: true }, 'a plan both were in'
  );
  assert.strictEqual(sent.length, 3);
});

test('asking one of the recipient\'s friends, or knowing somebody who knows other people, is not a friend in common', async () => {
  // Maya has only ASKED Casey, who is Sam's friend. Sending a request is
  // something Maya can do alone, so it must not be what links her to Sam.
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const casey = await user('Casey Common');
  await befriend(casey, sam);
  await request(maya, casey, 'pending');
  const data = await request(maya, sam, 'pending', { door: 'id' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' }, 'the asker has only asked the friend');
  // Casey says yes to Maya, and now there is one.
  await pool.query("UPDATE friendships SET status = 'accepted' WHERE requester_id = $1 AND addressee_id = $2", [maya.id, casey.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });

  // Noor's friend has a friend of their own, whom that friend asked. Lee knows
  // none of them.
  const noor = await user('Noor Khan');
  const lee = await user('Lee Park');
  const noorsFriend = await user('Noor Friend');
  const further = await user('One Further');
  await befriend(noor, noorsFriend);
  await befriend(noorsFriend, further);
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(lee.id, await request(noor, lee, 'pending', { door: 'id' })),
    { skipped: 'not_eligible' }, 'the asker\'s friend has other friends'
  );

  // The same on the other side: Ravi's friend asked somebody else, and Hana
  // knows none of them.
  const hana = await user('Hana Ito');
  const ravi = await user('Ravi Shah');
  const ravisFriend = await user('Ravi Friend');
  const beyond = await user('One Beyond');
  await befriend(ravi, ravisFriend);
  await befriend(ravisFriend, beyond);
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(ravi.id, await request(hana, ravi, 'pending', { door: 'id' })),
    { skipped: 'not_eligible' }, 'the recipient\'s friend has other friends'
  );
  assert.strictEqual(sent.length, 1);
});

test('a plan links two people only when both said yes to the same one', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const hana = await user('Hana Ito');
  const data = await request(maya, sam, 'pending', { door: 'id' });

  // Sam is in Hana's plan. Maya is in a plan of her own, and not in Hana's.
  const hanas = await plan(hana, { name: 'Bowling', when: '2 days' });
  await invite(hanas, hana, sam, 'accepted', { link: 'none' });
  await plan(maya, { name: 'Friday tacos', when: '2 days' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' }, 'each in a different plan');

  // Hana invites Maya. An invite Maya has not answered, or has turned down,
  // does not put her in the plan.
  await invite(hanas, hana, maya, 'invited', { link: 'none' });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' }, 'the asker is only invited');
  await pool.query("UPDATE flock_members SET status = 'declined' WHERE flock_id = $1 AND user_id = $2", [hanas, maya.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'not_eligible' }, 'the asker declined');

  // Maya says yes.
  await pool.query("UPDATE flock_members SET status = 'accepted' WHERE flock_id = $1 AND user_id = $2", [hanas, maya.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { sent: true });
});

test('an invite between friends is mailed whichever of the two had asked the other', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  // Sam was the one who asked Maya, and Maya said yes.
  await befriend(sam, maya);
  const flockId = await plan(maya, { name: 'Friday tacos', when: '2 days' });
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(sam.id, await invite(flockId, maya, sam, 'invited', { link: 'none' })),
    { sent: true }
  );
});

test('the code door writes that the request came through the code, and the id door does not', async () => {
  const maya = await signedIn('Maya Patel');
  const sam = await signedIn('Sam Lee', { code: 'FLOCK-SAMXX222' });
  const noor = await signedIn('Noor Khan');

  // Maya has Sam's code. Nothing reaches a phone, so the email follows.
  const byCode = await post('/api/friends/add-by-code', maya, { code: 'FLOCK-SAMXX222' });
  assert.strictEqual(byCode.status, 200, JSON.stringify(byCode.body));
  assert.deepStrictEqual(await viaCode(maya, sam), { status: 'pending', via_code: true });
  assert.ok(await until(() => sent.length === 1), 'the request through the code is mailed');
  assert.strictEqual(sent[0].to, sam.email);
  assert.strictEqual(sent[0].subject, 'Maya Patel wants to be friends on Flock');

  // Noor found Maya's account some other way and asks by id.
  const byId = await post('/api/friends/request', noor, { user_id: maya.id });
  assert.strictEqual(byId.status, 200, JSON.stringify(byId.body));
  assert.deepStrictEqual(await viaCode(noor, maya), { status: 'pending', via_code: false });
  assert.ok(await until(async () => {
    const r = await pool.query("SELECT 1 FROM push_sends WHERE user_id = $1 AND outcome = 'no-device'", [maya.id]);
    return r.rows.length === 1;
  }), 'the push was tried and found no device');
  await quiet();
  assert.strictEqual(sent.length, 1, 'and nothing was mailed for it');
  assert.deepStrictEqual(await ledger(maya.id), []);
});

test('a request put back to pending carries the door of the new request, not of the old one', async () => {
  // Sam once asked Maya through Maya's code, Maya said no, and Sam took the
  // request back. The row is still there, with the old door on it.
  const maya = await signedIn('Maya Patel', { code: 'FLOCK-MAYA2222' });
  const sam = await signedIn('Sam Lee', { code: 'FLOCK-SAM22222' });
  await request(sam, maya, 'withdrawn', { door: 'code' });

  // Maya now asks Sam by id. The row turns round, and it is a request through
  // the id door: Sam is not mailed.
  const byId = await post('/api/friends/request', maya, { user_id: sam.id });
  assert.strictEqual(byId.status, 200, JSON.stringify(byId.body));
  assert.deepStrictEqual(await viaCode(maya, sam), { status: 'pending', via_code: false });
  assert.ok(await until(async () => {
    const r = await pool.query("SELECT 1 FROM push_sends WHERE user_id = $1 AND outcome = 'no-device'", [sam.id]);
    return r.rows.length === 1;
  }), 'the push was tried');
  await quiet();
  assert.strictEqual(sent.length, 0);

  // The same history between Noor and Lee, and Noor asks through Lee's code.
  const noor = await signedIn('Noor Khan');
  const lee = await signedIn('Lee Park', { code: 'FLOCK-PARK2222' });
  await request(lee, noor, 'withdrawn', { door: 'id' });
  const byCode = await post('/api/friends/add-by-code', noor, { code: 'FLOCK-PARK2222' });
  assert.strictEqual(byCode.status, 200, JSON.stringify(byCode.body));
  assert.deepStrictEqual(await viaCode(noor, lee), { status: 'pending', via_code: true });
  assert.ok(await until(() => sent.length === 1), 'through the code it is mailed');
  assert.strictEqual(sent[0].to, lee.email);
});


test('a second request the same day, from anybody and of either kind, sends nothing more', async () => {
  const maya = await user('Maya Patel');
  const noor = await user('Noor Khan');
  const sam = await user('Sam Lee');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam)), { sent: true });
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(noor, sam)), { skipped: 'already_today' });
  const flockId = await plan(noor);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await invite(flockId, noor, sam, 'invited', { link: 'common' })), { skipped: 'already_today' });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual((await ledger(sam.id)).length, 1);

  // A day later the next one goes.
  await pool.query("UPDATE push_sends SET created_at = NOW() - INTERVAL '25 hours' WHERE user_id = $1", [sam.id]);
  assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(sam.id, { type: 'friend_request', fromUserId: String(noor.id) }),
    { sent: true }
  );
  assert.strictEqual(sent.length, 2);
});

test('an ordinary push ledger row is not mistaken for an email', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  await pool.query("INSERT INTO push_sends (user_id, push_type, outcome) VALUES ($1, 'friend_request', 'no-device')", [sam.id]);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam)), { sent: true });
});

test('eight requests landing in the same instant send exactly one email', async () => {
  const sam = await user('Sam Lee');
  const askers = [];
  for (let i = 0; i < 8; i += 1) askers.push(await user(`Asker ${i}`));
  const payloads = [];
  for (const a of askers) payloads.push(await request(a, sam));
  const results = await Promise.all(payloads.map((data) => noDeviceEmail.emailInsteadOfPush(sam.id, data)));
  assert.strictEqual(results.filter((r) => r.sent).length, 1, JSON.stringify(results));
  assert.strictEqual(results.filter((r) => r.skipped === 'already_today').length, 7, JSON.stringify(results));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual((await ledger(sam.id)).length, 1);
});

test('a send that never left hands the day back; one whose fate is unknown keeps it', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);

  sendMode = 'refused';
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'refused' });
  assert.deepStrictEqual(await ledger(sam.id), [], 'a refusal is not an email');

  sendMode = 'no_mailer';
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'no_mailer' });
  assert.deepStrictEqual(await ledger(sam.id), []);

  sendMode = 'unknown';
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'unknown' });
  assert.strictEqual((await ledger(sam.id)).length, 1, 'it may have arrived, so nothing else goes today');

  sendMode = 'ok';
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, data), { skipped: 'already_today' });
  assert.strictEqual(sent.length, 0);
});


test('one account can cause ten emails an hour and no more, and the refused ones keep their day', async () => {
  const maya = await user('Maya Patel');
  const results = [];
  const people = [];
  for (let i = 0; i < noDeviceEmail.SENDER_HOURLY + 2; i += 1) {
    const p = await user(`Person ${i}`);
    people.push(p);
    results.push(await noDeviceEmail.emailInsteadOfPush(p.id, await request(maya, p)));
  }
  assert.strictEqual(results.filter((r) => r.sent).length, noDeviceEmail.SENDER_HOURLY);
  assert.deepStrictEqual(results.slice(noDeviceEmail.SENDER_HOURLY), [{ skipped: 'sender_budget' }, { skipped: 'sender_budget' }]);
  assert.strictEqual(sent.length, noDeviceEmail.SENDER_HOURLY);
  // The person the budget refused has not used up their one email.
  const last = people[people.length - 1];
  assert.deepStrictEqual(await ledger(last.id), []);
  const noor = await user('Noor Khan');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(last.id, await request(noor, last)), { sent: true });
});


test('the stop page reads on GET, writes on POST, and the next email is refused', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const token = encodeURIComponent(mintUnsubscribeToken(sam.email));
  const url = `${base}/api/unsubscribe/activity?token=${token}`;

  const page = await fetch(url);
  assert.strictEqual(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('Stop these emails to this address?'), html);
  assert.ok(html.includes('Requests, invites and answers still show up in the app.'), html);
  assert.ok(!html.includes(sam.email), 'the page does not print the address');
  assert.strictEqual(await suppression.suppressionReason(sam.email), null, 'a GET writes nothing');

  // What a mail client's one-click button sends.
  const done = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'List-Unsubscribe=One-Click',
  });
  assert.strictEqual(done.status, 200);
  assert.ok((await done.text()).includes('These emails are off'));
  suppression.resetCache();
  assert.strictEqual(await suppression.suppressionReason(sam.email), 'unsubscribe');

  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(sam.id, await request(maya, sam)), { skipped: 'suppressed' });
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);

  const bad = await fetch(`${base}/api/unsubscribe/activity?token=not-a-token`);
  assert.strictEqual(bad.status, 400);
});


const io = { sockets: { adapter: { rooms: new Map() } }, to: () => ({ emit: () => {} }) };

test('a friend request push that finds no device becomes the email', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  assert.strictEqual(provider.calls, 1, 'the push was tried first');
  assert.ok(await until(() => sent.length === 1), 'the email followed');
  assert.strictEqual(sent[0].to, sam.email);
  assert.ok(await until(async () => {
    const r = await pool.query('SELECT outcome FROM push_sends WHERE user_id = $1 ORDER BY id', [sam.id]);
    return r.rows.map((x) => x.outcome).sort().join() === 'emailed,no-device';
  }), 'the ledger shows the miss and the email');
});

test('an invite push that finds no device becomes the email too', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const flockId = await plan(maya, { name: 'Bowling' });
  const data = await invite(flockId, maya, sam);
  await pushHelper.pushIfOffline(io, sam.id, 'Maya Patel invited you to a flock', 'Bowling', data);
  assert.ok(await until(() => sent.length === 1));
  assert.strictEqual(sent[0].subject, 'Maya Patel invited you to Bowling');
});

async function guestAnswer(flockId, name, { status = 'in', hidden = false, host = false, retired = false } = {}) {
  const r = await pool.query(
    `INSERT INTO guest_rsvps (flock_id, name, status, is_hidden, is_host, retired_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN NOW() END) RETURNING id`,
    [flockId, name, status, hidden, host, retired]
  );
  return { type: 'guest_rsvp', flockId: String(flockId), fromUserId: `guest:${r.rows[0].id}` };
}

async function memberAnswer(flockId, who, status = 'accepted') {
  await pool.query('INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, $3)', [flockId, who.id, status]);
  return { type: 'flock_rsvp', flockId: String(flockId), fromUserId: String(who.id) };
}

test('an answer push that finds no device becomes one email to the host, and the rest that day send nothing', async () => {
  const host = await user('Sam Lee');
  const flockId = await plan(host);
  const first = await guestAnswer(flockId, 'Lee');
  await pushHelper.pushIfOffline(io, host.id, 'Lee is in!', 'Friday tacos', first);
  assert.ok(await until(() => sent.length === 1));
  const m = sent[0];
  assert.strictEqual(m.to, host.email);
  assert.strictEqual(m.category, 'activity');
  assert.strictEqual(m.subject, 'Someone answered your plan');
  assert.ok(m.text.includes('You have a new answer on Friday tacos.'), m.text);
  assert.ok(m.text.includes(`Open it to see who's in: https://www.flockcorp.com/app?flock=${flockId}`), m.text);
  assert.deepStrictEqual(await ledger(host.id), [{ push_type: 'guest_rsvp', outcome: 'emailed' }]);
  const second = await memberAnswer(flockId, await user('Maya Patel'));
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(host.id, second), { skipped: 'already_today' });
  assert.strictEqual(sent.length, 1);
});

test('a member who joins and the digest of several answers are mailed too', async () => {
  const host = await user('Sam Lee');
  const joined = await memberAnswer(await plan(host), await user('Maya Patel'));
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(host.id, joined), { sent: true });
  const other = await user('Ana Ruiz');
  const flockId = await plan(other);
  const digest = { type: 'flock_rsvp', flockId: String(flockId) };
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(other.id, digest), { skipped: 'not_eligible' }, 'nobody has answered');
  await guestAnswer(flockId, 'Lee');
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(other.id, digest), { sent: true });
});

test('an answer that is a no, taken down, the host\'s own or from a blocked person mails nobody', async () => {
  const host = await user('Sam Lee');
  const flockId = await plan(host);
  const refused = async (data, label, to = host) => assert.deepStrictEqual(
    await noDeviceEmail.emailInsteadOfPush(to.id, data), { skipped: 'not_eligible' }, label);
  await refused(await guestAnswer(flockId, 'A', { status: 'out' }), 'out');
  await refused(await guestAnswer(flockId, 'B', { hidden: true }), 'hidden');
  await refused(await guestAnswer(flockId, 'C', { host: true }), 'host');
  await refused(await guestAnswer(flockId, 'D', { retired: true }), 'retired');
  await refused(await memberAnswer(flockId, await user('Not Yet'), 'invited'), 'invited');
  const blocked = await user('Blocked');
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [host.id, blocked.id]);
  await refused(await memberAnswer(flockId, blocked), 'blocked');
  await refused({ type: 'flock_rsvp', flockId: String(flockId) }, 'digest with none of them counting');
  const yes = await guestAnswer(flockId, 'Lee');
  await refused(yes, 'somebody who is not the host', await user('Maya Patel'));
  for (const opts of [{ status: 'cancelled' }, { status: 'completed' }, { when: '-1 hour' }]) {
    await refused(await guestAnswer(await plan(host, opts), 'Lee'), JSON.stringify(opts));
  }
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await noDeviceEmail.emailInsteadOfPush(host.id, yes), { sent: true });
});

test('a push that landed, one that failed, and any other kind send no email', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);

  provider.answer = { sent: 1, failed: 0 };
  await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  provider.answer = { sent: 0, failed: 1 };
  await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  // Every device attended: the app is open on it, which is not "no device".
  provider.answer = { sent: 0, failed: 0, attended: 1 };
  await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  // No device, but not one of the kinds that are mailed.
  provider.answer = { sent: 0, failed: 0 };
  await pushHelper.pushIfOffline(io, sam.id, 'You are now friends', 'Maya Patel accepted your friend request.', { type: 'friend_accepted', fromUserId: String(maya.id) });
  assert.strictEqual(provider.calls, 4);
  await quiet();
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);
});

test('a retry aimed at named devices that have since gone sends no email', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  const device = async (name) => (await pool.query(
    "INSERT INTO device_tokens (user_id, token, device_type) VALUES ($1, $2, 'ios') RETURNING id",
    [sam.id, `tok-${name}-${sam.id}`]
  )).rows[0].id;
  await device('phone');
  const tablet = await device('tablet');

  // The phone took it; the tablet answered with an error a second try can fix.
  provider.answer = { sent: 1, failed: 1, retryIds: [tablet] };
  await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  const queued = async () => (await pool.query('SELECT token_ids FROM push_outbox WHERE user_id = $1', [sam.id])).rows;
  assert.ok(await until(async () => (await queued()).length === 1), 'the retry was queued');
  assert.deepStrictEqual((await queued())[0].token_ids, [tablet], 'and names the tablet only');

  // Sam signs out everywhere before the retry is due.
  await pool.query('DELETE FROM device_tokens WHERE user_id = $1', [sam.id]);
  await pool.query("UPDATE push_outbox SET next_attempt_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [sam.id]);
  provider.answer = { sent: 0, failed: 0 };
  await pushHelper.sweepPushOutbox();
  await quiet();
  assert.strictEqual(provider.calls, 2, 'the retry was tried');
  assert.strictEqual(sent.length, 0, 'the phone already had it');
  assert.ok(!(await ledger(sam.id)).some((row) => row.outcome === 'emailed'));
  await pool.query('DELETE FROM push_outbox WHERE user_id = $1', [sam.id]);
});

test('a retry for the whole account that finds every device gone becomes the email', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  await pool.query("INSERT INTO device_tokens (user_id, token, device_type) VALUES ($1, $2, 'ios')", [sam.id, `tok-only-${sam.id}`]);

  // Nothing was delivered and no device is named: the retry is for the account.
  provider.answer = { sent: 0, failed: 1 };
  await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  const queued = async () => (await pool.query('SELECT token_ids FROM push_outbox WHERE user_id = $1', [sam.id])).rows;
  assert.ok(await until(async () => (await queued()).length === 1), 'the retry was queued');
  assert.strictEqual((await queued())[0].token_ids, null);

  await pool.query('DELETE FROM device_tokens WHERE user_id = $1', [sam.id]);
  await pool.query("UPDATE push_outbox SET next_attempt_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [sam.id]);
  provider.answer = { sent: 0, failed: 0 };
  await pushHelper.sweepPushOutbox();
  assert.ok(await until(() => sent.length === 1), 'nobody was told, so the email goes');
  assert.strictEqual(sent[0].to, sam.email);
  await pool.query('DELETE FROM push_outbox WHERE user_id = $1', [sam.id]);
});

test('a pair with a block between them gets neither the push nor the email', async () => {
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  await pool.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)', [sam.id, maya.id]);
  const out = await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  assert.strictEqual(out.skipped, true);
  assert.strictEqual(provider.calls, 0, 'the visibility gate refused it before the provider');
  await quiet();
  assert.strictEqual(sent.length, 0);
});

test('with the switch off the push path behaves exactly as before', async () => {
  delete process.env.NO_DEVICE_EMAIL_ENABLED;
  const maya = await user('Maya Patel');
  const sam = await user('Sam Lee');
  const data = await request(maya, sam);
  const out = await pushHelper.pushIfOffline(io, sam.id, 'New friend request', 'Maya Patel wants to be friends', data);
  assert.deepStrictEqual({ sent: out.sent, failed: out.failed }, { sent: 0, failed: 0 });
  await quiet();
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await ledger(sam.id), []);
});
