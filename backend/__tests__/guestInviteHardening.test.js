// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'guest-invite-hardening-test-secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;

const pool = require('../config/database');

// ── Fixture plumbing (same shape as guestSurfaceAbuse.test.js) ─────────────
let handlers = [];
let log = [];

function dispatch(sql, params) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  log.push({ sql: flat, raw: String(sql), params });
  for (const [re, fn] of handlers) {
    if (re.test(flat)) {
      const out = fn(params || [], flat);
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.resolve({ rows: [], rowCount: 0 });
}

pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
      log.push({ sql: String(sql).trim(), raw: String(sql), params: null });
      return Promise.resolve({ rows: [] });
    }
    return dispatch(sql, params);
  },
  release: () => {},
});

const pushMod = require('../services/pushHelper');
pushMod.pushIfOffline = async () => ({ skipped: true, reason: 'test' });
pushMod.pushIfOfflineDebounced = async () => ({ skipped: true, reason: 'test' });

const guest = require('../routes/guest');

let emits = [];
const io = {
  to(room) { return { emit(event, payload) { emits.push({ room, event, payload }); } }; },
};

const app = express();
app.use(express.json());
app.set('io', io);
app.use('/api/guest', guest.router);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  handlers = [];
  log = [];
  emits = [];
  guest.newGuestLog.clear();
  guest.guestActionLog.clear();
});

function on(re, fn) { handlers.push([re, fn]); }
function ran(re) { return log.filter((q) => re.test(q.sql)); }

async function call(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text };
}

const LEGACY_TOKEN = 'ABCDEFGHJKLM'; // 12 chars — the pre-widening format
const GUEST_TOKEN = 'a1b2c3d4-e5f6-4a7b-8c9d-e0f1a2b3c4d5'; // gitleaks:allow — synthetic

const link = (over = {}) => ({
  flock_id: 42, name: 'Dinner', event_time: '2026-09-01T01:00:00Z', venue_name: 'The Bar',
  status: 'planning', host_name: 'Ava Brooks', ...over,
});

function scriptAnnounce() {
  on(/AS members/, () => ({ rows: [{ members: 2, guests: 1 }] }));
  on(/SELECT user_id FROM flock_members WHERE flock_id = \$1 AND status = 'accepted'/,
    () => ({ rows: [{ user_id: 2 }, { user_id: 3 }] }));
  on(/SELECT creator_id, name FROM flocks WHERE id = \$1/, () => ({ rows: [{ creator_id: 9, name: 'Dinner' }] }));
  on(/FROM user_blocks/, () => ({ rows: [] }));
}

// The world a brand-new guest RSVPs in.
function scriptNewGuest() {
  let nextId = 100;
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/SELECT COUNT\(\*\)::int AS n FROM guest_rsvps/, () => ({ rows: [{ n: 0 }] }));
  on(/COALESCE\(is_hidden, false\) = true/, () => ({ rows: [] }));
  on(/INSERT INTO guest_rsvps/, () => {
    nextId += 1;
    return { rows: [{ id: nextId, guest_token: GUEST_TOKEN, is_hidden: false }] };
  });
  scriptAnnounce();
}

const guestSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'guest.js'), 'utf8');
const flocksSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'flocks.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const baselineSql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '001_baseline.sql'), 'utf8')
  .replace(/\s+/g, ' ');


test('a new invite token carries at least 128 bits of crypto randomness', () => {
  // The token is the whole credential on an unauthenticated surface, so it gets the same
  // floor as any other bearer secret.
  const bitsPerChar = Math.log2(guest.LINK_TOKEN_ALPHABET.length);
  assert.ok(
    guest.LINK_TOKEN_LENGTH * bitsPerChar >= 128,
    `${guest.LINK_TOKEN_LENGTH} chars of a ${guest.LINK_TOKEN_ALPHABET.length}-char alphabet is only ` +
    `${(guest.LINK_TOKEN_LENGTH * bitsPerChar).toFixed(1)} bits`
  );

  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const t = guest.newLinkToken();
    assert.strictEqual(t.length, guest.LINK_TOKEN_LENGTH);
    for (const ch of t) {
      assert.ok(guest.LINK_TOKEN_ALPHABET.includes(ch), `character ${ch} is outside the alphabet`);
    }
    seen.add(t);
  }
  assert.strictEqual(seen.size, 2000, 'tokens must not repeat');
});

test('token characters are drawn uniformly — no modulo bias', () => {
  const counts = new Map();
  const tokens = 20000;
  for (let i = 0; i < tokens; i++) {
    for (const ch of guest.newLinkToken()) counts.set(ch, (counts.get(ch) || 0) + 1);
  }
  const total = tokens * guest.LINK_TOKEN_LENGTH;
  const expected = total / guest.LINK_TOKEN_ALPHABET.length;
  for (const ch of guest.LINK_TOKEN_ALPHABET) {
    const n = counts.get(ch) || 0;
    assert.ok(
      Math.abs(n - expected) <= expected * 0.06,
      `character ${ch} appeared ${n} times, expected ~${Math.round(expected)} — the sampling is biased`
    );
  }
});

test('a new token fits the widened column and the route validators', () => {
  // The three-way agreement that makes the longer token deployable: the generator, the
  // VARCHAR the token lands in, and the param validator that admits it back.
  const t = guest.newLinkToken();
  assert.ok(t.length <= guest.LINK_TOKEN_PARAM_MAX, 'the validator must admit what the generator mints');
  assert.strictEqual(guest.LINK_TOKEN_PARAM_MAX, 64, 'pinned to the column width below');

  const migration = fs.readFileSync(
    path.join(__dirname, '..', 'migrations', '022_invite_link_token_width.sql'), 'utf8'
  );
  assert.match(migration, /ALTER TABLE flock_invite_links ALTER COLUMN token TYPE VARCHAR\(64\)/,
    'the column must be widened to what the validator advertises');

  // POST /:token/join joined the file and reads the same token off the same URL, so it
  // has to be measured by the same bound.
  const uses = guestSrc.match(/isLength\(\{ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX \}\)/g) || [];
  assert.strictEqual(uses.length, 10,
    'all ten routes (preview, rsvp, vote, join, budget, me, reconfirm, weekly, plan, calendar) must share the one token bound');
});

test('legacy 12-char tokens still resolve, and both formats pass validation', async () => {
  // Backward compatibility is the constraint the whole change was made under:
  // links already pasted into group chats must keep working.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  // The weighted tally returns member and guest columns and combines them
  // with the same cap members see.
  on(/AS member_votes/, () => ({ rows: [{ venue_name: 'The Bar', member_votes: 3, guest_votes: 0 }] }));
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 3 }] }));
  on(/AS members/, () => ({ rows: [{ members: 2, guests: 1 }] }));

  const legacy = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.strictEqual(legacy.status, 200, 'a pre-widening token must keep resolving');

  const fresh = await call('GET', `/api/guest/${guest.newLinkToken()}`);
  assert.strictEqual(fresh.status, 200, 'a freshly minted token must pass its own validator');
});

test('tokens outside the accepted shape are a 400 before any query runs', async () => {
  for (const bad of ['abcdefg' /* 7 */, 'A'.repeat(65)]) {
    log = [];
    const res = await call('GET', `/api/guest/${bad}`);
    assert.strictEqual(res.status, 400);
    assert.strictEqual(log.length, 0, 'shape is settled before the database hears about it');
  }
});


test('unknown, revoked, and deleted-flock tokens are one uniform 404 on every route', async () => {
  // A scraper walking tokens learns nothing about which links once lived.
  assert.match(guestSrc, /WHERE il\.token = \$1 AND il\.revoked = false/,
    'revocation must be part of the lookup itself, not a separate answer');
  assert.match(guestSrc, /JOIN flocks f ON f\.id = il\.flock_id/,
    'an inner join means a deleted flock cannot resolve');

  const responses = [
    await call('GET', `/api/guest/${LEGACY_TOKEN}`),
    await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, { name: 'Alice', status: 'in' }),
    await call('POST', `/api/guest/${LEGACY_TOKEN}/vote`, { guestToken: GUEST_TOKEN, venueName: 'The Bar' }),
    await call('POST', `/api/guest/${LEGACY_TOKEN}/budget`, { guestToken: GUEST_TOKEN, amount: 20 }),
    await call('POST', `/api/guest/${LEGACY_TOKEN}/me`, { guestToken: GUEST_TOKEN }),
    await call('POST', `/api/guest/${LEGACY_TOKEN}/reconfirm`, { guestToken: GUEST_TOKEN }),
    await call('POST', `/api/guest/${LEGACY_TOKEN}/weekly`, { guestToken: GUEST_TOKEN, weekly: false }),
    await call('POST', `/api/guest/${LEGACY_TOKEN}/plan`, { guestToken: GUEST_TOKEN, change: 'off' }),
  ];
  for (const res of responses) {
    assert.strictEqual(res.status, 404);
    assert.deepStrictEqual(res.body, { error: 'This invite link is no longer active' },
      'every route answers a dead token with the identical body — no oracle');
  }
  // A page the browser goes to, so its sentence is text.
  const calendar = await fetch(`${base}/api/guest/${LEGACY_TOKEN}/calendar`);
  assert.strictEqual(calendar.status, 404);
  assert.strictEqual(await calendar.text(), 'This invite link is no longer active');

  const deadTokenAnswers = guestSrc.match(/error: 'This invite link is no longer active'/g) || [];
  assert.strictEqual(deadTokenAnswers.length, 10,
    'every route that answers in JSON gives a dead token the same sentence');
});

test('the guest mount sits behind the API rate limiter', () => {
  // Token walking is bounded by the same per-IP limiter as the rest of the API.
  assert.match(serverSrc, /app\.use\('\/api\/guest', apiLimiter/,
    'the unauthenticated lookup must not be mounted without the limiter');
});

test('the preview answers with a fixed allowlist and nothing else', async () => {
  // No surnames, no emails, no phone numbers, no user ids, no guest row ids, no photos.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  // The weighted tally returns member and guest columns and combines them
  // with the same cap members see.
  on(/AS member_votes/, () => ({ rows: [{ venue_name: 'The Bar', member_votes: 3, guest_votes: 0 }] }));
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 3 }] }));
  on(/AS members/, () => ({ rows: [{ members: 2, guests: 1 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [
    { name: 'Ava Brooks', status: 'accepted' },
    { name: 'Noor Haddad', status: 'declined' },
    { name: 'Theo Lang', status: 'invited' },
  ] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [{ name: 'Sam', status: 'in' }] }));

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.strictEqual(res.status, 200);
  // The group's banded number reaches only a guest who has answered the plan, through
  // POST /:token/me, keyed on their server-issued identity (PART 8 pins that).
  assert.deepStrictEqual(Object.keys(res.body).sort(),
    ['budget', 'flock', 'full', 'going', 'guestsFull', 'host', 'people', 'reconfirm', 'unclaimed', 'venues']);
  assert.strictEqual(res.body.unclaimed, false, 'a plan an account made is nobody\'s to keep');
  assert.strictEqual(res.body.budget, null, 'a plan that is not matching budgets publishes nothing about one');
  assert.strictEqual(res.body.reconfirm, null, 'no window has been opened on this plan');
  assert.strictEqual(res.body.guestsFull, false, 'nowhere near the guest ledger cap');
  assert.strictEqual(typeof res.body.guestsFull, 'boolean', 'a yes or a no, never the count');
  assert.deepStrictEqual(Object.keys(res.body.flock).sort(), ['chosenVenue', 'name', 'status', 'weekly', 'when']);
  assert.strictEqual(res.body.flock.weekly, null, 'on once');
  assert.strictEqual(res.body.host, 'Ava', 'host is a FIRST name only');
  assert.strictEqual(res.body.going, 3, 'going is a count, never a list');
  assert.strictEqual(res.body.full, false, 'a two-member flock is nowhere near the join cap');
  assert.strictEqual(typeof res.body.full, 'boolean',
    'the capacity answer is a yes or a no, never the count or the ceiling');
  assert.deepStrictEqual(res.body.venues, [{ venue_name: 'The Bar', votes: 3 }],
    'venue tallies are counts only — no voter identities cross the guest surface');

  // The roster: three answers, first names only, yes before no before silence.
  assert.deepStrictEqual(res.body.people, [
    { name: 'Ava', rsvp: 'in', kind: 'member', reconfirmed: false },
    { name: 'Sam', rsvp: 'in', kind: 'guest', reconfirmed: false },
    { name: 'Noor', rsvp: 'out', kind: 'member', reconfirmed: false },
    { name: 'Theo', rsvp: 'none', kind: 'member', reconfirmed: false },
  ]);
  for (const p of res.body.people) {
    assert.deepStrictEqual(Object.keys(p).sort(), ['kind', 'name', 'reconfirmed', 'rsvp'],
      'a roster row carries four fields and nothing else');
    assert.strictEqual(typeof p.reconfirmed, 'boolean', 'the night-of answer is a yes or a no');
    assert.ok(!/\s/.test(p.name), 'a surname must never cross this surface');
    assert.ok(p.name.length <= 24, 'names are length-capped');
  }
});

test('on a plan no account has kept, the host\'s roster row carries one more field and no other row does', async () => {
  on(/FROM flock_invite_links/, () => ({ rows: [link({ host_name: 'Sam Reed', unclaimed: true, host_guest_id: 7 })] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 0, guests: 2 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [
    { id: 7, name: 'Sam Reed', status: 'in' },
    { id: 8, name: 'Riley Park', status: 'in' },
  ] }));

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.unclaimed, true);
  assert.deepStrictEqual(res.body.people, [
    { name: 'Sam', rsvp: 'in', kind: 'guest', reconfirmed: false, isHost: true },
    { name: 'Riley', rsvp: 'in', kind: 'guest', reconfirmed: false },
  ]);
  assert.doesNotMatch(JSON.stringify(res.body.people), /"id"|Reed|Park/, 'no row id and no surname');

  // The same rows on a plan an account made: the mark is for a plan with no creator.
  handlers = [];
  on(/FROM flock_invite_links/, () => ({ rows: [link({ unclaimed: false, host_guest_id: null })] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 0, guests: 2 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [{ id: 7, name: 'Sam Reed', status: 'in' }] }));
  const made = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.deepStrictEqual(made.body.people, [{ name: 'Sam', rsvp: 'in', kind: 'guest', reconfirmed: false }]);
});

test('two people with one first name are told apart by an initial, and nobody else gets one', async () => {
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 2, guests: 7 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [
    { name: 'Theo Lang', status: 'accepted' },
    { name: 'Noor Haddad', status: 'accepted' },
  ] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [
    'Theo', 'theo Baker', 'Jas Park', 'Jas (work)', 'Mia', 'Mia \u{1F389}', 'Riley Park',
  ].map((name, id) => ({ id, name, status: 'in' })) }));

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.deepStrictEqual(res.body.people.map((p) => p.name),
    ['Theo', 'Noor', 'Theo', 'theo B', 'Jas P', 'Jas W', 'Mia', 'Mia', 'Riley']);
  for (const p of res.body.people) {
    assert.deepStrictEqual(Object.keys(p).sort(), ['kind', 'name', 'reconfirmed', 'rsvp']);
  }
  assert.doesNotMatch(JSON.stringify(res.body), /Lang|Haddad|Baker|Park|work/, 'an initial at most');
});

test('a plan at the join ceiling says so on the preview, before anybody signs up', async () => {
  // The preview now answers the same question the join route will answer, using the same
  // count and the same ceiling, so the page can be honest before the trip starts.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  // The weighted tally's second leg: the cap is the number of member votes cast.
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: guest.LINK_JOIN_MEMBER_CAP, guests: 0 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [] }));

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.full, true);
});

test('one member under the ceiling is not reported as full', async () => {
  // Off by one here is the difference between an honest page and a page that
  // turns people away from a plan they could have joined.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  // The weighted tally's second leg: the cap is the number of member votes cast.
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: guest.LINK_JOIN_MEMBER_CAP - 1, guests: 0 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [] }));

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.strictEqual(res.body.full, false);
});

test('guests do not fill the member ceiling, because they do not take member seats', async () => {
  // guest_rsvps and flock_members are different tables with different caps.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  // The weighted tally's second leg: the cap is the number of member votes cast.
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 3, guests: guest.LINK_JOIN_MEMBER_CAP }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [] }));

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.strictEqual(res.body.full, false);
  assert.strictEqual(res.body.going, 3 + guest.LINK_JOIN_MEMBER_CAP);
});

test('the roster is capped, and the cap is what the route advertises', async () => {
  // A leaked link is not a directory. Pinned against the exported constant so
  // raising the cap is a deliberate edit in two places, not a drift in one.
  const many = Array.from({ length: 200 }, (_, i) => ({ name: `Person${i}`, status: 'accepted' }));
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  // The weighted tally's second leg: the cap is the number of member votes cast.
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 200, guests: 0 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: many }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [] }));

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.people.length, guest.ROSTER_LIMIT);

  // And the cap is pushed into SQL as a LIMIT, not applied only after the rows
  // have already been read into memory.
  for (const q of ran(/FROM flock_members fm JOIN users u/).concat(ran(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/))) {
    assert.match(q.sql, /LIMIT \$2/, 'the roster reads are bounded in the database');
  }
});


test('markup in a guest name is stripped before storage, broadcast, and push', async () => {
  // The name is unauthenticated UGC rendered in every member's app and in the
  // host's push notification title. It must leave this route inert.
  scriptNewGuest();

  const res = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, {
    name: '<img src=x onerror=alert(1)>Bob', status: 'in',
  });
  assert.strictEqual(res.status, 201);

  const ins = ran(/INSERT INTO guest_rsvps/)[0];
  assert.ok(ins, 'the RSVP must land');
  assert.strictEqual(ins.params[1], 'Bob', 'the stored name carries no markup');

  for (const e of emits) {
    if (e.payload && typeof e.payload.name === 'string') {
      assert.ok(!/[<>]/.test(e.payload.name), 'no member screen ever receives markup');
    }
  }
});

test('a plan that closes between the link check and the RSVP write seats no guest and announces nobody', async () => {
  // The link resolved to an open plan; by the time the INSERT runs the plan has been
  // cancelled.
  on(/INSERT INTO guest_rsvps/, () => ({ rows: [], rowCount: 0 }));
  scriptNewGuest();

  const res = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, { name: 'Bob', status: 'in' });
  assert.strictEqual(res.status, 409, JSON.stringify(res.body));
  assert.strictEqual(res.body.error, 'This plan is no longer taking RSVPs');
  const ins = ran(/INSERT INTO guest_rsvps/)[0];
  assert.ok(ins, 'the write is what decides, so it must run');
  assert.match(ins.sql, /WHERE EXISTS \(SELECT 1 FROM flocks WHERE id = \$1::int AND status NOT IN \('completed', 'cancelled'\)\)/);
  assert.ok(ran(/^ROLLBACK/).length >= 1, 'a write that did not land is rolled back');
  assert.strictEqual(ran(/^COMMIT/).length, 0, 'and never committed');
  assert.strictEqual(emits.length, 0, 'nobody is told about a guest who was not seated');
});

test('a name that is nothing but markup is refused, not stored blank', async () => {
  scriptNewGuest();
  const res = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, { name: '<b><i></i></b>', status: 'in' });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(ran(/INSERT INTO guest_rsvps/).length, 0);
});

test('guest names are capped at the 60-char column, over-long is a 400 not a 500', async () => {
  scriptNewGuest();
  // Not 'x': a run of x's reads as 'xxx' to the profanity screen, which is its
  // own 400 and would make this test pass for the wrong reason.
  const long = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, { name: 'N'.repeat(61), status: 'in' });
  assert.strictEqual(long.status, 400);
  assert.strictEqual(ran(/INSERT INTO guest_rsvps/).length, 0);

  const exact = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, { name: 'N'.repeat(60), status: 'in' });
  assert.strictEqual(exact.status, 201, 'the column cap itself is still usable');
});

test('one address cannot mint unlimited guest identities on a link', async () => {
  // Every request in this file shares one source IP, which is exactly the attacker shape:
  // a script holding a leaked link.
  scriptNewGuest();

  const cap = guest.NEW_GUESTS_PER_IP_PER_FLOCK;
  for (let i = 0; i < cap; i++) {
    const res = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, { name: `Guest ${i}`, status: 'in' });
    assert.strictEqual(res.status, 201, `mint ${i + 1} of ${cap} is honest use`);
  }
  const refused = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, { name: 'One More', status: 'in' });
  assert.strictEqual(refused.status, 429);
  assert.strictEqual(ran(/INSERT INTO guest_rsvps/).length, cap, 'the refused mint writes nothing');
});

test('an RSVP edit is scoped to the caller\'s own row, and no route deletes one', async () => {
  // The UPDATE must be pinned to the server-issued guest_token AND the link's flock — a
  // guest can never address anybody else's row, in this flock or any other.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS is_hidden FROM guest_rsvps WHERE guest_token/,
    () => ({ rows: [{ id: 7, name: 'Bob', status: 'in', is_hidden: false }] }));
  on(/COALESCE\(is_hidden, false\) = true/, () => ({ rows: [] }));
  on(/UPDATE guest_rsvps SET name/, () => ({ rows: [{ id: 7, guest_token: GUEST_TOKEN }], rowCount: 1 }));
  scriptAnnounce();

  const res = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, {
    name: 'Roberta', status: 'out', guestToken: GUEST_TOKEN,
  });
  assert.strictEqual(res.status, 200);

  const upd = ran(/UPDATE guest_rsvps SET name/)[0];
  assert.match(upd.sql, /WHERE guest_token = \$3 AND flock_id = \$4/,
    'the write is addressed by the token the server issued, inside this flock only');
  assert.strictEqual(upd.params[2], GUEST_TOKEN);
  assert.strictEqual(upd.params[3], 42);

  assert.ok(!/router\.delete\(/.test(guestSrc), 'no guest-facing DELETE route');
  assert.ok(!/DELETE FROM guest_rsvps/.test(guestSrc), 'no path removes an RSVP row');
});


test('deleting a flock takes the link and every guest row with it', () => {
  assert.match(baselineSql,
    /CREATE TABLE IF NOT EXISTS flock_invite_links \( token VARCHAR\(20\) PRIMARY KEY, flock_id INTEGER NOT NULL REFERENCES flocks\(id\) ON DELETE CASCADE/,
    'flock_invite_links must cascade away with its flock');
  assert.match(baselineSql,
    /CREATE TABLE IF NOT EXISTS guest_rsvps \( id SERIAL PRIMARY KEY, flock_id INTEGER NOT NULL REFERENCES flocks\(id\) ON DELETE CASCADE/,
    'guest_rsvps must cascade away with its flock');
  assert.match(baselineSql,
    /guest_rsvp_id INTEGER NOT NULL REFERENCES guest_rsvps\(id\) ON DELETE CASCADE/,
    'guest_votes must cascade away with its guest');
});

test('revoking is the flip of one flag, and regenerating kills every prior link', () => {
  // Minting goes through the one generator this file audits.
  assert.match(flocksSrc, /UPDATE flock_invite_links SET revoked = true WHERE flock_id = \$1/,
    'regenerate must revoke by flock, not by token');
  assert.match(flocksSrc, /require\('\.\/guest'\)/,
    'flocks.js mints through routes/guest.js — one token generator in the app');
  assert.ok(!/randomBytes/.test(flocksSrc), 'no second, private token generator in flocks.js');
});

test('a finished plan leaks nothing through the link that a live one did not', async () => {
  // The preview stays readable after the event on purpose — the holder finds out the plan
  // is off through `status`.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  // The weighted tally returns member and guest columns and combines them
  // with the same cap members see.
  on(/AS member_votes/, () => ({ rows: [{ venue_name: 'The Bar', member_votes: 3, guest_votes: 0 }] }));
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 3 }] }));
  on(/AS members/, () => ({ rows: [{ members: 2, guests: 1 }] }));

  const live = await call('GET', `/api/guest/${LEGACY_TOKEN}`);

  handlers = handlers.filter(([re]) => !re.test('FROM flock_invite_links'));
  on(/FROM flock_invite_links/, () => ({ rows: [link({ status: 'completed' })] }));
  const done = await call('GET', `/api/guest/${LEGACY_TOKEN}`);

  assert.strictEqual(live.status, 200);
  assert.strictEqual(done.status, 200);
  assert.strictEqual(done.body.flock.status, 'completed', 'the holder learns the plan is over');
  assert.deepStrictEqual(Object.keys(done.body).sort(), Object.keys(live.body).sort(),
    'the payload must not grow after the event');
  assert.deepStrictEqual(Object.keys(done.body.flock).sort(), Object.keys(live.body.flock).sort());
});


test('the preview counts, tallies and ROSTER all exclude hidden guests', async () => {
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  // The weighted tally's second leg: the cap is the number of member votes cast.
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 2, guests: 0 }] }));

  await call('GET', `/api/guest/${LEGACY_TOKEN}`);

  const going = ran(/AS members/)[0];
  assert.ok(going, 'the going count ran');
  assert.match(going.sql, /status = 'in' AND COALESCE\(is_hidden, false\) = false/,
    'a taken-down guest must not inflate the public going count');

  const tally = ran(/AS member_votes/)[0];
  assert.ok(tally, 'the venue tally ran');
  assert.match(tally.sql, /JOIN guest_rsvps gr ON gr\.id = gv\.guest_rsvp_id\s+WHERE gv\.flock_id = \$1 AND COALESCE\(gr\.is_hidden, false\) = false/,
    'a hidden guest\'s votes must not move the public tally');

  // Filtered in the SQL, like every other reader on this route.
  const roster = ran(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/)[0];
  assert.ok(roster, 'the roster read the guest rows');
  assert.match(roster.sql, /COALESCE\(is_hidden, false\) = false/,
    'a taken-down guest name must not come back on the roster');
});

test('a hidden guest is absent from the roster even when the row is returned', async () => {
  // Belt to the SQL filter's braces: the filter above is what actually removes the row,
  // and this pins that nothing downstream re-admits one.
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  // The weighted tally's second leg: the cap is the number of member votes cast.
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 0, guests: 0 }] }));
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [] }));
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, (params, sql) => {
    assert.match(sql, /COALESCE\(is_hidden, false\) = false/);
    return { rows: [{ name: 'Visible', status: 'in' }] };
  });

  const res = await call('GET', `/api/guest/${LEGACY_TOKEN}`);
  assert.deepStrictEqual(res.body.people, [{ name: 'Visible', rsvp: 'in', kind: 'guest', reconfirmed: false }]);
});

// GET /api/flocks/:id filters its members by the caller's invisible set, which is
// everyone blocked either way plus every banned account.
const { signUserToken } = require('../middleware/auth');
const HOST_ID = 11;
const VIEWER = { id: 12, name: 'Noor Haddad', is_banned: false, token_version: 0 };
const ROSTER_MEMBERS = [
  { user_id: HOST_ID, name: 'Ava Brooks', status: 'accepted', is_banned: false },
  { user_id: 12, name: 'Noor Haddad', status: 'accepted', is_banned: false },
  { user_id: 13, name: 'Theo Lang', status: 'invited', is_banned: false },
  { user_id: 14, name: 'Cal Moore', status: 'accepted', is_banned: true },
];

// blocks: [[a, b]] pairs, a blocked b. users: the rows viewerFrom may read.
function scriptRosterWorld({ blocks = [], users = [VIEWER] } = {}) {
  on(/FROM flock_invite_links/, () => ({ rows: [link({ creator_id: HOST_ID })] }));
  on(/AS member_votes/, () => ({ rows: [] }));
  on(/COUNT\(\*\)::int AS n FROM venue_votes/, () => ({ rows: [{ n: 0 }] }));
  on(/AS members/, () => ({ rows: [{ members: 3, guests: 0, guest_rows: 0 }] }));
  on(/FROM flock_members fm JOIN users u/, (params, sql) => {
    const bansOut = /u\.is_banned IS NOT TRUE/.test(sql);
    const hidden = /NOT \(fm\.user_id = ANY\(\$3::int\[\]\)\)/.test(sql) ? (params[2] || []).map(Number) : [];
    return {
      rows: ROSTER_MEMBERS
        .filter((m) => !(bansOut && m.is_banned) && !hidden.includes(m.user_id))
        .map(({ name, status }) => ({ name, status, reconfirmed_at: null })),
    };
  });
  on(/SELECT name, status, reconfirmed_at, id FROM guest_rsvps/, () => ({ rows: [] }));
  on(/^SELECT id, is_banned, token_version FROM users WHERE id = \$1$/, (params) => {
    const u = users.find((x) => x.id === Number(params[0]));
    return { rows: u ? [u] : [] };
  });
  // utils/blocks.js, answered from `blocks` the way Postgres would.
  on(/SELECT blocked_id AS id FROM user_blocks/, (params) => {
    const me = Number(params[0]);
    const ids = blocks.filter(([a, b]) => a === me || b === me).map(([a, b]) => (a === me ? b : a));
    for (const m of ROSTER_MEMBERS) if (m.is_banned && m.user_id !== me) ids.push(m.user_id);
    return { rows: ids.map((id) => ({ id })) };
  });
  on(/SELECT 1 FROM user_blocks/, (params) => {
    const [x, y] = [Number(params[0]), Number(params[1])];
    const hit = blocks.some(([a, b]) => (a === x && b === y) || (a === y && b === x));
    return { rows: hit ? [{ '?column?': 1 }] : [] };
  });
}

async function previewAs(token) {
  const res = await fetch(`${base}/api/guest/${LEGACY_TOKEN}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: res.status, body: await res.json() };
}
const names = (body) => body.people.map((p) => p.name);

test('a banned member is named to nobody on the link, signed in or not', async () => {
  scriptRosterWorld();
  const res = await previewAs(null);
  assert.strictEqual(res.status, 200);
  assert.ok(!names(res.body).includes('Cal'),
    'a ban took the name off every member\'s screen and left it on the one page with no sign-in');
  assert.deepStrictEqual(names(res.body).sort(), ['Ava', 'Noor', 'Theo']);
  assert.strictEqual(res.body.going, 3, 'a head count is not identity, and it does not move');
  assert.strictEqual(res.body.host, 'Ava');
});

test('a signed-in viewer does not see anyone they have a block with, and the counts do not move', async () => {
  // Noor blocked Theo. Either direction hides, as it does in the app.
  scriptRosterWorld({ blocks: [[12, 13]] });
  const signedIn = await previewAs(signUserToken(VIEWER));
  assert.strictEqual(signedIn.status, 200);
  assert.deepStrictEqual(names(signedIn.body).sort(), ['Ava', 'Noor'],
    'the page named somebody the viewer has blocked, which the in-app roster never does');
  assert.strictEqual(signedIn.body.going, 3, 'two people looking at one plan must read one size for it');
  assert.strictEqual(signedIn.body.host, 'Ava', 'no block with the host, so the host line stands');

  // The other direction: Theo blocked Noor.
  handlers = [];
  scriptRosterWorld({ blocks: [[13, 12]] });
  const blockedBy = await previewAs(signUserToken(VIEWER));
  assert.deepStrictEqual(names(blockedBy.body).sort(), ['Ava', 'Noor']);
});

test('a signed-in viewer with a block against the host gets no host name, and no host row', async () => {
  // The in-app rule for creator_name: NULL for a blocked pair.
  scriptRosterWorld({ blocks: [[HOST_ID, 12]] });
  const res = await previewAs(signUserToken(VIEWER));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.host, '', 'the page draws an empty host as "You\'re invited"');
  assert.deepStrictEqual(names(res.body).sort(), ['Noor', 'Theo']);
});

test('a stranger holding the link still sees first names and answers: nothing to apply a block to', async () => {
  scriptRosterWorld({ blocks: [[12, 13]] });
  const res = await previewAs(null);
  assert.deepStrictEqual(names(res.body).sort(), ['Ava', 'Noor', 'Theo']);
  assert.strictEqual(ran(/FROM user_blocks/).length, 0, 'an anonymous preview asks nothing about blocks');
  assert.strictEqual(ran(/FROM users WHERE id = \$1/).length, 0, 'and reads no account');
});

test('a token that does not check out is a stranger\'s page, never an error', async () => {
  scriptRosterWorld({
    blocks: [[12, 13]],
    users: [VIEWER, { id: 15, name: 'Banned Viewer', is_banned: true, token_version: 0 }, { id: 16, name: 'Rotated', is_banned: false, token_version: 3 }],
  });
  for (const token of [
    'not-a-jwt',
    signUserToken({ id: 999, token_version: 0 }), // no such account
    signUserToken({ id: 15, token_version: 0 }), // banned
    signUserToken({ id: 16, token_version: 0 }), // revoked by a version bump
  ]) {
    const res = await previewAs(token);
    assert.strictEqual(res.status, 200, `a bad token broke the public page: ${token.slice(0, 12)}`);
    assert.deepStrictEqual(names(res.body).sort(), ['Ava', 'Noor', 'Theo']);
  }
  assert.strictEqual(ran(/FROM user_blocks/).length, 0, 'no bad token got as far as a block question');
});

test('a hidden guest cannot edit their RSVP back onto the surface', async () => {
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  on(/AS is_hidden FROM guest_rsvps WHERE guest_token/,
    () => ({ rows: [{ id: 7, name: 'Bob', status: 'in', is_hidden: true }] }));
  scriptAnnounce();

  const res = await call('POST', `/api/guest/${LEGACY_TOKEN}/rsvp`, {
    name: 'Bob Again', status: 'in', guestToken: GUEST_TOKEN,
  });
  assert.strictEqual(res.status, 403);
  assert.strictEqual(ran(/UPDATE guest_rsvps SET name/).length, 0, 'nothing is written');
  assert.strictEqual(emits.length, 0, 'and nothing reaches a member screen');
});

test('a hidden guest cannot vote, and the lookup itself enforces it', async () => {
  on(/FROM flock_invite_links/, () => ({ rows: [link()] }));
  // The vote reads the answer with the identity (only an 'in' guest may
  // vote), so the lookup selects status as well as id.
  on(/SELECT id, status FROM guest_rsvps WHERE guest_token/, () => ({ rows: [] })); // hidden = filtered out

  const res = await call('POST', `/api/guest/${LEGACY_TOKEN}/vote`, {
    guestToken: GUEST_TOKEN, venueName: 'The Bar',
  });
  assert.strictEqual(res.status, 403);

  const lookup = ran(/SELECT id, status FROM guest_rsvps WHERE guest_token/)[0];
  assert.ok(lookup, 'the vote path looked the guest up');
  assert.match(lookup.sql, /COALESCE\(is_hidden, false\) = false/,
    'hidden rows are excluded in the lookup SQL, not by a forgettable if');
  assert.strictEqual(ran(/INSERT INTO guest_votes/).length, 0);
});
