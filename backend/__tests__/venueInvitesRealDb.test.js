'use strict';
// A venue's own link (services/venueInvites.js), against a real, migrated Postgres: what it opens
// on, the account and the listing a sign-up through it leaves behind, and what it refuses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const PG_PORT = pickEmbeddedPgPort('venueInvitesRealDb');
const DB_NAME = 'flock_venue_invites_test';
process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
process.env.PGSSLMODE = 'disable';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'venue-invites-db-test-secret';
process.env.VENUE_BILLING_ENABLED = 'true';
for (const k of ['RESEND_API_KEY', 'VENUE_AUTO_VERIFY', 'MODERATION_ALERT_EMAIL', 'VENUE_NOTICE_COPY_EMAIL']) delete process.env[k];

// One listed place with a weekly night and one date (services/listedNights.js).
const dayAhead = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const weekdayAhead = (n) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${dayAhead(n)}T12:00:00Z`).getUTCDay()];
const LISTED_ID = 'ChIJinviteListed000001';
const stub = (name, exports) => {
  const file = require.resolve(name);
  require.cache[file] = { id: file, filename: file, loaded: true, children: [], paths: [], exports };
};
stub('../data/weeklyNights.json', { read: dayAhead(0), off: [], places: [[LISTED_ID, 'Listed Lanes', 'Allentown', 40.6, -75.47, [[weekdayAhead(2), '19:00', 'Trivia night']]]] });
stub('../data/listedDays.json', { days: [{ date: dayAhead(1), places: [[LISTED_ID, 'Listed Lanes', 'Allentown', 40.6, -75.47, [['21:00', "New Year's Eve party"]]]] }] });

const emailService = require('../services/emailService');
const venueInvites = require('../services/venueInvites');
const { sealInvite, readInvite } = venueInvites;

let pg;
let pool;
let dataDir;
let server;
let base;
let sent = [];
let logged = [];
const realLog = console.log;

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-venueinvites-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'venueInvitesRealDb', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  pool = require('../config/database');
  await require('../db/migrate').migrate(pool);

  const app = express();
  app.use(express.json());
  app.set('io', null);
  app.use('/api/auth', require('../routes/auth'));
  app.use('/api/venue-profile', require('../routes/venueProfile'));
  server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  console.log = realLog;
  if (server) await new Promise((r) => server.close(r));
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'venueInvitesRealDb');
});

test.beforeEach(() => {
  sent = [];
  logged = [];
  delete process.env.VENUE_AUTO_VERIFY;
  venueInvites.__test.use({});
  emailService.sendEmail = async (payload) => { sent.push(payload); return { sent: true, id: 'stubbed' }; };
  console.log = (...words) => { logged.push(words.join(' ')); };
});

test.afterEach(() => { console.log = realLog; });

const post = async (url, body, session) => {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const get = async (url, session) => {
  const res = await fetch(base + url, { headers: { Authorization: `Bearer ${session}` } });
  return { status: res.status, body: await res.json() };
};
const settled = () => new Promise((r) => { setTimeout(r, 60); });

let seq = 0;
// One link in the file, and the sign-up a person fills in on its page.
function link(over = {}) {
  seq += 1;
  const invite = {
    email: `hello${seq}@lanes${seq}.com`, placeId: `ChIJinvite${String(seq).padStart(17, '0')}`,
    name: `Test Lanes ${seq}`, category: 'Activity / Games', town: 'Allentown, PA', published: true, until: '2099-01-01', ...over,
  };
  const made = sealInvite(invite);
  venueInvites.__test.use({ [made.id]: made.sealed });
  return { ...made, invite, form: { name: 'Lou', email: invite.email, password: 'Password1', date_of_birth: '1980-12-31', venue: true, venue_invite: made.token } };
}

const account = async (email) => (await pool.query(
  `SELECT u.id, u.role, u.email_verified, u.verified_email, p.business_name, p.category, p.location, p.google_place_id,
          p.verified, p.verification_requested_at
     FROM users u LEFT JOIN venue_profiles p ON p.user_id = u.id WHERE u.email = $1`, [email])).rows;

test('a link opens on its venue, and a token that is unknown, cut short or over opens nothing', async () => {
  const { token, invite } = link();
  const open = await post('/api/auth/venue-invite', { token });
  assert.deepEqual([open.status, open.body], [200, { state: 'open', name: invite.name, town: 'Allentown, PA', email: invite.email }]);

  const other = token.replace(/^./, (c) => (c === '2' ? '3' : '2'));
  for (const bad of [other, token.slice(0, 21), `${token}x`, '', null, 7, [token], { token }]) {
    const res = await post('/api/auth/venue-invite', { token: bad });
    assert.deepEqual([bad, res.status], [bad, 410]);
    assert.equal(res.body.name, undefined);
  }
  const over = link({ until: '2026-01-01' });
  assert.equal((await post('/api/auth/venue-invite', { token: over.token })).status, 410);
  assert.equal((await post('/api/auth/signup', over.form)).status, 410);
  assert.deepEqual(await account(over.invite.email), []);
});

test('a link shows the nights its account will start with, and they are there once it is made', async () => {
  const { token, form } = link({ placeId: LISTED_ID });
  const nights = [
    { title: "New Year's Eve party", event_date: dayAhead(1), event_time: '9 PM', starts_at: '21:00' },
    { title: 'Trivia night', event_date: dayAhead(2), event_time: '7 PM', starts_at: '19:00', repeats_weekly: true },
  ];
  assert.deepEqual((await post('/api/auth/venue-invite', { token })).body.nights, nights);
  const made = await post('/api/auth/signup', form);
  assert.equal(made.body.venueVerified, true, JSON.stringify(made.body));
  const { rows } = await pool.query('SELECT title, event_date, event_time, repeats_weekly FROM venue_events WHERE venue_user_id = $1 ORDER BY event_date', [made.body.user.id]);
  assert.deepEqual(rows, nights.map((n) => ({ title: n.title, event_date: n.event_date, event_time: n.event_time, repeats_weekly: n.repeats_weekly === true })));
  const again = await post('/api/auth/venue-invite', { token });
  assert.deepEqual([again.body.state, again.body.nights], ['account', undefined]);
});

test('signing up through it: confirmed, on Flock and verified, with no second email to open', async () => {
  const { form, invite } = link();
  const made = await post('/api/auth/signup', form);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.emailVerificationRequired, false);
  assert.equal(made.body.venueVerified, true);
  assert.deepEqual([made.body.user.role, made.body.user.email_verified], ['venue_owner', true]);

  const [row] = await account(invite.email);
  assert.deepEqual(row, {
    id: made.body.user.id, role: 'venue_owner', email_verified: true, verified_email: invite.email,
    business_name: invite.name, category: 'Activity / Games', location: 'Allentown, PA', google_place_id: invite.placeId,
    verified: true, verification_requested_at: null,
  });

  // The session it answers with is an owner's, and the dashboard's first read finds the listing.
  const profile = await get('/api/venue-profile', made.body.token);
  assert.equal(profile.status, 200);
  assert.deepEqual([profile.body.business_name, profile.body.verification_status, profile.body.tier], [invite.name, 'verified', 'free']);

  await settled();
  assert.ok(!logged.some((line) => /verification link for/.test(line)), 'a confirmation email went out as well');
  const toOwner = sent.filter((m) => m.to === invite.email);
  assert.deepEqual(toOwner.map((m) => m.subject), [`${invite.name} is verified on Flock`]);
  const toOperator = sent.filter((m) => m.to !== invite.email);
  assert.deepEqual(toOperator.map((m) => m.subject), [`Venue verified automatically: ${invite.name}`]);
  assert.match(toOperator[0].text, /because the owner opened the link we mailed to the address on the venue's own website\./);

  const { rows: audit } = await pool.query(
    "SELECT action, moderator_id, reason FROM moderation_actions WHERE target_user_id = $1", [row.id]);
  assert.deepEqual(audit, [{
    action: 'venue_verified', moderator_id: null,
    reason: "Automatic: the owner came in by the link mailed to the address on the venue's own website.",
  }]);
});

test('Roost stays paid for a venue that came in by its link', async () => {
  const { form } = link();
  const made = await post('/api/auth/signup', form);
  const { rows } = await pool.query('SELECT 1 FROM venue_subscriptions WHERE user_id = $1', [made.body.user.id]);
  assert.deepEqual(rows, []);
});

test('an address the venue does not print on its own site waits for a person', async () => {
  const { form, invite } = link({ published: false });
  const made = await post('/api/auth/signup', form);
  assert.deepEqual([made.status, made.body.venueVerified, made.body.user.email_verified], [201, false, true]);
  const [row] = await account(invite.email);
  assert.equal(row.verified, false);
  assert.ok(row.verification_requested_at);
  await settled();
  assert.deepEqual(sent.map((m) => m.subject), [`Venue verification requested: ${invite.name}`]);
});

test('with self-verifying claims switched off, every one waits for a person', async () => {
  process.env.VENUE_AUTO_VERIFY = 'off';
  const { form, invite } = link();
  const made = await post('/api/auth/signup', form);
  assert.equal(made.body.venueVerified, false);
  assert.equal((await account(invite.email))[0].verified, false);
});

test('the link signs up its own address and no other', async () => {
  const { form, invite } = link();
  const stranger = await post('/api/auth/signup', { ...form, email: 'someone.else@example.com' });
  assert.equal(stranger.status, 410);
  assert.deepEqual(await account('someone.else@example.com'), []);
  assert.deepEqual(await account(invite.email), []);

  for (const bad of [{ a: 1 }, ['x'], 7, true]) {
    const res = await post('/api/auth/signup', { ...form, venue_invite: bad });
    assert.deepEqual([bad, res.status], [bad, 400]);
  }
  assert.deepEqual(await account(invite.email), []);
});

test('a hyphen is part of a Yahoo address: it signs up, confirms and signs in as it is written', async () => {
  const { form, invite } = link({ email: 'Main-Street.Lanes@yahoo.com' });
  assert.deepEqual([(await post('/api/auth/signup', form)).status, await account('main@yahoo.com')], [201, []]);
  const [row] = await account('main-street.lanes@yahoo.com');
  assert.deepEqual([row.email_verified, row.business_name], [true, invite.name]);
  assert.equal((await post('/api/auth/login', { email: invite.email, password: form.password })).status, 200);
});

test('a link used once opens on the sign-in, and signs nobody up again', async () => {
  const { form, token, invite } = link();
  assert.equal((await post('/api/auth/signup', form)).status, 201);
  assert.equal((await post('/api/auth/venue-invite', { token })).body.state, 'account');
  assert.equal((await post('/api/auth/signup', form)).status, 400);
  assert.equal((await account(invite.email)).length, 1);
});

// An account made the ordinary way, before its link was opened.
const signUp = async (email, confirmed = true) => {
  const made = await post('/api/auth/signup', { name: 'Lou', email, password: 'Password1', date_of_birth: '1980-12-31', venue: true });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  if (confirmed) {
    await pool.query('UPDATE users SET email_verified = TRUE, verified_email = email WHERE id = $1', [made.body.user.id]);
    await pool.query('UPDATE email_verifications SET used_at = NOW() WHERE user_id = $1', [made.body.user.id]);
  }
  sent = [];
  return { id: made.body.user.id, session: made.body.token };
};
const accept = (token, session) => post('/api/auth/accept-venue-invite', { token }, session);

test('an account that was there first gets the venue by signing in, once', async () => {
  const { token, invite } = link({ placeId: 'ChIJinviteThereFirst01' });
  const { id, session } = await signUp(invite.email);
  const res = await accept(token, session);
  assert.deepEqual([res.status, res.body], [200, { verified: true, opened: true }]);
  const [row] = await account(invite.email);
  assert.deepEqual([row.role, row.business_name, row.google_place_id, row.verified], ['venue_owner', invite.name, invite.placeId, true]);
  await settled();
  assert.deepEqual(sent.filter((m) => m.to === invite.email).map((m) => m.subject), [`${invite.name} is verified on Flock`]);

  // Opened again it changes nothing and mails nobody.
  sent = [];
  assert.deepEqual((await accept(token, session)).body, { verified: true, opened: true });
  await settled();
  assert.deepEqual(sent, []);
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM moderation_actions WHERE target_user_id = $1 AND action = 'venue_verified'", [id]);
  assert.equal(rows[0].n, 1);
});

test('the link confirms the address it was mailed to, for an account still waiting on its email', async () => {
  const { token, invite } = link();
  const { session } = await signUp(invite.email, false);
  assert.deepEqual((await accept(token, session)).body, { verified: true, opened: true });
  const [row] = await account(invite.email);
  assert.deepEqual([row.email_verified, row.verified_email, row.verified], [true, invite.email, true]);
});

test('an account at another address waits for a person, and one not confirmed gets nothing', async () => {
  const { token, invite } = link();
  const own = `lou${seq}@example.com`;
  const waiting = await signUp(own, false);
  const refused = await accept(token, waiting.session);
  assert.deepEqual([refused.status, refused.body.emailVerificationRequired], [403, true]);
  assert.equal((await account(own))[0].business_name, null);

  await pool.query('UPDATE users SET email_verified = TRUE, verified_email = email WHERE id = $1', [waiting.id]);
  await pool.query('UPDATE email_verifications SET used_at = NOW() WHERE user_id = $1', [waiting.id]);
  assert.deepEqual((await accept(token, waiting.session)).body, { verified: false, opened: true });
  const [row] = await account(own);
  assert.deepEqual([row.role, row.business_name, row.verified, Boolean(row.verification_requested_at)], ['venue_owner', invite.name, false, true]);
  await settled();
  assert.deepEqual(sent.map((m) => m.subject), [`Venue verification requested: ${invite.name}`]);

  // The person who decides hears of it once.
  sent = [];
  assert.deepEqual((await accept(token, waiting.session)).body, { verified: false, opened: true });
  await settled();
  assert.deepEqual(sent, []);
});

test('a venue set up by hand is verified by its link, and an account with another venue keeps that one', async () => {
  const { token, invite } = link();
  const byHand = await signUp(invite.email);
  await pool.query("INSERT INTO venue_profiles (user_id, business_name, category, google_place_id) VALUES ($1, 'Lanes, our own words', 'Activity / Games', $2)", [byHand.id, invite.placeId]);
  assert.deepEqual((await accept(token, byHand.session)).body, { verified: true, opened: true });
  assert.deepEqual([(await account(invite.email))[0].business_name, (await account(invite.email))[0].verified], ['Lanes, our own words', true]);

  const second = link();
  const elsewhere = await signUp(second.invite.email);
  await pool.query("INSERT INTO venue_profiles (user_id, business_name, category, google_place_id) VALUES ($1, 'Another place', 'Cafe / Coffee', 'ChIJanotherPlace00001')", [elsewhere.id]);
  assert.deepEqual((await accept(second.token, elsewhere.session)).body, { verified: false, opened: false });
  const [row] = await account(second.invite.email);
  assert.deepEqual([row.business_name, row.verified, row.role], ['Another place', false, 'user']);
});

test('nobody signed out, with a link that is over or with a taken venue is given one', async () => {
  const { token, invite, form } = link();
  assert.equal((await accept(token, undefined)).status, 401);
  assert.equal((await post('/api/auth/signup', form)).status, 201);
  const second = link({ placeId: invite.placeId });
  const { session } = await signUp(second.invite.email);
  assert.equal((await accept(second.token, session)).status, 409);
  const over = link({ until: '2026-01-01' });
  assert.equal((await accept(over.token, session)).status, 410);
  assert.equal((await account(second.invite.email))[0].business_name, null);
});

test('a place another account holds is not opened twice', async () => {
  const first = link();
  assert.equal((await post('/api/auth/signup', first.form)).status, 201);
  const second = link({ placeId: first.invite.placeId });
  assert.equal((await post('/api/auth/venue-invite', { token: second.token })).body.state, 'taken');
  const res = await post('/api/auth/signup', second.form);
  assert.equal(res.status, 409);
  assert.deepEqual(await account(second.invite.email), []);
});

test('an account goes on as any other when the address could not be confirmed by the link', async () => {
  const { form, invite } = link();
  const realQuery = pool.query;
  let refuse = true;
  pool.query = function query(text, ...rest) {
    if (refuse && /INSERT INTO email_verifications/.test(String(text))) {
      refuse = false;
      return Promise.reject(new Error('connection lost'));
    }
    return realQuery.call(this, text, ...rest);
  };
  const realError = console.error;
  console.error = () => {};
  try {
    const made = await post('/api/auth/signup', form);
    assert.deepEqual([made.status, made.body.emailVerificationRequired], [201, true]);
  } finally {
    pool.query = realQuery;
    console.error = realError;
  }
  const [row] = await account(invite.email);
  assert.deepEqual([row.email_verified, row.business_name], [false, null]);
});

test('the file gives away no venue: a hash and a sealed entry, and a changed one does not open', () => {
  const { token, id, sealed, invite } = link();
  assert.match(token, /^[1-9A-HJ-NP-Za-km-z]{22}$/);
  assert.match(id, /^[0-9a-f]{32}$/);
  const raw = Buffer.from(sealed, 'base64').toString('latin1');
  for (const word of [invite.email, invite.name, invite.placeId, token]) assert.ok(!raw.includes(word));

  assert.deepEqual(readInvite(token), invite);
  const changed = Buffer.from(sealed, 'base64');
  changed[changed.length - 1] ^= 1;
  const realError = console.error;
  console.error = () => {};
  try {
    venueInvites.__test.use({ [id]: changed.toString('base64') });
    assert.equal(readInvite(token), null);
  } finally {
    console.error = realError;
  }

  const { FILE } = venueInvites.__test;
  if (!fs.existsSync(FILE)) return;
  for (const [key, value] of Object.entries(JSON.parse(fs.readFileSync(FILE, 'utf8')))) {
    assert.match(key, /^[0-9a-f]{32}$/);
    assert.match(value, /^[A-Za-z0-9+/]+=*$/);
  }
});

// Last: turning a child away also keeps further sign-ups from this machine out for a while.
test('the sign-up rules hold for it: a child is turned away and a short password is refused', async () => {
  const { form, invite } = link();
  assert.equal((await post('/api/auth/signup', { ...form, password: 'short' })).status, 400);
  const child = await post('/api/auth/signup', { ...form, date_of_birth: `${new Date().getFullYear() - 9}-12-31` });
  assert.equal(child.status, 403);
  assert.deepEqual(await account(invite.email), []);
});
