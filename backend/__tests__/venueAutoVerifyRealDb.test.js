'use strict';
// Against a real, migrated Postgres: what a claim that verifies itself leaves behind, whose
// address counts as proved, the sweep of claims still waiting, and the operator script.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const express = require('express');
const jwt = require('jsonwebtoken');

const { Pool } = require('pg');
const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const { pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres } = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'venue-auto-verify-db-test-secret';
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
delete process.env.VENUE_AUTO_VERIFY;
delete process.env.VENUE_BILLING_ENABLED;
delete process.env.MODERATION_ALERT_EMAIL;
delete process.env.VENUE_NOTICE_COPY_EMAIL;

const PG_PORT = pickEmbeddedPgPort('venueAutoVerifyRealDb');
const DB_NAME = 'flock_venue_auto_verify_test';
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
// Before config/database is required: its Pool reads this at require time.
process.env.DATABASE_URL = DB_URL;
for (const k of ['PGHOST', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGPORT']) delete process.env[k];
let pg;
let testPool;
let dataDir;
const appPool = require('../config/database');
const realQuery = appPool.query;
const realConnect = appPool.connect;

const emailService = require('../services/emailService');
const realSendEmail = emailService.sendEmail;
const placeDetailsCache = require('../services/placeDetailsCache');
const placesBudget = require('../utils/placesBudget');
const venueProfileRoutes = require('../routes/venueProfile');
const adminRoutes = require('../routes/admin');
const venueClaimDecision = require('../services/venueClaimDecision');
const { autoVerifyClaim, grantApprovedClaims, notifyVerifiedAutomatically, requestForgottenClaims, sweepPendingClaims } = venueClaimDecision;
const { migrate } = require('../db/migrate');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'ops', 'verifyVenueClaim.js');

// Google's answer for each listing: its website. Nothing else leaves this machine.
const sites = new Map();
let lookups = [];
// What a test makes happen while the next listing is being read, before Google answers.
let duringLookup = null;
const realFetch = global.fetch;
global.fetch = async (url) => {
  const asked = /^https:\/\/places\.googleapis\.com\/v1\/places\/([^?]+)/.exec(String(url));
  if (!asked) throw new Error(`unexpected outbound request: ${String(url).slice(0, 80)}`);
  const id = decodeURIComponent(asked[1]);
  lookups.push(id);
  const event = duringLookup;
  duringLookup = null;
  if (event) await event();
  return { status: 200, json: async () => ({ id, websiteUri: sites.get(id) }) };
};

let server;
let base;
let admin;
let sent = [];

test.before(async () => {
  dataDir = path.join(os.tmpdir(), `flock-venueautoverify-pg-${Date.now()}`);
  pg = createEmbeddedPostgres(EmbeddedPostgres, { suite: 'venueAutoVerifyRealDb', port: PG_PORT, databaseDir: dataDir });
  await startEmbeddedPostgres(pg);
  await pg.createDatabase(DB_NAME);
  testPool = new Pool({ connectionString: DB_URL });
  await migrate(testPool);
  appPool.query = (text, params) => testPool.query(text, params);
  appPool.connect = () => testPool.connect();

  const app = express();
  app.use(express.json());
  app.set('io', null);
  app.use('/api/venue-profile', venueProfileRoutes);
  app.use('/api/admin', adminRoutes);
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;

  const { rows } = await testPool.query(
    `INSERT INTO users (email, password, name, role, email_verified)
     VALUES ('auto-verify-admin@example.com', 'x', 'Admin', 'admin', true) RETURNING id`
  );
  admin = rows[0].id;
});

test.after(async () => {
  global.fetch = realFetch;
  emailService.sendEmail = realSendEmail;
  if (server) await new Promise((r) => server.close(r));
  appPool.query = realQuery;
  appPool.connect = realConnect;
  await testPool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  removeTempDir(dataDir, 'venueAutoVerifyRealDb');
});

test.beforeEach(() => {
  sent = [];
  lookups = [];
  duringLookup = null;
  delete process.env.VENUE_AUTO_VERIFY;
  placeDetailsCache.__test.reset();
  placesBudget.__resetPlacesBudget();
  venueClaimDecision.__test.reset();
  // This suite must never mail anyone.
  emailService.sendEmail = async (payload) => { sent.push(payload); return { sent: true, id: 'stubbed' }; };
});

// ── helpers ─────────────────────────────────────────────────────────────────

let seq = 0;

// A venue owner at `domain` who proved the address with a confirmation link, unless `over`
// says otherwise: `proved` is users.verified_email, `link` the confirmation link on record.
// An override may be a function of the owner's address.
async function owner(domain, over = {}) {
  seq += 1;
  const email = `owner${seq}@${domain}`;
  const u = {
    confirmed: true, proved: email, provider: null, created: null, banned: false,
    link: { email, used: true },
    ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, typeof v === 'function' ? v(email) : v])),
  };
  const { rows } = await testPool.query(
    `INSERT INTO users (email, password, name, role, email_verified, verified_email,
                        oauth_provider, oauth_id, is_banned, created_at)
     VALUES ($1, 'x', $2, 'venue_owner', $3, $4, $5, $6, $7, COALESCE($8::timestamptz, NOW()))
     RETURNING id`,
    [email, `Owner ${seq}`, u.confirmed, u.proved, u.provider, u.provider ? `subject-${seq}` : null, u.banned, u.created]
  );
  const id = rows[0].id;
  if (u.link) {
    await testPool.query(
      `INSERT INTO email_verifications (user_id, selector, verifier_hash, email, expires_at, used_at)
       VALUES ($1, $2, 'digest', $3, NOW() + INTERVAL '1 day', CASE WHEN $4::boolean THEN NOW() END)`,
      [id, `selector-${seq}`, u.link.email, u.link.used]
    );
  }
  return { id, email };
}

let places = 0;
// An unverified claim by `who` on a listing of its own, whose website is `site`.
async function claim(who, site, name = 'The Heron Bar') {
  places += 1;
  const place = `ChIJautoVerifyPlace${String(places).padStart(4, '0')}`;
  if (site) sites.set(place, site);
  const { rows } = await testPool.query(
    `INSERT INTO venue_profiles (user_id, business_name, location, google_place_id, verified)
     VALUES ($1, $2, '12 Dock St', $3, false) RETURNING id`,
    [who.id, name, place]
  );
  return { id: rows[0].id, place };
}

async function call(method, p, { as, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (as) headers.Authorization = `Bearer ${jwt.sign({ userId: as, tv: 0 }, process.env.JWT_SECRET)}`;
  const res = await realFetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

const request = (who) => call('POST', '/api/venue-profile/request-verification', { as: who.id });

async function state(profileId) {
  const { rows } = await testPool.query(
    'SELECT verified, verification_requested_at IS NOT NULL AS requested, google_place_id FROM venue_profiles WHERE id = $1',
    [profileId]
  );
  return rows[0];
}

async function audits(profileId) {
  const { rows } = await testPool.query(
    `SELECT moderator_id, target_user_id, action, content_type, content_id, reason
       FROM moderation_actions
      WHERE content_type = 'venue_profile' AND content_id = $1 ORDER BY id`,
    [profileId]
  );
  return rows;
}

// The row POST /request-verification hands the automatic check.
async function routeRow(profileId) {
  const { rows } = await testPool.query(
    `SELECT p.id, p.google_place_id, p.verified, p.verification_requested_at,
            p.business_name, p.location, u.email AS owner_email,
            u.email_verified AS owner_email_verified, u.is_banned AS owner_banned
       FROM venue_profiles p
       JOIN users u ON u.id = p.user_id
      WHERE p.id = $1`,
    [profileId]
  );
  return rows[0];
}

const turn = () => new Promise((resolve) => setImmediate(resolve));
// The mail goes out after the answer.
async function mailed(count) {
  const deadline = Date.now() + 5000;
  while (sent.length < count && Date.now() < deadline) await turn();
  for (let i = 0; i < 5; i += 1) await turn();
  return sent;
}

// Marks a claim requested, as the route leaves it. `daysAgo` places it in the queue.
const markRequested = (profileId, daysAgo = 0) => testPool.query(
  "UPDATE venue_profiles SET verification_requested_at = NOW() - ($2::int * INTERVAL '1 day') WHERE id = $1",
  [profileId, daysAgo]
);

const VERIFIED = { verification_status: 'verified', verification_requested_at: null, message: 'Your venue is verified.' };
const automatic = (domain) => `Automatic: the owner's confirmed address is on the listing's own website (${domain}).`;

// Earlier tests leave claims waiting and mail on its way. Tests that count either start with none.
async function noneWaiting() {
  await testPool.query('UPDATE venue_profiles SET verification_requested_at = NULL WHERE verified = false');
  for (let i = 0; i < 20; i += 1) await turn();
  sent = [];
  lookups = [];
}

// A claim waiting since `daysAgo`, by a new owner at `domain`, on a listing whose website is `site`.
async function waiting(name, daysAgo, { domain = 'heronbar.com', site = 'https://www.heronbar.com/', over = {} } = {}) {
  const who = await owner(domain, over);
  const room = await claim(who, site, name);
  await markRequested(room.id, daysAgo);
  return { ...room, who, name };
}

const verifiedOf = (...claims) => Promise.all(claims.map(async (c) => (await state(c.id)).verified));
const told = () => sent.map((m) => `${m.to}: ${m.subject}`).sort();
const noticesFor = (...claims) => claims.flatMap((c) => [
  `${c.who.email}: ${c.name} is verified on Flock`,
  `social@flockcorp.com: Venue verified automatically: ${c.name}`,
]).sort();

// ── the request route ───────────────────────────────────────────────────────

test('a request from the listing\'s own domain is verified, and its audit row names no moderator', async () => {
  const ava = await owner('heronbar.com');
  const heron = await claim(ava, 'https://www.heronbar.com/');

  const res = await request(ava);
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, VERIFIED);
  assert.deepStrictEqual(await state(heron.id), { verified: true, requested: false, google_place_id: heron.place });
  assert.deepStrictEqual(await audits(heron.id), [{
    moderator_id: null,
    target_user_id: ava.id,
    action: 'venue_verified',
    content_type: 'venue_profile',
    content_id: heron.id,
    reason: automatic('heronbar.com'),
  }]);
  assert.deepStrictEqual(lookups, [heron.place]);

  const mail = await mailed(2);
  assert.deepStrictEqual(mail.map((m) => `${m.to}: ${m.subject}`).sort(), [
    `${ava.email}: The Heron Bar is verified on Flock`,
    'social@flockcorp.com: Venue verified automatically: The Heron Bar',
  ]);

  // The board: out of the claims to decide, and in the audit log with nobody as its moderator.
  const queue = await call('GET', '/api/admin/venues/unverified', { as: admin });
  assert.strictEqual(queue.status, 200, queue.text);
  assert.ok(!queue.body.venues.some((v) => v.id === heron.id), 'a verified claim is still in the queue');
  const logged = await call('GET', '/api/admin/moderation-actions', { as: admin });
  assert.strictEqual(logged.status, 200, logged.text);
  const entry = logged.body.actions.find((a) => a.content_type === 'venue_profile' && a.content_id === heron.id);
  assert.strictEqual(entry.action, 'venue_verified');
  assert.strictEqual(entry.moderator_id, null);
  assert.strictEqual(entry.moderator_name, null);
  assert.strictEqual(entry.reason, automatic('heronbar.com'));

  // Asking again changes nothing.
  const again = await request(ava);
  assert.strictEqual(again.body.message, 'This venue is already verified.');
  assert.strictEqual((await audits(heron.id)).length, 1);
});

test('a listing with another website, or none, leaves the request pending and nothing written', async () => {
  for (const site of ['https://www.dockstreetgrill.com/', 'https://www.heronbar.com/menu', undefined]) {
    const ava = await owner('heronbar.com');
    const heron = await claim(ava, site);
    const res = await request(ava);
    assert.strictEqual(res.status, 200, res.text);
    assert.strictEqual(res.body.verification_status, 'pending', String(site));
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
    assert.deepStrictEqual(await audits(heron.id), []);
  }
  const mail = await mailed(3);
  assert.deepStrictEqual([...new Set(mail.map((m) => m.subject))], ['Venue verification requested: The Heron Bar']);
});

test('with the switch off the same request waits for a person', async () => {
  process.env.VENUE_AUTO_VERIFY = 'off';
  const ava = await owner('heronbar.com');
  const heron = await claim(ava, 'https://www.heronbar.com/');
  const res = await request(ava);
  assert.strictEqual(res.body.verification_status, 'pending');
  assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
  assert.deepStrictEqual(lookups, []);

  // On again, the next press verifies it.
  delete process.env.VENUE_AUTO_VERIFY;
  assert.deepStrictEqual((await request(ava)).body, VERIFIED);
  assert.deepStrictEqual((await audits(heron.id)).map((a) => a.action), ['venue_verified']);
});

test('only an address the account proved verifies a claim by itself', async (t) => {
  const BEFORE_CONFIRMATION = '2026-08-14T23:59:59Z';
  const cases = [
    ['a confirmation link sent to this address and used', {}, true],
    ['a provider sign-in', { provider: 'google', link: null }, true],
    ['an address in other letter case than the one proved', { proved: (email) => email.toUpperCase() }, true],
    ['an account made before addresses were confirmed', { created: BEFORE_CONFIRMATION }, false],
    ['a provider account made before addresses were confirmed', { created: BEFORE_CONFIRMATION, provider: 'google', link: null }, false],
    ['a confirmed flag with no proved address', { proved: null }, false],
    ['a proved address that is not this one', { proved: 'someone@elsewhere.com' }, false],
    ['a link that was sent and never used', { link: (email) => ({ email, used: false }) }, false],
    ['a used link for another address', { link: () => ({ email: 'someone@elsewhere.com', used: true }) }, false],
    ['no link and no provider', { link: null }, false],
  ];
  for (const [name, over, verifies] of cases) {
    await t.test(name, async () => {
      lookups = [];
      const ava = await owner('heronbar.com', over);
      const heron = await claim(ava, 'https://www.heronbar.com/');

      const res = await request(ava);
      assert.strictEqual(res.status, 200, res.text);
      assert.strictEqual(res.body.verification_status, verifies ? 'verified' : 'pending');
      assert.strictEqual((await state(heron.id)).verified, verifies);
      assert.strictEqual((await audits(heron.id)).length, verifies ? 1 : 0);
      assert.deepStrictEqual(lookups, verifies ? [heron.place] : [], 'a claim that cannot verify itself costs no lookup');
    });
  }
});

test('once a person says no, the claim waits for a person', async () => {
  const ava = await owner('heronbar.com');
  const heron = await claim(ava, 'https://www.heronbar.com/');
  assert.deepStrictEqual((await request(ava)).body, VERIFIED);

  const undone = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: false, reason: 'Not the owner.' } });
  assert.strictEqual(undone.status, 200, undone.text);
  assert.deepStrictEqual(await state(heron.id), { verified: false, requested: false, google_place_id: heron.place });

  lookups = [];
  placeDetailsCache.__test.reset();
  const asked = await request(ava);
  assert.strictEqual(asked.body.verification_status, 'pending');
  assert.match(asked.body.message, /^Request received\./);
  const pressedAgain = await request(ava);
  assert.strictEqual(pressedAgain.body.verification_status, 'pending');
  assert.match(pressedAgain.body.message, /^Your request is already in\./);
  assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
  assert.deepStrictEqual(lookups, [], 'the listing was looked up for a claim a person turned down');
  assert.deepStrictEqual((await audits(heron.id)).map((a) => [a.action, a.moderator_id]), [
    ['venue_verified', null],
    ['venue_unverified', admin],
  ]);

  // A person's yes is the last word in the same way: after it, a move to another listing of
  // the same business verifies itself again.
  const byHand = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: true, googlePlaceId: heron.place } });
  assert.strictEqual(byHand.status, 200, byHand.text);
  const SECOND = 'ChIJautoVerifySecondRoom1';
  sites.set(SECOND, 'https://heronbar.com');
  // The way PUT /api/venue-profile leaves a claim moved to another listing.
  await testPool.query(
    'UPDATE venue_profiles SET google_place_id = $2, verified = false, verification_requested_at = NULL WHERE id = $1',
    [heron.id, SECOND]
  );
  assert.deepStrictEqual((await request(ava)).body, VERIFIED);
  assert.deepStrictEqual(await state(heron.id), { verified: true, requested: false, google_place_id: SECOND });
  assert.deepStrictEqual((await audits(heron.id)).map((a) => [a.action, a.moderator_id]), [
    ['venue_verified', null],
    ['venue_unverified', admin],
    ['venue_verified', admin],
    ['venue_verified', null],
  ]);
});

test('a claim a person declined stays declined on the next request', async () => {
  const ava = await owner('heronbar.com');
  // Declined while its listing had no website to match.
  const heron = await claim(ava, undefined);
  assert.strictEqual((await request(ava)).body.verification_status, 'pending');
  const declined = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: false } });
  assert.strictEqual(declined.status, 200, declined.text);

  sites.set(heron.place, 'https://www.heronbar.com/');
  placeDetailsCache.__test.reset();
  assert.strictEqual((await request(ava)).body.verification_status, 'pending');
  assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
  assert.deepStrictEqual((await audits(heron.id)).map((a) => a.action), ['venue_unverified']);
});

test('a press that finds the venue verified since it was first read says so, and writes, checks and mails nothing', async (t) => {
  const REQUEST_WRITE = /UPDATE venue_profiles\s+SET verification_requested_at = NOW\(\)/;
  for (const [name, waitsAlready] of [['nothing was requested yet', false], ['the request was pending', true]]) {
    await t.test(name, async () => {
      await noneWaiting();
      const ava = await owner('heronbar.com');
      const heron = await claim(ava, 'https://www.heronbar.com/');
      if (waitsAlready) await markRequested(heron.id);

      // A person verifies the claim after the handler has read it and before it writes the request.
      const redirected = appPool.query;
      let interrupted = false;
      let byHand;
      appPool.query = async (text, params) => {
        if (!interrupted && REQUEST_WRITE.test(text)) {
          interrupted = true;
          byHand = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: true, googlePlaceId: heron.place } });
        }
        return redirected(text, params);
      };
      let res;
      try { res = await request(ava); } finally { appPool.query = redirected; }
      assert.strictEqual(byHand.status, 200, byHand.text);

      assert.strictEqual(res.status, 200, res.text);
      assert.deepStrictEqual(res.body, {
        verification_status: 'verified', verification_requested_at: null, message: 'This venue is already verified.',
      });
      assert.deepStrictEqual(await state(heron.id), { verified: true, requested: false, google_place_id: heron.place },
        'a request time was written onto a verified venue');
      assert.deepStrictEqual(lookups, [], 'the listing of a verified venue was looked up');
      assert.deepStrictEqual((await audits(heron.id)).map((a) => [a.action, a.moderator_id]), [['venue_verified', admin]]);
      await mailed(1);
      assert.deepStrictEqual(told(), [`${ava.email}: The Heron Bar is verified on Flock`], 'the mail of the person\'s decision is the only one');
    });
  }
});

// ── the statement's own refusals ────────────────────────────────────────────

test('the decision refuses what changed while the listing was being read, and writes nothing', async (t) => {
  await t.test('another account verified on the place', async () => {
    const ava = await owner('heronbar.com');
    const heron = await claim(ava, 'https://www.heronbar.com/');
    await testPool.query('UPDATE venue_profiles SET verification_requested_at = NOW() WHERE id = $1', [heron.id]);
    const row = await routeRow(heron.id);
    const rival = await owner('heronbar.com');
    await testPool.query(
      `INSERT INTO venue_profiles (user_id, business_name, google_place_id, verified) VALUES ($1, 'The Rival', $2, true)`,
      [rival.id, heron.place]
    );
    assert.strictEqual(await autoVerifyClaim(row, ava.id), null);
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
    assert.deepStrictEqual(await audits(heron.id), []);
  });

  await t.test('the claim moved to another listing', async () => {
    const ava = await owner('heronbar.com');
    const heron = await claim(ava, 'https://www.heronbar.com/');
    await testPool.query('UPDATE venue_profiles SET verification_requested_at = NOW() WHERE id = $1', [heron.id]);
    const row = await routeRow(heron.id);
    const ELSEWHERE = 'ChIJautoVerifyElsewhere01';
    await testPool.query('UPDATE venue_profiles SET google_place_id = $2 WHERE id = $1', [heron.id, ELSEWHERE]);
    assert.strictEqual(await autoVerifyClaim(row, ava.id), null);
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: ELSEWHERE });
    assert.deepStrictEqual(await audits(heron.id), []);
  });

  await t.test('the owner was banned', async () => {
    const ava = await owner('heronbar.com');
    const heron = await claim(ava, 'https://www.heronbar.com/');
    await markRequested(heron.id);
    const row = await routeRow(heron.id);
    await testPool.query('UPDATE users SET is_banned = true WHERE id = $1', [ava.id]);
    lookups = [];
    assert.strictEqual(await autoVerifyClaim(row, ava.id), null);
    assert.deepStrictEqual(lookups, []);
    assert.deepStrictEqual(await audits(heron.id), []);
  });

  await t.test('a person verified it first', async () => {
    const ava = await owner('heronbar.com');
    const heron = await claim(ava, 'https://www.heronbar.com/');
    await markRequested(heron.id);
    const row = await routeRow(heron.id);
    const byHand = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: true, googlePlaceId: heron.place } });
    assert.strictEqual(byHand.status, 200, byHand.text);
    lookups = [];
    assert.strictEqual(await autoVerifyClaim(row, ava.id), null);
    // Nor when the owner's request lands after the person's yes.
    await markRequested(heron.id);
    assert.strictEqual(await autoVerifyClaim(row, ava.id), null);
    assert.deepStrictEqual(lookups, []);
    assert.deepStrictEqual((await audits(heron.id)).map((a) => [a.action, a.moderator_id]), [['venue_verified', admin]]);
  });

  await t.test('nobody asked for the claim to be verified', async () => {
    const ava = await owner('heronbar.com');
    const heron = await claim(ava, 'https://www.heronbar.com/');
    lookups = [];
    assert.strictEqual(await autoVerifyClaim(await routeRow(heron.id), ava.id), null);
    assert.deepStrictEqual(lookups, []);
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: false, google_place_id: heron.place });
    assert.deepStrictEqual(await audits(heron.id), []);
  });

  await t.test('and verifies the claim nothing happened to', async () => {
    const ava = await owner('heronbar.com');
    const heron = await claim(ava, 'https://www.heronbar.com/');
    await markRequested(heron.id);
    const out = await autoVerifyClaim(await routeRow(heron.id), ava.id);
    assert.strictEqual(out.domain, 'heronbar.com');
    assert.strictEqual(out.row.id, heron.id);
    assert.strictEqual(out.row.owner_email, ava.email);
    assert.strictEqual((await state(heron.id)).verified, true);
  });
});

const refusal = (profileId, domain) => `[venue-verification] profile #${profileId}: the address is on the listing's website (${domain}) `
  + "but the place was taken or changed, the claim was decided or removed, or the owner's address "
  + 'or standing changed while the listing was read, so this check verified nothing.';

// What a check printed about claims while `run` ran, with the console put back as it was.
async function printedBy(run) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  try { await run(); } finally { console.log = realLog; }
  return lines.filter((line) => line.startsWith('[venue-verification]'));
}

// A press on a claim that already waits, with `event` committed while its listing is being
// read. Resolves to the answer and to what the check printed.
async function pressedDuring(who, event) {
  let failure = null;
  duringLookup = () => Promise.resolve().then(event).catch((err) => { failure = err; });
  let res;
  const printed = await printedBy(async () => { res = await request(who); });
  if (failure) throw failure;
  assert.strictEqual(duringLookup, null, 'the listing was never read');
  return { res, printed };
}

test('the grant is refused when the claim is decided, or its owner changes, while the listing is being read', async (t) => {
  await t.test('a person declined the claim', async () => {
    await noneWaiting();
    const heron = await waiting('The Heron Bar', 0);
    const { res, printed } = await pressedDuring(heron.who, async () => {
      const declined = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: false, reason: 'Not the owner.' } });
      assert.strictEqual(declined.status, 200, declined.text);
    });
    assert.strictEqual(res.status, 200, res.text);
    assert.strictEqual(res.body.verification_status, 'pending');
    assert.deepStrictEqual(printed, [refusal(heron.id, 'heronbar.com')], 'the statement was not what refused');
    assert.deepStrictEqual(lookups, [heron.place]);
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: false, google_place_id: heron.place });
    assert.deepStrictEqual((await audits(heron.id)).map((a) => [a.action, a.moderator_id]), [['venue_unverified', admin]]);
    await mailed(1);
    assert.deepStrictEqual(told(), [`${heron.who.email}: About your verification request for The Heron Bar`],
      'the owner is told of the decline and of nothing else');
  });

  await t.test('a person declined the claim and the owner asked again', async () => {
    await noneWaiting();
    const heron = await waiting('The Heron Bar', 0);
    const { res, printed } = await pressedDuring(heron.who, async () => {
      const declined = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: false } });
      assert.strictEqual(declined.status, 200, declined.text);
      const again = await request(heron.who);
      assert.match(again.body.message, /^Request received\./);
    });
    assert.strictEqual(res.body.verification_status, 'pending');
    assert.ok(printed.includes(refusal(heron.id, 'heronbar.com')), 'the statement was not what refused');
    // The claim waits again, and the person's no is all that stands against it.
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
    assert.deepStrictEqual((await audits(heron.id)).map((a) => [a.action, a.moderator_id]), [['venue_unverified', admin]]);
    await mailed(2);
    assert.deepStrictEqual(told(), [
      `${heron.who.email}: About your verification request for The Heron Bar`,
      'social@flockcorp.com: Venue verification requested: The Heron Bar',
    ]);
  });

  await t.test('the owner moved the account to another address', async () => {
    await noneWaiting();
    const heron = await waiting('The Heron Bar', 0);
    const { res, printed } = await pressedDuring(heron.who, () => testPool.query(
      // What PUT /api/users/profile writes for a new address: both proof fields cleared.
      'UPDATE users SET email = $2, email_verified = FALSE, verified_email = NULL, updated_at = NOW() WHERE id = $1',
      [heron.who.id, `moved${heron.who.id}@elsewhere.com`]
    ));
    assert.strictEqual(res.body.verification_status, 'pending');
    assert.deepStrictEqual(printed, [refusal(heron.id, 'heronbar.com')], 'the statement was not what refused');
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
    assert.deepStrictEqual(await audits(heron.id), []);
    assert.deepStrictEqual(await mailed(0), [], 'somebody was mailed');
  });

  await t.test('the owner proved another address', async () => {
    await noneWaiting();
    const heron = await waiting('The Heron Bar', 0);
    const moved = `moved${heron.who.id}@dockstreetgrill.com`;
    const { res, printed } = await pressedDuring(heron.who, async () => {
      await testPool.query('UPDATE users SET email = $2, verified_email = $2 WHERE id = $1', [heron.who.id, moved]);
      await testPool.query(
        `INSERT INTO email_verifications (user_id, selector, verifier_hash, email, expires_at, used_at)
         VALUES ($1, $2, 'digest', $3, NOW() + INTERVAL '1 day', NOW())`,
        [heron.who.id, `selector-moved-${heron.who.id}`, moved]
      );
    });
    assert.strictEqual(res.body.verification_status, 'pending');
    assert.deepStrictEqual(printed, [refusal(heron.id, 'heronbar.com')], 'the statement was not what refused');
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
    assert.deepStrictEqual(await audits(heron.id), []);
    assert.deepStrictEqual(await mailed(0), [], 'somebody was mailed');

    // The account may still verify itself, so its listing is read again: what the grant lacked
    // was the address the listing had matched.
    lookups = [];
    placeDetailsCache.__test.reset();
    assert.strictEqual((await request(heron.who)).body.verification_status, 'pending');
    assert.deepStrictEqual(lookups, [heron.place]);
  });

  await t.test('the owner was banned', async () => {
    await noneWaiting();
    const heron = await waiting('The Heron Bar', 0);
    const { res, printed } = await pressedDuring(heron.who, () => testPool.query(
      'UPDATE users SET is_banned = true WHERE id = $1', [heron.who.id]
    ));
    assert.strictEqual(res.body.verification_status, 'pending');
    assert.deepStrictEqual(printed, [refusal(heron.id, 'heronbar.com')], 'the statement was not what refused');
    assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
    assert.deepStrictEqual(await audits(heron.id), []);
    assert.deepStrictEqual(await mailed(0), [], 'somebody was mailed');
  });
});

test('two checks of one claim at the same moment verify it once', async () => {
  await noneWaiting();
  const heron = await waiting('The Heron Bar', 0);
  const row = await routeRow(heron.id);

  // The listing answers only once both checks have read that the claim may verify itself, so
  // both go on to the statement.
  const redirected = appPool.query;
  let mayAnswers = 0;
  let decisions = 0;
  let bothMay;
  const bothAsked = new Promise((resolve) => { bothMay = resolve; });
  appPool.query = (text, params) => {
    const answer = redirected(text, params);
    if (/UPDATE venue_profiles SET verified/.test(text)) decisions += 1;
    if (!/^\s*SELECT 1\s+FROM venue_profiles p/.test(text)) return answer;
    return answer.then((out) => {
      mayAnswers += 1;
      if (mayAnswers === 2) bothMay();
      return out;
    });
  };
  duringLookup = async () => {
    await bothAsked;
    for (let i = 0; i < 5; i += 1) await turn();
  };
  let outs;
  let printed;
  try {
    printed = await printedBy(async () => {
      outs = await Promise.all([autoVerifyClaim(row, heron.who.id), autoVerifyClaim(row, heron.who.id)]);
    });
  } finally {
    appPool.query = redirected;
  }
  assert.strictEqual(decisions, 2, 'one of the checks never reached the statement');
  assert.deepStrictEqual(lookups, [heron.place], 'the two checks share one read of the listing');
  assert.deepStrictEqual(outs.map((out) => out === null).sort(), [false, true], 'one check verifies, and the other resolves to null');
  const granted = outs.find(Boolean);
  assert.strictEqual(granted.row.id, heron.id);
  assert.deepStrictEqual(printed, [refusal(heron.id, 'heronbar.com')]);

  // Each caller tells the owner and the operator about a claim its own check verified.
  for (const auto of outs.filter(Boolean)) await notifyVerifiedAutomatically(row, auto);
  assert.deepStrictEqual(await state(heron.id), { verified: true, requested: false, google_place_id: heron.place });
  assert.deepStrictEqual(await audits(heron.id), [{
    moderator_id: null,
    target_user_id: heron.who.id,
    action: 'venue_verified',
    content_type: 'venue_profile',
    content_id: heron.id,
    reason: automatic('heronbar.com'),
  }]);
  assert.deepStrictEqual(told(), noticesFor(heron), 'the owner and the operator are told once each');
});

// ── the sweep ───────────────────────────────────────────────────────────────

test('the sweep verifies waiting claims in the order of their profiles, as many listings a run as its limit', async () => {
  await noneWaiting();
  // Requested in another order than the profiles were made: the profile's id decides.
  const first = await waiting('First Room', 1);
  const second = await waiting('Second Room', 3);
  const third = await waiting('Third Room', 2);

  assert.deepStrictEqual(await sweepPendingClaims({ limit: 1 }), { checked: 1, verified: 1 });
  assert.deepStrictEqual(await verifiedOf(first, second, third), [true, false, false]);
  assert.deepStrictEqual(lookups, [first.place]);
  assert.deepStrictEqual(told(), noticesFor(first));

  assert.deepStrictEqual(await sweepPendingClaims({ limit: 1 }), { checked: 1, verified: 1 });
  assert.deepStrictEqual(await verifiedOf(first, second, third), [true, true, false]);

  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 1, verified: 1 });
  assert.deepStrictEqual(await verifiedOf(first, second, third), [true, true, true]);
  assert.deepStrictEqual(lookups, [first.place, second.place, third.place]);
  assert.deepStrictEqual(told(), noticesFor(first, second, third), 'each owner and the operator are told once for each claim');

  for (const c of [first, second, third]) {
    assert.deepStrictEqual(await state(c.id), { verified: true, requested: false, google_place_id: c.place });
    assert.deepStrictEqual(await audits(c.id), [{
      moderator_id: null,
      target_user_id: c.who.id,
      action: 'venue_verified',
      content_type: 'venue_profile',
      content_id: c.id,
      reason: automatic('heronbar.com'),
    }]);
  }

  // Nothing waits now, so a run reads no listing and tells nobody anything.
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 0, verified: 0 });
  assert.strictEqual(lookups.length, 3);
  assert.strictEqual(sent.length, 6);
});

test('a claim that cannot verify itself costs the sweep no lookup and no place in its limit, and nobody is told about one that stays pending', async () => {
  await noneWaiting();
  const stay = [
    await waiting('Public Mailbox', 9, { domain: 'gmail.com' }),
    await waiting('Unconfirmed', 8, { over: { confirmed: false, proved: null, link: null } }),
    await waiting('Banned', 7, { over: { banned: true } }),
    await waiting('Old Account', 6, { over: { created: '2026-08-14T23:59:59Z' } }),
  ];
  const elsewhere = await waiting('Other Website', 5, { site: 'https://www.dockstreetgrill.com/' });
  const one = await waiting('First Match', 4);
  const two = await waiting('Second Match', 3);

  assert.deepStrictEqual(await sweepPendingClaims({ limit: 2 }), { checked: 2, verified: 1 });
  assert.deepStrictEqual(lookups, [elsewhere.place, one.place], 'only claims that could verify themselves were looked up');
  assert.deepStrictEqual(await verifiedOf(...stay, elsewhere, one, two), [false, false, false, false, false, true, false]);
  assert.deepStrictEqual(told(), noticesFor(one));

  // The next run goes on from the claim the first one stopped at.
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 2 }), { checked: 1, verified: 1 });
  assert.deepStrictEqual(lookups, [elsewhere.place, one.place, two.place]);
  assert.deepStrictEqual(await verifiedOf(...stay, elsewhere, one, two), [false, false, false, false, false, true, true]);
  assert.deepStrictEqual(told(), noticesFor(one, two));

  // The one after starts over: the listing that did not match is read again, from the copy
  // kept a few minutes.
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 2 }), { checked: 1, verified: 0 });
  assert.deepStrictEqual(lookups, [elsewhere.place, one.place, two.place]);
  assert.deepStrictEqual(told(), noticesFor(one, two), 'a claim that stays pending was mailed about');
  for (const c of [...stay, elsewhere]) {
    assert.deepStrictEqual(await state(c.id), { verified: false, requested: true, google_place_id: c.place });
    assert.deepStrictEqual(await audits(c.id), []);
  }
});

// A claim whose owner finished set-up `minutes` ago and never asked to be verified.
async function unasked(name, { minutes = 60, domain = 'heronbar.com', site = 'https://www.heronbar.com/', over = {} } = {}) {
  const who = await owner(domain, over);
  const room = await claim(who, site, name);
  await testPool.query("UPDATE venue_profiles SET created_at = NOW() - $2 * INTERVAL '1 minute', updated_at = NOW() - $2 * INTERVAL '1 minute' WHERE id = $1", [room.id, minutes]);
  return { ...room, who, name };
}
// Claims other tests left behind are put out of reach.
async function nobodyUnasked() {
  await noneWaiting();
  await testPool.query('UPDATE venue_profiles SET updated_at = NOW() WHERE verified = false');
}

test('an owner who never asked is asked for once: verified when the site matches, else the operator hears', async () => {
  await nobodyUnasked();
  const own = await unasked('Own Site');
  const gmail = await unasked('Mailbox Owner', { domain: 'gmail.com' });

  assert.deepStrictEqual(await requestForgottenClaims(), { asked: 2, verified: 1 });
  assert.deepStrictEqual(await state(own.id), { verified: true, requested: false, google_place_id: own.place });
  assert.deepStrictEqual(await state(gmail.id), { verified: false, requested: true, google_place_id: gmail.place });
  assert.deepStrictEqual(told(), [...noticesFor(own), 'social@flockcorp.com: Venue verification requested: Mailbox Owner'].sort());
  const note = sent.find((m) => m.subject === 'Venue verification requested: Mailbox Owner');
  assert.match(note.text, /^Mailbox Owner finished venue set-up on Flock and is waiting to be verified\./);

  assert.deepStrictEqual(await requestForgottenClaims(), { asked: 0, verified: 0 });
  assert.strictEqual(sent.length, 3, 'a second run told somebody again');
});

test('a second address gets every claim notice, never the owner\'s own email, and one of the two is enough', async () => {
  await nobodyUnasked();
  const own = await unasked('Copied One');
  const gmail = await unasked('Copied Two', { domain: 'gmail.com' });
  process.env.VENUE_NOTICE_COPY_EMAIL = 'desk@flockcorp.com';
  try {
    await requestForgottenClaims();
    assert.deepStrictEqual(told(), [
      ...noticesFor(own),
      'social@flockcorp.com: Venue verification requested: Copied Two',
      'desk@flockcorp.com: Venue verified automatically: Copied One',
      'desk@flockcorp.com: Venue verification requested: Copied Two',
    ].sort());
    const pair = sent.filter((m) => /Copied Two/.test(m.subject));
    assert.deepStrictEqual({ ...pair[0], to: null }, { ...pair[1], to: null });
    assert.strictEqual((await state(gmail.id)).requested, true);

    emailService.sendEmail = async ({ to }) => (to === 'desk@flockcorp.com' ? { sent: true } : { sent: false, error: 'down' });
    const notice = { subject: 's', lead: 'l', board: 'b', link: 'k', next: 'n' };
    assert.strictEqual((await venueClaimDecision.sendClaimNotice({ id: 1 }, 'X', notice)).sent, true);
    emailService.sendEmail = async () => ({ sent: false, error: 'down' });
    assert.strictEqual((await venueClaimDecision.sendClaimNotice({ id: 1 }, 'X', notice)).error, 'down');

    const seen = [];
    emailService.sendEmail = async ({ to }) => { seen.push(to); return { sent: true }; };
    for (const value of ['SOCIAL@flockcorp.com', 'not an address', '']) {
      process.env.VENUE_NOTICE_COPY_EMAIL = value;
      await venueClaimDecision.sendClaimNotice({ id: 1 }, 'X', notice);
    }
    assert.deepStrictEqual(seen, Array(3).fill('social@flockcorp.com'), 'the same or a bad address sends no copy');
  } finally {
    delete process.env.VENUE_NOTICE_COPY_EMAIL;
  }
});

test('nobody is asked for who is mid set-up, unconfirmed, banned, without a listing, turned down, or on a place somebody holds', async () => {
  await nobodyUnasked();
  await unasked('Mid Set-up', { minutes: 5 });
  await unasked('Unconfirmed', { over: { confirmed: false, proved: null, link: null } });
  await unasked('Banned', { over: { banned: true } });
  const unlisted = await unasked('No Listing');
  await testPool.query('UPDATE venue_profiles SET google_place_id = NULL WHERE id = $1', [unlisted.id]);
  const refused = await unasked('Turned Down');
  await testPool.query(
    `INSERT INTO moderation_actions (moderator_id, target_user_id, action, content_type, content_id, reason)
     VALUES ($1, $2, 'venue_unverified', 'venue_profile', $3, 'no')`,
    [admin, refused.who.id, refused.id]
  );
  const held = await unasked('Held');
  const holder = await unasked('Holder', { minutes: 5 });
  await testPool.query('UPDATE venue_profiles SET google_place_id = $2, verified = true WHERE id = $1', [holder.id, held.place]);

  assert.deepStrictEqual(await requestForgottenClaims(), { asked: 0, verified: 0 });
  assert.deepStrictEqual(sent, []);
  assert.deepStrictEqual(lookups, []);
});

test('a claim the settings approve is verified once, and only as it was checked', async () => {
  await nobodyUnasked();
  const good = await waiting('Approved Room', 1, { domain: 'gmail.com' });
  const moved = await waiting('Moved Room', 1, { domain: 'gmail.com' });
  const other = await waiting('Other Owner', 1, { domain: 'gmail.com' });
  const unproved = await waiting('Unproved Owner', 1, { domain: 'gmail.com', over: { confirmed: false, proved: null, link: null } });
  const unnamed = await waiting('Unnamed', 1, { domain: 'gmail.com' });
  process.env.VENUE_APPROVED_CLAIMS = [
    `${good.id}:${good.place}:${good.who.email.toUpperCase()}`,
    `${moved.id}:ChIJsomewhereElse:${moved.who.email}`,
    `${other.id}:${other.place}:${good.who.email}`,
    `${unproved.id}:${unproved.place}:${unproved.who.email}`,
    `999999:${good.place}:${good.who.email}`,
    `${unnamed.id}`, `${unnamed.id}:${unnamed.place}`, `x:${unnamed.place}:${unnamed.who.email}`, '',
  ].join(', ');
  try {
    assert.strictEqual(await grantApprovedClaims(), 1);
    assert.deepStrictEqual(await verifiedOf(good, moved, other, unproved, unnamed), [true, false, false, false, false]);
    assert.deepStrictEqual(told(), [
      `${good.who.email}: Approved Room is verified on Flock`,
      'social@flockcorp.com: Venue approved: Approved Room',
    ]);
    const closing = sent.find((m) => m.subject === 'Venue approved: Approved Room');
    assert.match(closing.text, /^Approved Room was checked by a person and is verified on Flock\./);
    assert.ok(closing.text.includes(`Owner account: ${good.who.email}`) && closing.text.includes('Nothing is needed from you.'));
    assert.deepStrictEqual((await audits(good.id)).map((a) => [a.moderator_id, a.action, a.reason]),
      [[null, 'venue_verified', 'Approved by the operator in the deployment settings.']]);

    // Taken away by a person later and asked for again: the old entry does not give it back.
    await testPool.query('UPDATE venue_profiles SET verified = false WHERE id = $1', [good.id]);
    await testPool.query(
      `INSERT INTO moderation_actions (moderator_id, target_user_id, action, content_type, content_id, reason)
       VALUES ($1, $2, 'venue_unverified', 'venue_profile', $3, 'no')`,
      [admin, good.who.id, good.id]
    );
    await markRequested(good.id, 0);
    assert.strictEqual(await grantApprovedClaims(), 0);
    assert.deepStrictEqual(await verifiedOf(good), [false]);
  } finally {
    delete process.env.VENUE_APPROVED_CLAIMS;
  }
  assert.strictEqual(await grantApprovedClaims(), 0);
});

test('a run asks for ten at most, the oldest first', async () => {
  await nobodyUnasked();
  const rooms = [];
  for (let i = 1; i <= 12; i += 1) rooms.push(await unasked(`Room ${i}`, { domain: 'gmail.com' }));
  assert.deepStrictEqual(await requestForgottenClaims(), { asked: 10, verified: 0 });
  assert.deepStrictEqual((await Promise.all(rooms.map((r) => state(r.id)))).map((s) => s.requested), rooms.map((_, i) => i < 10));
  assert.deepStrictEqual(await requestForgottenClaims(), { asked: 2, verified: 0 });
});

test('claims that never verify do not keep the sweep from a claim behind them', async () => {
  await noneWaiting();
  // Five claims whose listings name another website, then one whose listing names its own.
  const never = [];
  for (let i = 1; i <= 5; i += 1) {
    never.push(await waiting(`Never ${i}`, 9 - i, { site: 'https://www.dockstreetgrill.com/' }));
  }
  const behind = await waiting('Behind Them', 0);

  // Six claims that each cost a listing, at two listings a run: all are reached within three
  // runs (six over two), so the sixth is verified in the third.
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 2 }), { checked: 2, verified: 0 });
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 2 }), { checked: 2, verified: 0 });
  assert.deepStrictEqual(await verifiedOf(behind), [false]);
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 2 }), { checked: 2, verified: 1 });
  assert.deepStrictEqual(await verifiedOf(...never, behind), [false, false, false, false, false, true]);
  assert.deepStrictEqual(lookups, [...never.map((c) => c.place), behind.place], 'each listing was read once, in the order of the profiles');
  assert.deepStrictEqual(told(), noticesFor(behind));
});

test('a claim is reached when more claims wait ahead of it than one run reads', async () => {
  await noneWaiting();
  // Three claims that cost no lookup, then one that verifies, at two rows a run.
  const ahead = [];
  for (let i = 1; i <= 3; i += 1) ahead.push(await waiting(`Mailbox ${i}`, 9 - i, { domain: 'gmail.com' }));
  const fourth = await waiting('Fourth Row', 0);

  assert.deepStrictEqual(await sweepPendingClaims({ readRows: 2 }), { checked: 0, verified: 0 });
  assert.deepStrictEqual(await verifiedOf(fourth), [false]);
  assert.deepStrictEqual(await sweepPendingClaims({ readRows: 2 }), { checked: 1, verified: 1 });
  assert.deepStrictEqual(await verifiedOf(...ahead, fourth), [false, false, false, true]);
  assert.deepStrictEqual(lookups, [fourth.place]);
  assert.deepStrictEqual(told(), noticesFor(fourth));
});

test('after the last waiting claim the next run starts from the first again', async () => {
  await noneWaiting();
  const first = await waiting('First Room', 2, { site: 'https://www.dockstreetgrill.com/' });
  const last = await waiting('Last Room', 1);

  // One run reaches the end: the first listing names another website, and the last verifies.
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 2, verified: 1 });
  assert.deepStrictEqual(await verifiedOf(first, last), [false, true]);

  // The first listing names the venue's own website now.
  sites.set(first.place, 'https://www.heronbar.com/');
  placeDetailsCache.__test.reset();
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 1, verified: 1 });
  assert.deepStrictEqual(await verifiedOf(first, last), [true, true]);
  assert.deepStrictEqual(told(), noticesFor(first, last));
});

test('the sweep leaves alone a claim a person declined or un-verified', async () => {
  await noneWaiting();
  // Declined by hand while its listing had no website; the listing gains one and the owner asks again.
  const ava = await owner('heronbar.com');
  const heron = await claim(ava, undefined);
  assert.strictEqual((await request(ava)).body.verification_status, 'pending');
  const declined = await call('PUT', `/api/admin/venues/${heron.id}/verify`, { as: admin, body: { verified: false, reason: 'Not the owner.' } });
  assert.strictEqual(declined.status, 200, declined.text);
  sites.set(heron.place, 'https://www.heronbar.com/');
  assert.strictEqual((await request(ava)).body.verification_status, 'pending');

  // Verified by itself, un-verified by hand, asked for again.
  const sam = await owner('dockstreetgrill.com');
  const grill = await claim(sam, 'https://dockstreetgrill.com/', 'Dock Street Grill');
  assert.deepStrictEqual((await request(sam)).body, VERIFIED);
  const undone = await call('PUT', `/api/admin/venues/${grill.id}/verify`, { as: admin, body: { verified: false } });
  assert.strictEqual(undone.status, 200, undone.text);
  assert.strictEqual((await request(sam)).body.verification_status, 'pending');

  await mailed(7);
  sent = [];
  lookups = [];
  placeDetailsCache.__test.reset();
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 0, verified: 0 });
  assert.deepStrictEqual(lookups, [], 'a listing was read for a claim a person turned down');
  assert.deepStrictEqual(sent, []);
  assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });
  assert.deepStrictEqual(await state(grill.id), { verified: false, requested: true, google_place_id: grill.place });
  assert.deepStrictEqual((await audits(heron.id)).map((a) => [a.action, a.moderator_id]), [['venue_unverified', admin]]);
  assert.deepStrictEqual((await audits(grill.id)).map((a) => [a.action, a.moderator_id]), [
    ['venue_verified', null],
    ['venue_unverified', admin],
  ]);
});

test('with the switch off the sweep verifies nothing, and with it on again it does', async () => {
  await noneWaiting();
  const heron = await waiting('The Heron Bar', 1);
  for (const value of ['off', 'false', '0']) {
    process.env.VENUE_AUTO_VERIFY = value;
    assert.deepStrictEqual(await sweepPendingClaims(), { checked: 0, verified: 0 }, value);
  }
  assert.deepStrictEqual(lookups, []);
  assert.deepStrictEqual(sent, []);
  assert.deepStrictEqual(await state(heron.id), { verified: false, requested: true, google_place_id: heron.place });

  delete process.env.VENUE_AUTO_VERIFY;
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 1, verified: 1 });
  assert.deepStrictEqual(told(), noticesFor(heron));
});

test('a claim whose check fails does not stop the sweep, and the next run takes it up again', async () => {
  await noneWaiting();
  const early = await waiting('Fails Early', 3);
  const late = await waiting('Fails Late', 2);
  const fine = await waiting('Goes Through', 1);

  const redirected = appPool.query;
  const realError = console.error;
  const errors = [];
  // The read of who may verify fails for the first claim, and the decision for the second.
  appPool.query = (text, params) => {
    if (/^\s*SELECT 1\s+FROM venue_profiles p/.test(text) && params[0] === early.id) return Promise.reject(new Error('connection terminated'));
    if (/UPDATE venue_profiles SET verified/.test(text) && params[1] === late.id) return Promise.reject(new Error('deadlock detected'));
    return redirected(text, params);
  };
  console.error = (...args) => { errors.push(args.join(' ')); };
  try {
    assert.deepStrictEqual(await sweepPendingClaims(), { checked: 2, verified: 1 });
  } finally {
    appPool.query = redirected;
    console.error = realError;
  }
  assert.deepStrictEqual(await verifiedOf(early, late, fine), [false, false, true]);
  assert.deepStrictEqual(told(), noticesFor(fine));
  assert.deepStrictEqual(errors, [
    `[venue-verification] profile #${early.id}: the automatic check failed (connection terminated). The claim waits for a person.`,
    `[venue-verification] profile #${late.id}: the automatic check failed (deadlock detected). The claim waits for a person.`,
  ]);
  assert.deepStrictEqual(await audits(late.id), [], 'a decision that failed left a record');

  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 2, verified: 2 });
  assert.deepStrictEqual(await verifiedOf(early, late, fine), [true, true, true]);
  assert.deepStrictEqual(told(), noticesFor(early, late, fine));
});

// ── the operator script ─────────────────────────────────────────────────────

// Run as the program it is, on this suite's database and with nothing else in its environment.
function script(args, env = { DATABASE_URL: DB_URL }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args.map(String)], {
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('close', (code) => resolve({ code, out }));
  });
}

test('the operator script shows the claim, refuses what was not checked, and verifies only on --confirm', async () => {
  const sam = await owner('dockstreetgrill.com');
  const grill = await claim(sam, undefined, 'Dock Street Grill');
  assert.strictEqual((await request(sam)).body.verification_status, 'pending');
  const checked = [grill.id, '--place', grill.place, '--domain', 'dockstreetgrill.com'];

  const usage = await script([grill.id, '--place', grill.place]);
  assert.strictEqual(usage.code, 2, usage.out);
  assert.match(usage.out, /^usage: node scripts\/ops\/verifyVenueClaim\.js <profile id> --place/);

  const dry = await script(checked);
  assert.strictEqual(dry.code, 0, dry.out);
  const shown = JSON.parse(/^claim (.*)$/m.exec(dry.out)[1]);
  assert.deepStrictEqual({ ...shown, requested: typeof shown.requested }, {
    id: grill.id,
    venue: 'Dock Street Grill',
    location: '12 Dock St',
    place: grill.place,
    verified: false,
    requested: 'string',
    ownerDomain: 'dockstreetgrill.com',
    emailConfirmed: true,
    banned: false,
  });
  assert.ok(!dry.out.includes(sam.email) && !dry.out.includes(sam.email.split('@')[0]), 'the owner is shown as a domain only');
  assert.match(dry.out, /^dry run: would verify\. Add --confirm\.$/m);
  assert.deepStrictEqual(await state(grill.id), { verified: false, requested: true, google_place_id: grill.place });
  assert.deepStrictEqual(await audits(grill.id), []);

  const otherPlace = await script([grill.id, '--place', 'ChIJsomewhereElse000001', '--domain', 'dockstreetgrill.com', '--confirm']);
  assert.strictEqual(otherPlace.code, 1, otherPlace.out);
  assert.match(otherPlace.out, /^refused: place differs from the one checked$/m);
  const otherDomain = await script([grill.id, '--place', grill.place, '--domain', 'heronbar.com', '--confirm']);
  assert.strictEqual(otherDomain.code, 1, otherDomain.out);
  assert.match(otherDomain.out, /^refused: owner address is not on the checked domain$/m);
  const missing = await script([999999, '--place', grill.place, '--domain', 'dockstreetgrill.com', '--confirm']);
  assert.strictEqual(missing.code, 1, missing.out);
  assert.match(missing.out, /^no such profile$/m);
  assert.deepStrictEqual(await state(grill.id), { verified: false, requested: true, google_place_id: grill.place });
  assert.deepStrictEqual(await audits(grill.id), []);

  // The public address is the one used when both are set.
  const done = await script([...checked, '--confirm'], {
    DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:1/nowhere',
    DATABASE_PUBLIC_URL: DB_URL,
  });
  assert.strictEqual(done.code, 0, done.out);
  const result = JSON.parse(/^result (.*)$/m.exec(done.out)[1]);
  assert.deepStrictEqual(result, {
    id: grill.id, name: 'Dock Street Grill', verified: true, place_changed: false, place_taken: false, conflict: null,
  });
  const reason = "Operator script. The owner's confirmed address is on the venue's own domain (dockstreetgrill.com).";
  const audit = JSON.parse(/^audit (.*)$/m.exec(done.out)[1]);
  assert.deepStrictEqual(
    { action: audit.action, moderator_id: audit.moderator_id, content_id: audit.content_id, reason: audit.reason },
    { action: 'venue_verified', moderator_id: null, content_id: grill.id, reason }
  );
  assert.match(done.out, /^now \{"verified":true,"verification_requested_at":null\}$/m);
  assert.ok(!done.out.includes(sam.email), 'the owner is shown as a domain only');
  assert.deepStrictEqual(await state(grill.id), { verified: true, requested: false, google_place_id: grill.place });
  assert.deepStrictEqual(await audits(grill.id), [{
    moderator_id: null, target_user_id: sam.id, action: 'venue_verified', content_type: 'venue_profile', content_id: grill.id, reason,
  }]);

  const twice = await script([...checked, '--confirm']);
  assert.strictEqual(twice.code, 1, twice.out);
  assert.match(twice.out, /^refused: already verified; no verification request$/m);
  assert.strictEqual((await audits(grill.id)).length, 1);
});

test('the operator script refuses an owner who is unconfirmed or banned, and a claim nobody asked about', async () => {
  const pat = await owner('harborroom.com', { confirmed: false, proved: null, link: null, banned: true });
  const room = await claim(pat, undefined, 'Harbor Room');
  const out = await script([room.id, '--place', room.place, '--domain', 'harborroom.com', '--confirm']);
  assert.strictEqual(out.code, 1, out.out);
  assert.match(out.out, /^refused: no verification request; owner email not confirmed; owner banned$/m);
  assert.deepStrictEqual(await state(room.id), { verified: false, requested: false, google_place_id: room.place });
  assert.deepStrictEqual(await audits(room.id), []);
});
