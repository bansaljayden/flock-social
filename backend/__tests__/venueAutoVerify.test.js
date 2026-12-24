// Run: node --test (from backend/)
// A requested claim verifies itself when the owner's confirmed address is on the listing's own
// website, and waits for a person in every other case. The sweep looks again at the ones waiting.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'venue-auto-verify-test-secret';
process.env.GOOGLE_PLACES_API_KEY = 'test-places-key';
delete process.env.VENUE_AUTO_VERIFY;
delete process.env.VENUE_BILLING_ENABLED;
delete process.env.MODERATION_ALERT_EMAIL;

const pool = require('../config/database');

let handlers = [];
let log = [];

function dispatch(sql, params) {
  log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
  for (const [re, fn] of handlers) {
    if (re.test(sql)) {
      let out;
      try { out = fn(params || [], String(sql)); } catch (err) { return Promise.reject(err); }
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${String(sql).slice(0, 140)}`));
}

pool.query = (sql, params) => dispatch(sql, params);

const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', role: 'venue_owner' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

const emailService = require('../services/emailService');
const realSendEmail = emailService.sendEmail;
const placeDetailsCache = require('../services/placeDetailsCache');
const placesBudget = require('../utils/placesBudget');
const publicMailboxDomains = require('../utils/publicMailboxDomains');

const PLACE = 'ChIJexample1234567890abc';

// What Google answers for the listing, set per test. Nothing else leaves this machine.
let places;
let placesCalls = 0;
const realFetch = global.fetch;
global.fetch = (url) => {
  if (!String(url).startsWith('https://places.googleapis.com/v1/places/')) {
    return Promise.reject(new Error(`unexpected outbound request: ${String(url).slice(0, 80)}`));
  }
  placesCalls += 1;
  return places(String(url));
};
const listing = (fields) => () => Promise.resolve({ status: 200, json: async () => ({ id: PLACE, ...fields }) });

const venueProfileRouter = require('../routes/venueProfile');
const adminRouter = require('../routes/admin');
const venueClaimDecision = require('../services/venueClaimDecision');
const {
  ownDomainMatch, autoVerifyClaim, sweepPendingClaims, CLAIM_SWEEP_INTERVAL_MS, CLAIM_SWEEP_KICKOFF_MS,
} = venueClaimDecision;

const app = express();
app.use(express.json());
app.use('/api/venue-profile', venueProfileRouter);
app.use('/api/admin', adminRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));
test.after(() => new Promise((resolve) => {
  global.fetch = realFetch;
  emailService.sendEmail = realSendEmail;
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

let sent = [];

// A listing whose website is the owner's own domain, nothing cached, nothing spent, nothing sent,
// and the sweep at its first claim.
function fresh() {
  handlers = [];
  log = [];
  sent = [];
  placesCalls = 0;
  places = listing({ websiteUri: 'https://www.blueheron.com/' });
  CURRENT_USER = { id: 1, name: 'Ava', role: 'venue_owner' };
  delete process.env.VENUE_AUTO_VERIFY;
  placeDetailsCache.__test.reset();
  placesBudget.__resetPlacesBudget();
  venueClaimDecision.__test.reset();
  emailService.sendEmail = async (payload) => { sent.push(payload); return { sent: true, id: 'stubbed' }; };
}
test.beforeEach(fresh);

async function call(method, path2, body) {
  const res = await realFetch(base + path2, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, body: json, text };
}

const ran = (re) => log.filter((q) => re.test(q.sql));
const turn = () => new Promise((resolve) => setImmediate(resolve));

// The mail goes out after the answer, so a test waits for the count it expects and then
// gives a stray extra one the chance to show.
async function mailed(count) {
  const deadline = Date.now() + 2000;
  while (sent.length < count && Date.now() < deadline) await turn();
  for (let i = 0; i < 5; i += 1) await turn();
  return sent;
}

const PROFILE_SELECT = /SELECT p\.id, p\.google_place_id, p\.verified, p\.verification_requested_at/;
const REQUEST_UPDATE = /UPDATE venue_profiles\s+SET verification_requested_at = NOW\(\)/;
const REQUEST_REREAD = /SELECT verified, verification_requested_at FROM venue_profiles WHERE user_id = \$1/;
const NO_RIVAL = [/SELECT 1 FROM venue_profiles WHERE google_place_id/, () => ({ rows: [] })];
const MAY_VERIFY = /SELECT 1\s+FROM venue_profiles p\s+JOIN users u ON u\.id = p\.user_id\s+WHERE p\.id = \$1/;
const MAY = { rows: [{ '?column?': 1 }] };
const DECISION = /UPDATE venue_profiles SET verified/;

const STAMP = '2026-08-21T18:00:00.000Z';
const REASON = "Automatic: the owner's confirmed address is on the listing's own website (blueheron.com).";
const BOARD = `${emailService.baseWebUrl()}/admin/moderation`;

const claimRow = (over = {}) => ({
  id: 7,
  google_place_id: PLACE,
  verified: false,
  verification_requested_at: null,
  business_name: 'The Blue Heron',
  location: '12 Dock St',
  owner_email: 'ava@blueheron.com',
  owner_email_verified: true,
  owner_banned: false,
  ...over,
});

// What the decision statement returns for a claim it verified.
const DECIDED = {
  id: 7,
  business_name: 'The Blue Heron',
  verified: true,
  google_place_id: PLACE,
  owner_email: 'ava@blueheron.com',
  owner_name: 'Ava',
  owner_user_id: 1,
  conflict_user_id: null,
  place_changed: false,
  place_taken: false,
  roost_customers: [],
};
const REFUSED = { ...DECIDED, id: null, business_name: null, verified: null };

function firstRequest({ claim = claimRow(), may = MAY, decision = () => ({ rows: [DECIDED] }) } = {}) {
  return [
    [DECISION, decision],
    [PROFILE_SELECT, () => ({ rows: [claim] })],
    NO_RIVAL,
    [REQUEST_UPDATE, () => ({ rows: [{ verification_requested_at: STAMP }] })],
    [MAY_VERIFY, () => may],
  ];
}

function repeatRequest({ claim = claimRow({ verification_requested_at: STAMP }), stillRequested = STAMP } = {}) {
  return [
    [DECISION, () => ({ rows: [DECIDED] })],
    [PROFILE_SELECT, () => ({ rows: [claim] })],
    NO_RIVAL,
    [REQUEST_UPDATE, () => ({ rows: [], rowCount: 0 })],
    [REQUEST_REREAD, () => ({ rows: [{ verification_requested_at: stillRequested }] })],
    [MAY_VERIFY, () => MAY],
  ];
}

const PENDING_FIRST = {
  verification_status: 'pending',
  verification_requested_at: STAMP,
  message: 'Request received. We confirm ownership by hand, and verified features turn on once that clears.',
};
const PENDING_REPEAT = {
  verification_status: 'pending',
  verification_requested_at: STAMP,
  message: 'Your request is already in. We confirm ownership by hand, and verified features turn on once that clears.',
};
const VERIFIED = {
  verification_status: 'verified',
  verification_requested_at: null,
  message: 'Your venue is verified.',
};
const ALREADY_VERIFIED = { ...VERIFIED, message: 'This venue is already verified.' };

// A first request that stayed pending: today's answer, today's one email, and no decision.
async function assertStayedPending(res) {
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, PENDING_FIRST);
  assert.strictEqual(ran(DECISION).length, 0, 'a decision was written for a claim that should wait');
  const mail = await mailed(1);
  assert.deepStrictEqual(mail.map((m) => m.subject), ['Venue verification requested: The Blue Heron']);
}

// ── the rule ────────────────────────────────────────────────────────────────

test('an address on the listing\'s own website matches, and the match is the domain', () => {
  const same = [
    ['ava@blueheron.com', 'https://blueheron.com/'],
    ['ava@blueheron.com', 'http://blueheron.com'],
    ['ava@blueheron.com', 'https://www.blueheron.com/'],
    ['Ava@BlueHeron.COM', 'HTTPS://WWW.BlueHeron.Com/'],
    ['ava@blueheron.com', 'https://www.blueheron.com/?utm_source=gmb&utm_medium=listing'],
    ['ava@blueheron.com', 'https://blueheron.com/#menu'],
    ['ava@blueheron.com', 'https://blueheron.com:8443/'],
    [' ava@blueheron.com ', 'https://blueheron.com/'],
    ['"front@desk"@blueheron.com', 'https://blueheron.com/'],
  ];
  for (const [email, site] of same) {
    assert.strictEqual(ownDomainMatch(email, site), 'blueheron.com', `${email} on ${site}`);
  }
  assert.strictEqual(ownDomainMatch('ava@shop.blueheron.co.uk', 'https://shop.blueheron.co.uk/'), 'shop.blueheron.co.uk');
});

test('a listing that links one page of a site never matches', () => {
  for (const site of [
    'https://blueheron.com/locations/bethlehem',
    'https://www.blueheron.com/index.html',
    'https://blueheron.com/menu?utm_source=gmb',
    'https://blueheron.com//',
  ]) {
    assert.strictEqual(ownDomainMatch('ava@blueheron.com', site), null, site);
  }
});

test('the domain and the host must be equal, never merely related', () => {
  const related = [
    ['ava@blueheron.com', 'https://bethlehem.blueheron.com/'],
    ['ava@mail.blueheron.com', 'https://blueheron.com/'],
    ['ava@blueheron.com', 'https://notblueheron.com/'],
    ['ava@blueheron.com', 'https://blueheron.com.example.net/'],
    ['ava@blueheron.com', 'https://blueheron.com@example.net/'],
    ['ava@blueheron.com', 'https://www.www.blueheron.com/'],
    ['ava@www.blueheron.com', 'https://www.blueheron.com/'],
    ['ava@blueheron.com', 'https://blueheron.co/'],
  ];
  for (const [email, site] of related) assert.strictEqual(ownDomainMatch(email, site), null, `${email} on ${site}`);
});

test('only a web address counts as a website', () => {
  for (const site of ['ftp://blueheron.com/', 'mailto:ava@blueheron.com', 'javascript:alert(1)', 'file:///blueheron.com/', 'tel:+16105550100']) {
    assert.strictEqual(ownDomainMatch('ava@blueheron.com', site), null, site);
  }
});

// The list as the rule was specified, kept here so a dropped entry fails.
const SHARED_SITE_HOSTS = [
  'facebook.com', 'fb.com', 'instagram.com', 'x.com', 'twitter.com', 'tiktok.com', 'yelp.com',
  'tripadvisor.com', 'google.com', 'business.site', 'linktr.ee', 'wix.com', 'wixsite.com',
  'squarespace.com', 'square.site', 'squareup.com', 'weebly.com', 'godaddysites.com', 'wordpress.com',
  'blogspot.com', 'toasttab.com', 'clover.com', 'doordash.com', 'ubereats.com', 'grubhub.com',
  'opentable.com', 'resy.com', 'untappd.com', 'eventbrite.com', 'shopify.com', 'myshopify.com',
  'carrd.co', 'github.io', 'netlify.app', 'vercel.app', 'webflow.io',
];

test('a public mailbox never matches, even when the listing links that very domain', () => {
  // Webmail, national providers, cable companies, and an address on a subdomain of one.
  const mailboxes = [
    'gmail.com', 'fastmail.com', 'yahoo.co.uk', 'btinternet.com', 'web.de', 'hey.com',
    'optonline.net', 'qq.com', 'nyc.rr.com', 'ptd.net', 'rcn.com',
  ];
  for (const domain of mailboxes) {
    assert.strictEqual(ownDomainMatch(`ava@${domain}`, `https://${domain}/`), null, domain);
    assert.strictEqual(ownDomainMatch(`ava@${domain}`, `https://www.${domain}/`), null, domain);
  }
});

test('the public mailbox list holds well-formed lowercase domains, each of them once', () => {
  for (const domain of publicMailboxDomains) {
    assert.strictEqual(domain, String(domain).toLowerCase(), `${domain} is not lowercase`);
    assert.match(domain, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  }
  const twice = publicMailboxDomains.filter((domain, i) => publicMailboxDomains.indexOf(domain) !== i);
  assert.deepStrictEqual(twice, [], 'listed more than once');
});

test('a shared site or listing host never matches, and neither does a page under one', () => {
  assert.strictEqual(SHARED_SITE_HOSTS.length, 36);
  for (const host of SHARED_SITE_HOSTS) {
    assert.strictEqual(ownDomainMatch(`ava@${host}`, `https://www.${host}/`), null, host);
    assert.strictEqual(ownDomainMatch(`ava@blueheron.${host}`, `https://blueheron.${host}/`), null, `blueheron.${host}`);
  }
});

test('a school, government or military domain never matches', () => {
  const institutions = [
    ['ava@lehigh.edu', 'https://www.lehigh.edu/'],
    ['ava@cs.lehigh.edu', 'https://cs.lehigh.edu/'],
    ['ava@bethlehem-pa.gov', 'https://www.bethlehem-pa.gov/'],
    ['ava@army.mil', 'https://www.army.mil/'],
  ];
  for (const [email, site] of institutions) assert.strictEqual(ownDomainMatch(email, site), null, email);
  // The ending, not the letters: a business may have them in its name.
  assert.strictEqual(ownDomainMatch('ava@edugov.com', 'https://edugov.com/'), 'edugov.com');
});

test('malformed input is no match and never throws', () => {
  const malformed = [
    ['', 'https://blueheron.com/'],
    ['ava', 'https://blueheron.com/'],
    ['@blueheron.com', 'https://blueheron.com/'],
    ['ava@', 'https://blueheron.com/'],
    ['ava@blueheron', 'https://blueheron/'],
    ['ava@blueheron.com.', 'https://blueheron.com./'],
    ['ava@blue heron.com', 'https://blueheron.com/'],
    ['ava@.com', 'https://.com/'],
    ['ava@blueheron.com', ''],
    ['ava@blueheron.com', 'blueheron.com'],
    ['ava@blueheron.com', 'www.blueheron.com'],
    ['ava@blueheron.com', 'not a url'],
    ['ava@blueheron.com', 'https://'],
    ['ava@blueheron.com', null],
    ['ava@blueheron.com', undefined],
    ['ava@blueheron.com', { href: 'https://blueheron.com/' }],
    [null, 'https://blueheron.com/'],
    [undefined, undefined],
    [42, 42],
    [{}, []],
    [['ava@blueheron.com'], 'https://blueheron.com/'],
  ];
  for (const [email, site] of malformed) {
    let out;
    assert.doesNotThrow(() => { out = ownDomainMatch(email, site); });
    assert.strictEqual(out, null, `${JSON.stringify(email)} on ${JSON.stringify(site)}`);
  }
});

// ── the request route ───────────────────────────────────────────────────────

test('a first request from the listing\'s own domain is verified at once, with no moderator on the audit row', async () => {
  handlers = firstRequest();
  const res = await call('POST', '/api/venue-profile/request-verification');
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, VERIFIED);

  const decisions = ran(DECISION);
  assert.strictEqual(decisions.length, 1, 'one decision statement');
  assert.deepStrictEqual(decisions[0].params, [true, 7, null, REASON, PLACE, 'ava@blueheron.com'],
    'verified, this profile, no moderator, the reason, the place whose website was read, and the address it matched');
  assert.match(decisions[0].sql, /INSERT INTO moderation_actions \(moderator_id, target_user_id, action, content_type, content_id, reason\) SELECT \$3, t\.user_id, CASE WHEN \$1::boolean THEN 'venue_verified' ELSE 'venue_unverified' END, 'venue_profile', t\.id, \$4 FROM upd/,
    'the audit row is written by the same statement, from the null moderator and the reason');
  assert.match(decisions[0].sql, /google_place_id IS NOT DISTINCT FROM \$5::varchar/, 'bound to the place that was checked');
  assert.strictEqual(placesCalls, 1, 'the listing was read once');
  assert.ok(log.findIndex((q) => REQUEST_UPDATE.test(q.sql)) < log.findIndex((q) => DECISION.test(q.sql)),
    'the request is recorded before it is decided');
});

test('the owner gets the email the moderation console sends, and the operator is told it was automatic', async () => {
  handlers = firstRequest();
  const res = await call('POST', '/api/venue-profile/request-verification');
  assert.deepStrictEqual(res.body, VERIFIED);
  const mail = await mailed(2);
  assert.strictEqual(mail.length, 2, `expected the owner's email and the operator's, got ${mail.map((m) => m.subject).join(' | ')}`);
  const toOwner = mail.find((m) => m.to === 'ava@blueheron.com');
  const toOperator = mail.find((m) => m.to !== 'ava@blueheron.com');

  assert.strictEqual(toOperator.to, 'social@flockcorp.com');
  assert.strictEqual(toOperator.subject, 'Venue verified automatically: The Blue Heron');
  for (const body of [toOperator.text, toOperator.html]) {
    assert.match(body, /was verified automatically on Flock, because the owner(&#39;|')s confirmed address is on the listing(&#39;|')s own website \(blueheron\.com\)\./);
    assert.ok(body.includes(PLACE), 'the place id');
    assert.ok(body.includes('ava@blueheron.com'), 'the owner account');
    assert.ok(body.includes('12 Dock St'), 'the address on file');
    assert.ok(body.includes(BOARD), 'the moderation board');
  }
  assert.ok(toOperator.text.includes('Profile id: 7'));
  assert.ok(toOperator.text.includes('PUT /api/admin/venues/7/verify with the body {"verified": false}'),
    'the request that undoes it');
  assert.ok(toOperator.html.includes(`<a href="${BOARD}">`), 'the board is a link');
  assert.ok(!/[—–!]/.test(toOperator.subject + toOperator.text), 'no dash or exclamation mark in the copy');

  // The same decision through the console, for the same row.
  sent = [];
  CURRENT_USER = { id: 99, name: 'Root', role: 'admin' };
  handlers = [[DECISION, () => ({ rows: [DECIDED] })]];
  const byHand = await call('PUT', '/api/admin/venues/7/verify', { verified: true, googlePlaceId: PLACE });
  assert.strictEqual(byHand.status, 200, byHand.text);
  const [fromConsole] = await mailed(1);
  assert.deepStrictEqual(toOwner, fromConsole, 'the owner is told in the same words either way');
  assert.strictEqual(toOwner.subject, 'The Blue Heron is verified on Flock');
});

test('the automatic grant holds, in its own statement, what the check read before the listing was looked up', async () => {
  handlers = firstRequest();
  assert.deepStrictEqual((await call('POST', '/api/venue-profile/request-verification')).body, VERIFIED);
  await mailed(2);
  const [asked] = ran(MAY_VERIFY);
  const [byItself] = ran(DECISION);

  // A person's decision runs the statement as it was: five values, and no address to hold.
  CURRENT_USER = { id: 99, name: 'Root', role: 'admin' };
  handlers = [[DECISION, ([verified]) => ({ rows: [{ ...DECIDED, verified, owner_user_id: null }] })]];
  assert.strictEqual((await call('PUT', '/api/admin/venues/7/verify', { verified: true, googlePlaceId: PLACE })).status, 200);
  assert.strictEqual((await call('PUT', '/api/admin/venues/7/verify', { verified: false, reason: 'Not the owner.' })).status, 200);
  await mailed(4);
  const byHand = ran(DECISION).slice(1);
  assert.deepStrictEqual(byHand.map((q) => q.params), [
    [true, 7, 99, null, PLACE],
    [false, 7, 99, 'Not the owner.', null],
  ]);
  assert.strictEqual(byHand[0].sql, byHand[1].sql);
  assert.ok(!byHand[0].sql.includes('$6'), 'a person\'s decision is held to an address');

  // The automatic grant is that statement with conditions added to the row it writes.
  const RETURNING = ' RETURNING id, business_name, verified';
  const [head, tail] = byHand[0].sql.split(RETURNING);
  assert.ok(byItself.sql.startsWith(head) && byItself.sql.endsWith(RETURNING + tail), 'the two statements differ outside the write');
  const added = byItself.sql.slice(head.length, byItself.sql.length - (RETURNING + tail).length);
  const [, ownerProved, noPersonsNo] = /AND p\.verification_requested_at IS NOT NULL AND (.+) AND ('venue_unverified' IS DISTINCT FROM .+)$/.exec(asked.sql);
  assert.strictEqual(added,
    ' AND verified = false AND verification_requested_at IS NOT NULL'
    + ` AND EXISTS (SELECT 1 FROM users u WHERE u.id = venue_profiles.user_id AND lower(btrim(u.email)) = lower(btrim($6::text)) AND ${ownerProved})`
    + ` AND ${noPersonsNo.replace('ma.content_id = p.id', 'ma.content_id = venue_profiles.id')}`,
    'still waiting, the same owner conditions at the address the listing matched, and no person\'s no');
});

test('a lookup that fails, or a listing that does not match, leaves the claim pending exactly as before', async (t) => {
  const outcomes = {
    'the request to Google fails': () => Promise.reject(new Error('socket hang up')),
    'Google answers with an error': () => Promise.resolve({ status: 500, json: async () => ({ error: { status: 'INTERNAL', message: 'backend error' } }) }),
    'Google no longer has the place': () => Promise.resolve({ status: 404, json: async () => ({ error: { status: 'NOT_FOUND', message: 'Place not found' } }) }),
    'the answer is not a place': () => Promise.resolve({ status: 200, json: async () => ({}) }),
    'the listing has no website': listing({}),
    'the listing links another domain': listing({ websiteUri: 'https://www.dockstreetgrill.com/' }),
    'the listing links one page of the domain': listing({ websiteUri: 'https://www.blueheron.com/bethlehem' }),
    'the listing links a shared host': listing({ websiteUri: 'https://www.facebook.com/blueheron' }),
  };
  for (const [name, answer] of Object.entries(outcomes)) {
    await t.test(name, async () => {
      fresh();
      places = answer;
      handlers = firstRequest();
      const res = await call('POST', '/api/venue-profile/request-verification');
      await assertStayedPending(res);
      assert.strictEqual(placesCalls, 1, 'the listing was asked about');
    });
  }
});

test('with the switch off nothing is looked up and every request waits for a person', async (t) => {
  for (const value of ['off', 'false', '0', 'OFF', ' False ']) {
    await t.test(`VENUE_AUTO_VERIFY=${JSON.stringify(value)}`, async () => {
      fresh();
      process.env.VENUE_AUTO_VERIFY = value;
      handlers = firstRequest();
      const res = await call('POST', '/api/venue-profile/request-verification');
      await assertStayedPending(res);
      assert.strictEqual(placesCalls, 0, 'Google was asked with the switch off');
      assert.strictEqual(ran(MAY_VERIFY).length, 0);
    });
  }
  for (const value of ['on', 'true', '1', '']) {
    await t.test(`VENUE_AUTO_VERIFY=${JSON.stringify(value)} leaves it on`, async () => {
      fresh();
      process.env.VENUE_AUTO_VERIFY = value;
      handlers = firstRequest();
      const res = await call('POST', '/api/venue-profile/request-verification');
      assert.deepStrictEqual(res.body, VERIFIED);
      await mailed(2);
    });
  }
});

test('a place taken or changed while the check ran stays pending, and nobody is told it was verified', async (t) => {
  const refusals = {
    'another account holds the place': () => ({ rows: [{ ...REFUSED, place_taken: true, conflict_user_id: 5 }] }),
    'the claim moved to another listing': () => ({ rows: [{ ...REFUSED, google_place_id: 'ChIJanotherPlace0000000001', place_changed: true }] }),
    'the row moved while the statement waited': () => ({ rows: [REFUSED] }),
    'the profile is gone': () => ({ rows: [] }),
    'the unique index refuses a rival verified at the same moment': () => { throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }); },
    'the database fails': () => { throw new Error('connection terminated'); },
  };
  for (const [name, decision] of Object.entries(refusals)) {
    await t.test(name, async () => {
      fresh();
      handlers = firstRequest({ decision });
      const res = await call('POST', '/api/venue-profile/request-verification');
      assert.strictEqual(res.status, 200, res.text);
      assert.deepStrictEqual(res.body, PENDING_FIRST);
      assert.strictEqual(ran(DECISION).length, 1, 'the statement was tried, and it refused');
      const mail = await mailed(1);
      assert.deepStrictEqual(mail.map((m) => m.subject), ['Venue verification requested: The Blue Heron']);
    });
  }
});

test('a repeat request on a claim still pending tries again', async () => {
  handlers = repeatRequest();
  const res = await call('POST', '/api/venue-profile/request-verification');
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, VERIFIED);
  assert.deepStrictEqual(ran(DECISION)[0].params, [true, 7, null, REASON, PLACE, 'ava@blueheron.com']);
  const mail = await mailed(2);
  assert.deepStrictEqual(mail.map((m) => m.subject).sort(),
    ['The Blue Heron is verified on Flock', 'Venue verified automatically: The Blue Heron']);
});

test('a repeat request that still does not match is answered as before, and mails nobody', async () => {
  places = listing({ websiteUri: 'https://www.dockstreetgrill.com/' });
  handlers = repeatRequest();
  const res = await call('POST', '/api/venue-profile/request-verification');
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, PENDING_REPEAT);
  assert.strictEqual(placesCalls, 1, 'the listing was read again');
  assert.strictEqual(ran(DECISION).length, 0);
  assert.deepStrictEqual(await mailed(0), []);
});

test('a repeat request whose claim was decided in the meantime is left alone', async () => {
  handlers = repeatRequest({ stillRequested: null });
  const res = await call('POST', '/api/venue-profile/request-verification');
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body, { ...PENDING_REPEAT, verification_requested_at: null });
  assert.strictEqual(placesCalls, 0);
  assert.strictEqual(ran(DECISION).length, 0);
  assert.deepStrictEqual(await mailed(0), []);
});

test('a press that finds the venue verified since it was first read says so, and writes, checks and mails nothing', async (t) => {
  const firstRead = {
    'the request was pending': claimRow({ verification_requested_at: STAMP }),
    'nothing was requested yet': claimRow(),
  };
  for (const [name, claim] of Object.entries(firstRead)) {
    await t.test(name, async () => {
      fresh();
      handlers = [
        [DECISION, () => ({ rows: [DECIDED] })],
        [PROFILE_SELECT, () => ({ rows: [claim] })],
        NO_RIVAL,
        // Verified in between: the write finds no unverified row, and the read after it says why.
        [REQUEST_UPDATE, () => ({ rows: [], rowCount: 0 })],
        [REQUEST_REREAD, () => ({ rows: [{ verified: true, verification_requested_at: null }] })],
        [MAY_VERIFY, () => MAY],
      ];
      const res = await call('POST', '/api/venue-profile/request-verification');
      assert.strictEqual(res.status, 200, res.text);
      assert.deepStrictEqual(res.body, ALREADY_VERIFIED);

      const writes = log.filter((q) => /^(UPDATE|INSERT|DELETE|WITH)\b/.test(q.sql));
      assert.strictEqual(writes.length, 1, 'the request is the one write that was tried');
      assert.match(writes[0].sql, /^UPDATE venue_profiles SET verification_requested_at = NOW\(\), updated_at = NOW\(\) WHERE user_id = \$1 AND verification_requested_at IS NULL AND verified = false RETURNING verification_requested_at$/,
        'and it puts a request time on an unverified claim only');
      assert.strictEqual(ran(MAY_VERIFY).length, 0, 'the automatic check ran on a verified venue');
      assert.strictEqual(ran(DECISION).length, 0);
      assert.strictEqual(placesCalls, 0, 'the listing of a verified venue was looked up');
      assert.deepStrictEqual(await mailed(0), [], 'somebody was mailed about a request that was not made');
    });
  }
});

test('an owner whose address is unconfirmed, or who is banned, never takes the automatic path', async (t) => {
  const owners = {
    'the address is not confirmed': { owner_email_verified: false },
    'the confirmed flag is missing': { owner_email_verified: undefined },
    'the owner is banned': { owner_banned: true },
  };
  for (const [name, over] of Object.entries(owners)) {
    await t.test(name, async () => {
      fresh();
      handlers = firstRequest({ claim: claimRow(over) });
      const res = await call('POST', '/api/venue-profile/request-verification');
      await assertStayedPending(res);
      assert.strictEqual(placesCalls, 0);
      assert.strictEqual(ran(MAY_VERIFY).length, 0);
    });
  }
});

test('an address that could never be a venue\'s own costs no lookup', async (t) => {
  for (const email of ['ava@gmail.com', 'ava@lehigh.edu', 'ava@blueheron.wixsite.com', 'not an address', null]) {
    await t.test(String(email), async () => {
      fresh();
      handlers = firstRequest({ claim: claimRow({ owner_email: email }) });
      const res = await call('POST', '/api/venue-profile/request-verification');
      assert.strictEqual(res.status, 200, res.text);
      assert.deepStrictEqual(res.body, PENDING_FIRST);
      assert.strictEqual(placesCalls, 0, 'Google was asked about a claim that could not match');
      assert.strictEqual(ran(MAY_VERIFY).length, 0);
      assert.strictEqual(ran(DECISION).length, 0);
      await mailed(1);
    });
  }
});

// Which claims those are is decided in SQL, so venueAutoVerifyRealDb.test.js holds the rule.
test('a claim that may not verify itself waits for a person, and nothing is looked up', async () => {
  handlers = firstRequest({ may: { rows: [] } });
  const res = await call('POST', '/api/venue-profile/request-verification');
  await assertStayedPending(res);
  assert.strictEqual(placesCalls, 0);
  const asked = ran(MAY_VERIFY);
  assert.strictEqual(asked.length, 1);
  assert.deepStrictEqual(asked[0].params, [7], 'asked about this claim');
});

test('an owner out of Places lookups stays pending without a call to Google', async () => {
  while (placesBudget.allowPlacesSearch(1)) { /* spend the hour */ }
  handlers = firstRequest();
  const res = await call('POST', '/api/venue-profile/request-verification');
  await assertStayedPending(res);
  assert.strictEqual(placesCalls, 0);
});

test('a listing read a moment ago is not paid for again', async () => {
  places = listing({ websiteUri: 'https://www.dockstreetgrill.com/' });
  handlers = firstRequest();
  await assertStayedPending(await call('POST', '/api/venue-profile/request-verification'));
  log = [];
  sent = [];
  handlers = repeatRequest();
  const again = await call('POST', '/api/venue-profile/request-verification');
  assert.deepStrictEqual(again.body, PENDING_REPEAT);
  assert.strictEqual(placesCalls, 1, 'the second press read the cached listing');
  assert.strictEqual(placesBudget.placesBudgetStatus(1).userRemaining, placesBudget.PER_USER_HOURLY - 1);
});

test('a listing lookup that hangs is given up on after about four seconds', async (t) => {
  places = () => new Promise(() => {});
  handlers = [[MAY_VERIFY, () => MAY]];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let settled = false;
  const outcome = autoVerifyClaim(claimRow(), 1).then((value) => { settled = true; return value; });
  for (let i = 0; i < 5; i += 1) await turn();
  assert.strictEqual(placesCalls, 1, 'the lookup started');
  t.mock.timers.tick(3900);
  for (let i = 0; i < 5; i += 1) await turn();
  assert.strictEqual(settled, false, 'it is still waiting just short of four seconds');
  t.mock.timers.tick(200);
  for (let i = 0; i < 5; i += 1) await turn();
  assert.strictEqual(settled, true, 'it is still waiting past four seconds');
  assert.strictEqual(await outcome, null, 'the claim stays for a person');
  assert.strictEqual(ran(DECISION).length, 0);
});

test('the automatic path never rejects, whatever it is handed', async () => {
  // Nothing is scripted, so the read of the last decision fails for a claim that gets that far.
  for (const claim of [claimRow(), claimRow({ google_place_id: null }), claimRow({ id: undefined }), {}, null, undefined]) {
    assert.strictEqual(await autoVerifyClaim(claim, 1), null);
  }
  assert.strictEqual(ran(MAY_VERIFY).length, 2, 'two of those got as far as the database');

  // The read throwing something that is no error is a wait for a person too.
  handlers = [[MAY_VERIFY, () => { throw null; }]];
  assert.strictEqual(await autoVerifyClaim(claimRow(), 1), null);

  // Nobody to charge the lookup to, or no listing to look up, so there is no lookup.
  handlers = [[MAY_VERIFY, () => MAY]];
  assert.strictEqual(await autoVerifyClaim(claimRow(), undefined), null);
  assert.strictEqual(await autoVerifyClaim(claimRow({ google_place_id: null }), 1), null);
  assert.strictEqual(await autoVerifyClaim(claimRow({ google_place_id: '' }), 1), null);
  assert.strictEqual(placesCalls, 0);
  assert.strictEqual(ran(DECISION).length, 0);
});

// ── the sweep ───────────────────────────────────────────────────────────────

const WAITING = /^SELECT p\.id, p\.user_id, p\.google_place_id, p\.business_name, p\.location, u\.email AS owner_email, u\.email_verified AS owner_email_verified, u\.is_banned AS owner_banned FROM venue_profiles p JOIN users u ON u\.id = p\.user_id WHERE p\.verified = false AND p\.verification_requested_at IS NOT NULL AND p\.id > \$2 ORDER BY p\.id ASC LIMIT \$1$/;
const isWaitingRead = (sql) => WAITING.test(String(sql).replace(/\s+/g, ' ').trim());

const placeOf = (id) => `ChIJsweepPlace${String(id).padStart(10, '0')}`;
// A waiting claim as the sweep reads it: venue N, run by owner 100 + N from venueN.com.
const waitingClaim = (id, over = {}) => ({
  id,
  user_id: 100 + id,
  google_place_id: placeOf(id),
  business_name: `Venue ${id}`,
  location: '12 Dock St',
  owner_email: `owner@venue${id}.com`,
  owner_email_verified: true,
  owner_banned: false,
  ...over,
});
const decidedFor = (id) => ({
  ...DECIDED, id, business_name: `Venue ${id}`, google_place_id: placeOf(id), owner_email: `owner@venue${id}.com`, owner_user_id: 100 + id,
});
const reasonFor = (id) => `Automatic: the owner's confirmed address is on the listing's own website (venue${id}.com).`;

// Every listing links its own venue's site, unless `websites` says otherwise for a place.
function listingsBySite(websites = {}) {
  return (url) => {
    const place = decodeURIComponent(/\/places\/([^?]+)/.exec(url)[1]);
    const websiteUri = place in websites ? websites[place] : `https://www.venue${Number(place.slice(-10))}.com/`;
    return Promise.resolve({ status: 200, json: async () => ({ id: place, websiteUri }) });
  };
}

// A sweep over `claims`: each may verify itself and the statement verifies each, unless told otherwise.
function sweepOver(claims, { may = () => MAY, decision = (id) => ({ rows: [decidedFor(id)] }) } = {}) {
  places = listingsBySite();
  return [
    // The claims after the one the last run stopped at, as many as a run reads.
    [{ test: isWaitingRead }, ([rows, after]) => ({ rows: claims.filter((c) => c.id > after).slice(0, rows) })],
    [MAY_VERIFY, ([id]) => may(id)],
    [DECISION, ([, id]) => decision(id)],
  ];
}

// What a run printed, with the console put back as it was.
async function printed(run) {
  const lines = { log: [], error: [] };
  const real = { log: console.log, error: console.error };
  console.log = (...args) => { lines.log.push(args.join(' ')); };
  console.error = (...args) => { lines.error.push(args.join(' ')); };
  try { lines.out = await run(); } finally { Object.assign(console, real); }
  return lines;
}

test('the sweep hands each waiting claim to the same check, and tells the owner and the operator once each', async () => {
  handlers = sweepOver([waitingClaim(11), waitingClaim(12)]);
  const run = await printed(() => sweepPendingClaims());
  assert.deepStrictEqual(run.out, { checked: 2, verified: 2 });

  const read = log.filter((q) => isWaitingRead(q.sql));
  assert.strictEqual(read.length, 1, 'one read of the claims that wait');
  assert.strictEqual(read[0].params.length, 2);
  assert.ok(Number.isInteger(read[0].params[0]) && read[0].params[0] >= 10, 'the read is bounded');
  assert.strictEqual(read[0].params[1], 0, 'the first run starts before the first profile');
  assert.deepStrictEqual(ran(MAY_VERIFY).map((q) => q.params), [[11], [12]]);
  assert.deepStrictEqual(ran(DECISION).map((q) => q.params), [
    [true, 11, null, reasonFor(11), placeOf(11), 'owner@venue11.com'],
    [true, 12, null, reasonFor(12), placeOf(12), 'owner@venue12.com'],
  ], 'the statement the request route runs: no moderator, the reason, the place whose website was read, the address it matched');
  assert.strictEqual(placesCalls, 2);

  assert.deepStrictEqual(sent.map((m) => `${m.to}: ${m.subject}`).sort(), [
    'owner@venue11.com: Venue 11 is verified on Flock',
    'owner@venue12.com: Venue 12 is verified on Flock',
    'social@flockcorp.com: Venue verified automatically: Venue 11',
    'social@flockcorp.com: Venue verified automatically: Venue 12',
  ]);
  const toOperator = sent.find((m) => m.subject === 'Venue verified automatically: Venue 11');
  assert.match(toOperator.text, /^Venue 11 was verified automatically on Flock, because the owner's confirmed address is on the listing's own website \(venue11\.com\)\./);
  assert.ok(toOperator.text.includes(`Google place id: ${placeOf(11)}`) && toOperator.text.includes('Owner account: owner@venue11.com'));
  assert.ok(toOperator.text.includes('PUT /api/admin/venues/11/verify with the body {"verified": false}'));

  assert.deepStrictEqual(run.error, []);
  assert.deepStrictEqual(run.log, [
    `[venue-verification] profile #11 (Venue 11) was verified automatically. Place ${placeOf(11)}, owner o*****@venue11.com, listing website venue11.com.`,
    `[venue-verification] profile #12 (Venue 12) was verified automatically. Place ${placeOf(12)}, owner o*****@venue12.com, listing website venue12.com.`,
  ], 'one line for each claim it verified');
  // The owner's whole address goes to the operator's inbox and never to the log.
  for (const id of [11, 12]) {
    const address = `owner@venue${id}.com`;
    assert.ok(![...run.log, ...run.error].some((line) => line.includes(address)), `${address} was printed`);
    const notice = sent.find((m) => m.subject === `Venue verified automatically: Venue ${id}`);
    assert.ok(notice.text.includes(`Owner account: ${address}`) && notice.html.includes(address), `${address} is not in the operator's email`);
  }
});

test('the request route and the sweep tell the owner and the operator in the same words', async () => {
  const claim = waitingClaim(7, { google_place_id: PLACE, business_name: 'The Blue Heron', owner_email: 'ava@blueheron.com', user_id: 1 });
  handlers = sweepOver([claim], { decision: () => ({ rows: [DECIDED] }) });
  places = listing({ websiteUri: 'https://www.blueheron.com/' });
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 1, verified: 1 });
  const bySweep = sent;

  fresh();
  handlers = firstRequest();
  assert.deepStrictEqual((await call('POST', '/api/venue-profile/request-verification')).body, VERIFIED);
  const byRequest = await mailed(2);
  const bySubject = (a, b) => a.subject.localeCompare(b.subject);
  assert.strictEqual(bySweep.length, 2);
  assert.deepStrictEqual([...bySweep].sort(bySubject), [...byRequest].sort(bySubject));
});

test('a sweep that verifies nothing sends nothing and prints nothing', async (t) => {
  const quiet = {
    'nothing is waiting': { claims: [], expect: { checked: 0, verified: 0 } },
    'the owner is on a public mailbox': { claims: [waitingClaim(21, { owner_email: 'owner@gmail.com' })], expect: { checked: 0, verified: 0 } },
    'the owner is unconfirmed or banned': {
      claims: [waitingClaim(22, { owner_email_verified: false }), waitingClaim(23, { owner_banned: true })],
      expect: { checked: 0, verified: 0 },
    },
    'the claim has no listing': { claims: [waitingClaim(24, { google_place_id: null })], expect: { checked: 0, verified: 0 } },
    'the claim may not verify itself': { claims: [waitingClaim(25)], may: () => ({ rows: [] }), expect: { checked: 0, verified: 0 } },
    'the listing links another site': { claims: [waitingClaim(26)], websites: { [placeOf(26)]: 'https://www.dockstreetgrill.com/' }, expect: { checked: 1, verified: 0 } },
    'the listing has no website': { claims: [waitingClaim(27)], websites: { [placeOf(27)]: undefined }, expect: { checked: 1, verified: 0 } },
    'the statement refuses a place that is taken': {
      claims: [waitingClaim(28)],
      decision: () => ({ rows: [{ ...REFUSED, place_taken: true, conflict_user_id: 5 }] }),
      expect: { checked: 1, verified: 0 },
    },
  };
  for (const [name, c] of Object.entries(quiet)) {
    await t.test(name, async () => {
      fresh();
      handlers = sweepOver(c.claims, { ...(c.may && { may: c.may }), ...(c.decision && { decision: c.decision }) });
      if (c.websites) places = listingsBySite(c.websites);
      const run = await printed(() => sweepPendingClaims());
      assert.deepStrictEqual(run.out, c.expect);
      assert.deepStrictEqual(sent, [], 'somebody was mailed about a claim that stays pending');
      assert.deepStrictEqual([...run.log, ...run.error], [], 'a run that verified nothing printed something');
      assert.strictEqual(placesCalls, c.expect.checked, 'checked counts the listings read');
    });
  }
});

test('the sweep stops after its limit of listings read, and a claim that never reaches a lookup does not count', async () => {
  const claims = [
    waitingClaim(31, { owner_email: 'owner@gmail.com' }),
    waitingClaim(32),
    waitingClaim(33),
    waitingClaim(34),
    waitingClaim(35),
  ];
  handlers = sweepOver(claims, { may: (id) => (id === 32 ? { rows: [] } : MAY) });
  places = listingsBySite({ [placeOf(33)]: 'https://www.dockstreetgrill.com/' });
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 2 }), { checked: 2, verified: 1 });
  assert.deepStrictEqual(ran(MAY_VERIFY).map((q) => q.params[0]), [32, 33, 34], 'the mailbox never got that far, and 35 was past the limit');
  assert.deepStrictEqual(ran(DECISION).map((q) => q.params[1]), [34]);
  assert.strictEqual(placesCalls, 2);
  assert.deepStrictEqual(sent.map((m) => m.subject).sort(), ['Venue 34 is verified on Flock', 'Venue verified automatically: Venue 34']);
});

test('the sweep reads ten listings a run unless told otherwise, and none for a limit that is no number', async () => {
  const twelve = Array.from({ length: 12 }, (_, i) => waitingClaim(41 + i));
  handlers = sweepOver(twelve);
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 10, verified: 10 });
  assert.deepStrictEqual(ran(DECISION).map((q) => q.params[1]), twelve.slice(0, 10).map((c) => c.id));

  for (const limit of [0, -1, NaN, 'many', null]) {
    fresh();
    handlers = sweepOver(twelve);
    assert.deepStrictEqual(await sweepPendingClaims({ limit }), { checked: 0, verified: 0 }, String(limit));
    assert.strictEqual(placesCalls, 0);
    assert.strictEqual(ran(DECISION).length, 0);
  }
});

const startsOfRuns = () => log.filter((q) => isWaitingRead(q.sql)).map((q) => q.params);
const elsewhere = (claims) => listingsBySite(Object.fromEntries(claims.map((c) => [c.google_place_id, 'https://www.dockstreetgrill.com/'])));

test('a run goes on from the claim the last run stopped at, and after the last claim the next run starts over', async () => {
  // Five claims whose listings name another site: each costs a lookup, and none ever verifies.
  const five = [91, 92, 93, 94, 95].map((id) => waitingClaim(id));
  handlers = sweepOver(five);
  places = elsewhere(five);

  const runs = [];
  for (let i = 0; i < 4; i += 1) runs.push(await sweepPendingClaims({ limit: 2 }));
  assert.deepStrictEqual(runs, [
    { checked: 2, verified: 0 },
    { checked: 2, verified: 0 },
    { checked: 1, verified: 0 },
    { checked: 2, verified: 0 },
  ]);
  assert.deepStrictEqual(startsOfRuns(), [[200, 0], [200, 92], [200, 94], [200, 0]],
    'after profile 92, after profile 94, then from the first again');
  assert.deepStrictEqual(ran(MAY_VERIFY).map((q) => q.params[0]), [91, 92, 93, 94, 95, 91, 92]);
});

test('claims that never verify do not keep a run from a claim behind them', async () => {
  // Ten claims that cost a lookup and never verify, then one that does. At ten listings a run,
  // eleven claims are all reached within two runs.
  const eleven = Array.from({ length: 11 }, (_, i) => waitingClaim(201 + i));
  handlers = sweepOver(eleven);
  places = elsewhere(eleven.slice(0, 10));

  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 10, verified: 0 });
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 1, verified: 1 }, 'the second run never reached the eleventh claim');
  assert.deepStrictEqual(ran(DECISION).map((q) => q.params[1]), [211]);
  assert.deepStrictEqual(startsOfRuns(), [[200, 0], [200, 210]]);
});

test('a read that came back full is not taken for the end of the claims', async () => {
  // Four claims that cost no lookup, read two at a time.
  const four = [101, 102, 103, 104].map((id) => waitingClaim(id, { owner_email: 'owner@gmail.com' }));
  handlers = sweepOver(four);
  for (let i = 0; i < 4; i += 1) {
    assert.deepStrictEqual(await sweepPendingClaims({ readRows: 2 }), { checked: 0, verified: 0 });
  }
  assert.deepStrictEqual(startsOfRuns(), [[2, 0], [2, 102], [2, 104], [2, 0]],
    'two full reads, a read that finds nothing left, then from the first again');
});

test('a run that may read no listing leaves the next one where the last stopped', async () => {
  const three = [111, 112, 113].map((id) => waitingClaim(id));
  handlers = sweepOver(three);
  places = elsewhere(three);
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 1 }), { checked: 1, verified: 0 });
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 0 }), { checked: 0, verified: 0 });
  assert.deepStrictEqual(await sweepPendingClaims({ limit: 1 }), { checked: 1, verified: 0 });
  assert.deepStrictEqual(startsOfRuns(), [[200, 0], [200, 111], [200, 111]]);
  assert.deepStrictEqual(ran(MAY_VERIFY).map((q) => q.params[0]), [111, 112]);
});

test('with the switch off the sweep asks the database nothing', async (t) => {
  for (const value of ['off', 'false', '0', 'OFF']) {
    await t.test(`VENUE_AUTO_VERIFY=${value}`, async () => {
      fresh();
      process.env.VENUE_AUTO_VERIFY = value;
      handlers = sweepOver([waitingClaim(51)]);
      const run = await printed(() => sweepPendingClaims());
      assert.deepStrictEqual(run.out, { checked: 0, verified: 0 });
      assert.deepStrictEqual(log, [], 'a query ran with the switch off');
      assert.strictEqual(placesCalls, 0);
      assert.deepStrictEqual(sent, []);
      assert.deepStrictEqual([...run.log, ...run.error], []);
    });
  }
});

test('a claim whose check fails does not stop the sweep', async () => {
  handlers = sweepOver([waitingClaim(61), waitingClaim(62), waitingClaim(63)], {
    may: (id) => { if (id === 61) throw new Error('connection terminated'); return MAY; },
    decision: (id) => { if (id === 62) throw new Error('deadlock detected'); return { rows: [decidedFor(id)] }; },
  });
  const run = await printed(() => sweepPendingClaims());
  assert.deepStrictEqual(run.out, { checked: 2, verified: 1 }, '61 failed before its listing was read, 62 after');
  assert.deepStrictEqual(sent.map((m) => m.subject).sort(), ['Venue 63 is verified on Flock', 'Venue verified automatically: Venue 63']);
  assert.deepStrictEqual(run.error, [
    '[venue-verification] profile #61: the automatic check failed (connection terminated). The claim waits for a person.',
    '[venue-verification] profile #62: the automatic check failed (deadlock detected). The claim waits for a person.',
  ]);
});

test('an email that cannot be sent does not stop the sweep either', async () => {
  handlers = sweepOver([waitingClaim(64), waitingClaim(65)]);
  emailService.sendEmail = async (payload) => {
    if (/Venue 64/.test(payload.subject)) throw new Error('resend is down');
    sent.push(payload);
    return { sent: true, id: 'stubbed' };
  };
  const run = await printed(() => sweepPendingClaims());
  assert.deepStrictEqual(run.out, { checked: 2, verified: 2 });
  assert.deepStrictEqual(sent.map((m) => m.subject).sort(), ['Venue 65 is verified on Flock', 'Venue verified automatically: Venue 65']);
  assert.deepStrictEqual(run.error.sort(), [
    '[venue-verification] operator notification failed: resend is down',
    '[venue-verification] profile #64: telling the owner failed (resend is down).',
  ]);
});

test('the sweep never rejects: a failed read of the waiting claims ends that run, and the next one runs', async () => {
  handlers = [[{ test: isWaitingRead }, () => { throw new Error('connection terminated'); }]];
  const run = await printed(() => sweepPendingClaims());
  assert.deepStrictEqual(run.out, { checked: 0, verified: 0 });
  assert.deepStrictEqual(run.error, ['[venue-verification] the sweep of waiting claims failed (connection terminated).']);

  handlers = sweepOver([waitingClaim(66)]);
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 1, verified: 1 });
});

test('a sweep does not start while another is running', async () => {
  handlers = sweepOver([waitingClaim(71)]);
  let answer;
  places = () => new Promise((resolve) => { answer = resolve; });
  const first = sweepPendingClaims();
  for (let i = 0; i < 200 && placesCalls === 0; i += 1) await turn();
  assert.strictEqual(placesCalls, 1, 'the first run never reached its listing');

  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 0, verified: 0 });
  assert.strictEqual(log.filter((q) => isWaitingRead(q.sql)).length, 1, 'the second run read the waiting claims too');

  answer({ status: 200, json: async () => ({ id: placeOf(71), websiteUri: 'https://venue71.com/' }) });
  assert.deepStrictEqual(await first, { checked: 1, verified: 1 });
  assert.strictEqual(ran(DECISION).length, 1);
});

test('the sweep charges each lookup to the claim\'s owner', async () => {
  while (placesBudget.allowPlacesSearch(181)) { /* owner 181 has spent the hour */ }
  handlers = sweepOver([waitingClaim(81), waitingClaim(82)]);
  assert.deepStrictEqual(await sweepPendingClaims(), { checked: 2, verified: 1 });
  assert.strictEqual(placesCalls, 1, 'the owner out of lookups cost a call to Google');
  assert.deepStrictEqual(ran(DECISION).map((q) => q.params[1]), [82]);
  assert.strictEqual(placesBudget.placesBudgetStatus(182).userRemaining, placesBudget.PER_USER_HOURLY - 1);
});

test('server.js starts the sweep about two minutes after boot, repeats it every six hours, and clears both timers on shutdown', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
  const serverSrc = read('server.js');
  assert.match(serverSrc, /^let venueClaimSweepInterval = null;$/m);
  assert.match(serverSrc, /^let venueClaimSweepKickoff = null;$/m);
  const boot = serverSrc.slice(serverSrc.indexOf('async function boot('), serverSrc.indexOf('function shutdown('));
  assert.match(boot, /const \{ sweepPendingClaims, CLAIM_SWEEP_INTERVAL_MS, CLAIM_SWEEP_KICKOFF_MS \} = require\('\.\/services\/venueClaimDecision'\);/);
  assert.match(boot, /^\s*venueClaimSweepInterval = setInterval\(sweepPendingClaims, CLAIM_SWEEP_INTERVAL_MS\);$/m);
  assert.match(boot, /^\s*venueClaimSweepKickoff = setTimeout\(sweepPendingClaims, CLAIM_SWEEP_KICKOFF_MS\);$/m);
  const shutdown = serverSrc.slice(serverSrc.indexOf('function shutdown('), serverSrc.indexOf("process.on('SIGTERM'"));
  assert.match(shutdown, /^\s*if \(venueClaimSweepInterval\) clearInterval\(venueClaimSweepInterval\);$/m);
  assert.match(shutdown, /^\s*if \(venueClaimSweepKickoff\) clearTimeout\(venueClaimSweepKickoff\);$/m);

  assert.match(boot, /^\s*venueClaimAskInterval = setInterval\(requestForgottenClaims, CLAIM_SWEEP_INTERVAL_MS\);$/m);
  assert.match(boot, /^\s*venueClaimAskKickoff = setTimeout\(requestForgottenClaims, CLAIM_SWEEP_KICKOFF_MS \+ 10 \* 1000\);$/m);
  assert.match(boot, /^\s*venueClaimGrantKickoff = setTimeout\(require\('\.\/services\/venueClaimDecision'\)\.grantApprovedClaims, CLAIM_SWEEP_KICKOFF_MS \+ 20 \* 1000\);$/m);
  assert.match(shutdown, /^\s*if \(venueClaimGrantKickoff\) clearTimeout\(venueClaimGrantKickoff\);$/m);
  assert.match(shutdown, /^\s*if \(venueClaimAskInterval\) clearInterval\(venueClaimAskInterval\);$/m);
  assert.match(shutdown, /^\s*if \(venueClaimAskKickoff\) clearTimeout\(venueClaimAskKickoff\);$/m);

  assert.strictEqual(CLAIM_SWEEP_INTERVAL_MS, 6 * 60 * 60 * 1000);
  assert.ok(CLAIM_SWEEP_KICKOFF_MS >= 110 * 1000 && CLAIM_SWEEP_KICKOFF_MS <= 150 * 1000, 'about two minutes');

  // Nothing here schedules itself, so the sweep runs only where server.js starts it.
  const service = read('services/venueClaimDecision.js');
  assert.ok(!/setInterval\s*\(/.test(service), 'the service starts a repeating timer of its own');
  assert.strictEqual((service.match(/setTimeout\s*\(/g) || []).length, 1, 'the one timer here is the wait for a listing');
});
