// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'test-secret-for-budget-ceiling-read-parity';
delete process.env.FIREBASE_SERVICE_ACCOUNT; // push stays a no-op

const pool = require('../config/database');
const { signUserToken } = require('../middleware/auth');
const { bandCeiling } = require('../routes/budget');

const FLOCK_ID = 10;
// The audit's number. It is not a multiple of any band step, so finding it
// anywhere in a response body is proof of a leak rather than a coincidence.
const LEGACY_RAW_MIN = '47.13';
const BAND = 45;

const USERS = {
  1: { id: 1, email: 'alice@example.com', name: 'Alice', role: 'user', email_verified: true, is_banned: false, token_version: 0 },
  2: { id: 2, email: 'bob@example.com', name: 'Bob', role: 'user', email_verified: true, is_banned: false, token_version: 0 },
  3: { id: 3, email: 'cara@example.com', name: 'Cara', role: 'user', email_verified: true, is_banned: false, token_version: 0 },
};
const MEMBERS = [1, 2, 3];

let flock;         // the one flock row, as the column actually holds it
let nonSkipCount;  // non-skipped submissions whose author is STILL a member
// An OPEN budget's threshold counts through MEMBER_SUBMISSIONS and never sees these; a
// SETTLED budget's crowd is the one it settled over and does.
let departedNonSkip;
let bills;         // [{ id, flock_id, paid_by, total_amount }]
let shares;        // [{ bill_id, user_id, amount, committed }]
let queries;       // { sql, params } for every statement
let unknown;       // statements the fixture did not model

function reset() {
  flock = {
    id: FLOCK_ID,
    name: 'Rooftop Friday',
    creator_id: 1,
    venue_name: 'The Fig',
    venue_address: '12 Private Street',
    venue_id: 'ChIJceilingparity00000',
    venue_latitude: 40.7128,
    venue_longitude: -73.9352,
    venue_rating: 4.6,
    venue_photo_url: null,
    event_time: '2026-08-20T23:00:00.000Z',
    status: 'planning',
    budget_enabled: true,
    // THE LEGACY ROW: written before 1fdea72, never re-banded by anything.
    budget_ceiling: LEGACY_RAW_MIN,
    budget_locked: true,
    budget_context: 'dinner',
    ghost_mode_enabled: true,
    created_at: '2026-08-13T00:00:00.000Z',
    updated_at: '2026-08-13T00:00:00.000Z',
  };
  nonSkipCount = 3;   // past the reveal threshold on every surface
  departedNonSkip = 0;
  bills = [];
  shares = [];
  queries = [];
  unknown = [];
}

// What the SQL CASE in routes/flocks.js publishes: the cached column once the budget is
// locked over a crowd of three, NULL otherwise.
const gatedCeiling = () => ((flock.budget_locked && nonSkipCount + departedNonSkip >= 3) ? flock.budget_ceiling : null);

// ── The fixture-backed database ─────────────────────────────────────────────
const realQuery = pool.query;
const realConnect = pool.connect;

async function dispatch(text, params = []) {
  const sql = String(text).replace(/\s+/g, ' ').trim();
  const has = (frag) => sql.includes(frag);
  if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return { rows: [], rowCount: 0 };

  // middleware/auth.js — not logged, identical on every request.
  if (has('is_banned, token_version FROM users WHERE id = $1')) {
    const u = USERS[params[0]];
    return { rows: u ? [{ ...u }] : [], rowCount: u ? 1 : 0 };
  }
  queries.push({ sql, params });

  // ── utils/blocks.js ──
  if (has('SELECT blocked_id AS id FROM user_blocks')) return { rows: [], rowCount: 0 };
  if (has('SELECT blocker_id, blocked_id FROM user_blocks')) return { rows: [], rowCount: 0 };

  // ── services/pushHelper.js (post-response tail) ──
  if (has('AS can_see')) return { rows: [{ is_banned: false, actor_banned: false, can_see: true }], rowCount: 1 };
  if (has('SELECT settings FROM user_settings')) return { rows: [], rowCount: 0 };
  if (has('FROM device_tokens')) return { rows: [], rowCount: 0 };

  // ── GET /api/flocks — the home list. Identified by its correlated join on
  //    the caller's membership row, which no other statement carries.
  if (has('JOIN flock_members fm ON fm.flock_id = f.id AND fm.user_id = $1')) {
    return {
      rows: [{
        ...flock,
        budget_ceiling: gatedCeiling(),
        creator_name: USERS[flock.creator_id].name,
        member_status: 'accepted',
        member_count: String(MEMBERS.length),
        guest_count: 0,
        going_count: MEMBERS.length,
        member_previews: MEMBERS.map((id) => ({
          id, name: USERS[id].name, profile_image_url: null, is_creator: id === flock.creator_id,
        })),
      }],
      rowCount: 1,
    };
  }

  // ── GET /api/flocks/:id — the detail row (the creator join is what tells it
  //    apart from the plain `FROM flocks WHERE id = $1` lookups).
  if (has('FROM flocks f JOIN users u ON u.id = f.creator_id')) {
    return {
      rows: [{ ...flock, budget_ceiling: gatedCeiling(), creator_name: USERS[flock.creator_id].name }],
      rowCount: 1,
    };
  }

  // ── routes/budget.js GET — its own projection, in its own order ──
  if (has('SELECT budget_enabled, budget_context, budget_locked, budget_ceiling, ghost_mode_enabled FROM flocks WHERE id = $1')) {
    return { rows: [{ ...flock }], rowCount: 1 };
  }

  // ── routes/billing.js ghost-commit — likewise its own projection ──
  if (has('SELECT budget_ceiling, budget_locked, status, ghost_mode_enabled FROM flocks WHERE id = $1')) {
    const { budget_ceiling, budget_locked, status, ghost_mode_enabled } = flock;
    return { rows: [{ budget_ceiling, budget_locked, status, ghost_mode_enabled }], rowCount: 1 };
  }

  // ── PUT /api/flocks/:id — ownership lookup, then the update ──
  if (/^SELECT [\w, ]+ FROM flocks WHERE id = \$1$/.test(sql)) {
    return { rows: [{ ...flock }], rowCount: 1 };
  }
  if (has('UPDATE flocks SET name = COALESCE($1, name)')) {
    const keys = ['name', 'venue_name', 'venue_address', 'venue_id', 'venue_latitude',
      'venue_longitude', 'venue_rating', 'venue_photo_url', 'event_time', 'status'];
    keys.forEach((k, i) => { if (params[i] !== null && params[i] !== undefined) flock[k] = params[i]; });
    return { rows: [{ ...flock }], rowCount: 1 };
  }

  if (has('COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count')) {
    return {
      rows: [{ total_submissions: String(nonSkipCount), non_skip_count: String(nonSkipCount), skip_count: '0' }],
      rowCount: 1,
    };
  }
  // A present-members count is still answered, from a different number, so a reader that
  // regresses to it is visibly reading something else.
  if (has('COUNT(*)::int AS n FROM budget_submissions')) {
    const joined = has('JOIN flock_members');
    return { rows: [{ n: joined ? nonSkipCount : nonSkipCount + departedNonSkip }], rowCount: 1 };
  }
  if (has('SELECT COUNT(*) AS submissions FROM budget_submissions WHERE flock_id = $1')) {
    return { rows: [{ submissions: String(nonSkipCount) }], rowCount: 1 };
  }
  if (has('SELECT amount, skipped FROM budget_submissions WHERE flock_id = $1 AND user_id = $2')) {
    return { rows: [], rowCount: 0 };
  }

  // ── flock_members ──
  if (has('SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2')) {
    return { rows: [{ status: 'accepted' }], rowCount: 1 };
  }
  if (has("SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'")) {
    return { rows: [{ id: 1 }], rowCount: 1 };
  }
  if (has("SELECT COUNT(*) AS count FROM flock_members WHERE flock_id = $1 AND status = 'accepted'")) {
    return { rows: [{ count: String(MEMBERS.length) }], rowCount: 1 };
  }
  if (has("SELECT COUNT(*) AS total FROM flock_members WHERE flock_id = $1 AND status = 'accepted'")) {
    return { rows: [{ total: String(MEMBERS.length) }], rowCount: 1 };
  }
  // routes/budget.js answeringPopulation: the guest half of "who has to
  // answer", zero on this plan.
  if (has("SELECT COUNT(*) AS total FROM guest_rsvps WHERE flock_id = $1 AND status = 'in'")) {
    return { rows: [{ total: '0' }], rowCount: 1 };
  }
  if (has("SELECT COUNT(*) AS cnt FROM flock_members WHERE flock_id = $1 AND status = 'accepted'")) {
    return { rows: [{ cnt: String(MEMBERS.length) }], rowCount: 1 };
  }
  if (has("SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'")) {
    return { rows: MEMBERS.map((user_id) => ({ user_id })), rowCount: MEMBERS.length };
  }
  if (has('FROM flock_members fm JOIN users u ON u.id = fm.user_id')) {
    const rows = MEMBERS.map((id) => ({
      id, name: USERS[id].name, profile_image_url: null,
      reliability_score: '91.00', status: 'accepted', attendance: 'unmarked',
      joined_at: '2026-08-13T00:00:00.000Z',
    }));
    return { rows, rowCount: rows.length };
  }

  // ── guests / votes ──
  if (has('FROM guest_rsvps')) return { rows: [], rowCount: 0 };
  // The momentum voter count joins the roster now (only accepted, unbanned
  // members' votes count, as on the venue tally), so it reads venue_votes vv.
  if (has('FROM venue_votes WHERE flock_id = $1') || has('AS voters FROM venue_votes vv')) return { rows: [{ voters: 0 }], rowCount: 1 };
  if (has('FROM guest_votes gv')) return { rows: [{ voters: 0 }], rowCount: 1 };

  // Every bill in this fixture is a ghost-commit shell made today.
  if (has('SELECT id, paid_by, had_payer, quarantined FROM bill_splits WHERE flock_id = $1')) {
    const b = bills.find((x) => x.flock_id === Number(params[0]));
    return { rows: b ? [{ id: b.id, paid_by: b.paid_by, had_payer: b.had_payer, quarantined: b.quarantined }] : [], rowCount: b ? 1 : 0 };
  }
  if (has('INSERT INTO bill_splits')) {
    const b = { id: 900 + bills.length, flock_id: Number(params[0]), total_amount: params[1], paid_by: null, had_payer: false, quarantined: false };
    bills.push(b);
    return { rows: [{ id: b.id }], rowCount: 1 };
  }
  if (has('INSERT INTO bill_split_shares')) {
    shares.push({ bill_id: params[0], user_id: params[1], amount: params[2], committed: true });
    return { rows: [], rowCount: 1 };
  }

  if (has('FROM flocks WHERE id = $1 FOR UPDATE')) return { rows: [{ id: params[0] }] };
  unknown.push(sql);
  return { rows: [], rowCount: 0 };
}

// The flock list is a named statement, which arrives as one config object.
pool.query = (text, params) => (text && typeof text === 'object'
  ? dispatch(text.text, text.values)
  : dispatch(text, params));
pool.connect = async () => ({
  query: (text, params) => dispatch(text, params),
  release: () => {},
});

// ── App under test: all five readers of the column, one fixture ─────────────
const app = express();
app.use(express.json());
app.use('/api/flocks', require('../routes/flocks'));
app.use('/api/billing', require('../routes/billing'));
app.use('/api/budget', require('../routes/budget'));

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

async function call(method, path, userId, body) {
  const res = await fetch(base + path, {
    method,
    headers: {
      Authorization: `Bearer ${signUserToken(USERS[userId])}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, text: await res.clone().text(), body: await res.json().catch(() => null) };
}

function assertQueriesUnderstood() {
  assert.deepStrictEqual(unknown, [], 'fixture did not model a query the route ran');
}
// The one assertion every case shares: the victim's exact figure never appears
// anywhere in the response, at any nesting depth, under any key.
function assertNoRawMin(res, where) {
  assert.ok(!res.text.includes(LEGACY_RAW_MIN), `${where} put the raw MIN on the wire: ${res.text}`);
}


test('GET /api/flocks bands a legacy raw MIN out of the home list', async () => {
  const res = await call('GET', '/api/flocks', 1);
  assert.strictEqual(res.status, 200, res.text);
  assertQueriesUnderstood();
  const card = res.body.flocks.find((f) => f.id === FLOCK_ID);
  assert.strictEqual(card.budget_ceiling, BAND);
  assertNoRawMin(res, 'the flock list');
});

test('GET /api/flocks/:id bands a legacy raw MIN — the audit request, executed', async () => {
  const res = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
  assert.strictEqual(res.status, 200, res.text);
  assertQueriesUnderstood();
  assert.strictEqual(res.body.flock.budget_ceiling, BAND);
  assertNoRawMin(res, 'the flock detail route');
});

test('PUT /api/flocks/:id bands the ceiling its RETURNING * hands back', async () => {
  const res = await call('PUT', `/api/flocks/${FLOCK_ID}`, 1, { venue_name: 'The Other Fig' });
  assert.strictEqual(res.status, 200, res.text);
  assertQueriesUnderstood();
  assert.strictEqual(res.body.flock.venue_name, 'The Other Fig', 'the update itself stopped working');
  assert.strictEqual(res.body.flock.budget_ceiling, BAND);
  assertNoRawMin(res, 'the flock update route');
});

test('POST /api/billing/:id/ghost-commit derives the estimated share from the BAND', async () => {
  const res = await call('POST', `/api/billing/${FLOCK_ID}/ghost-commit`, 1);
  assert.strictEqual(res.status, 200, res.text);
  assertQueriesUnderstood();
  assert.strictEqual(res.body.estimatedShare, BAND);
  assertNoRawMin(res, 'the ghost commit response');

  assert.strictEqual(Number(shares[0].amount), BAND, 'the committed share row holds the raw MIN');
  assert.strictEqual(Number(bills[0].total_amount), BAND * MEMBERS.length,
    'the placeholder bill total was computed from the raw MIN');
});


test('all five readers answer the SAME number for the same flock in the same second', async () => {
  // Comparing the readers to each other (not just to a literal) is what makes a future
  // fifth reader that forgets to band fail here.
  const list = await call('GET', '/api/flocks', 1);
  const detail = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
  const updated = await call('PUT', `/api/flocks/${FLOCK_ID}`, 1, { venue_name: 'The Fig' });
  const ghost = await call('POST', `/api/billing/${FLOCK_ID}/ghost-commit`, 1);
  const budget = await call('GET', `/api/budget/${FLOCK_ID}`, 1);
  assertQueriesUnderstood();

  const answers = {
    'GET /api/flocks': list.body.flocks.find((f) => f.id === FLOCK_ID).budget_ceiling,
    'GET /api/flocks/:id': detail.body.flock.budget_ceiling,
    'PUT /api/flocks/:id': updated.body.flock.budget_ceiling,
    'POST /api/billing/:id/ghost-commit': ghost.body.estimatedShare,
    'GET /api/budget/:id': budget.body.ceiling,
  };
  for (const [where, value] of Object.entries(answers)) {
    assert.strictEqual(value, BAND, `${where} answered ${value}`);
  }
});

test('the band is applied on TOP of the reveal threshold, not instead of it', async () => {
  // Two non-skips: nothing is published at all, banded or otherwise. A band is
  // still a reveal, and it is still gated.
  nonSkipCount = 2;
  const detail = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
  const list = await call('GET', '/api/flocks', 1);
  const updated = await call('PUT', `/api/flocks/${FLOCK_ID}`, 1, { venue_name: 'The Fig' });
  const budget = await call('GET', `/api/budget/${FLOCK_ID}`, 1);
  assertQueriesUnderstood();

  assert.strictEqual(detail.body.flock.budget_ceiling, null);
  assert.strictEqual(list.body.flocks.find((f) => f.id === FLOCK_ID).budget_ceiling, null);
  assert.strictEqual(updated.body.flock.budget_ceiling, null);
  assert.strictEqual(budget.body.ceiling, null);

  const ghost = await call('POST', `/api/billing/${FLOCK_ID}/ghost-commit`, 1);
  assert.strictEqual(ghost.status, 400, 'ghost commit opened below the threshold');
  for (const res of [detail, list, updated, budget, ghost]) assertNoRawMin(res, 'a below-threshold read');
});

test('submitters who LEAVE after the settle move no reader, so the departure names nobody', async () => {
  nonSkipCount = 1;
  departedNonSkip = 2;

  const list = await call('GET', '/api/flocks', 1);
  const detail = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
  const updated = await call('PUT', `/api/flocks/${FLOCK_ID}`, 1, { venue_name: 'The Fig' });
  const budget = await call('GET', `/api/budget/${FLOCK_ID}`, 1);
  const ghost = await call('POST', `/api/billing/${FLOCK_ID}/ghost-commit`, 1);
  assertQueriesUnderstood();

  assert.strictEqual(list.body.flocks.find((f) => f.id === FLOCK_ID).budget_ceiling, BAND);
  assert.strictEqual(detail.body.flock.budget_ceiling, BAND);
  assert.strictEqual(updated.body.flock.budget_ceiling, BAND);
  assert.strictEqual(budget.body.ceiling, BAND, 'the budget route withdrew a settled number as people left');
  assert.strictEqual(budget.body.isReady, true, 'and isReady moved with the departures');
  assert.strictEqual(ghost.status, 200, ghost.text);
  assert.strictEqual(ghost.body.estimatedShare, BAND, 'the ghost commit disagreed with the budget route');
  for (const res of [list, detail, updated, budget, ghost]) assertNoRawMin(res, 'a read after the submitters left');
});

test('a NULL cached ceiling stays null rather than becoming a band', async () => {
  flock.budget_ceiling = null;
  const detail = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
  const list = await call('GET', '/api/flocks', 1);
  assertQueriesUnderstood();
  assert.strictEqual(detail.body.flock.budget_ceiling, null);
  assert.strictEqual(list.body.flocks.find((f) => f.id === FLOCK_ID).budget_ceiling, null);

  const ghost = await call('POST', `/api/billing/${FLOCK_ID}/ghost-commit`, 1);
  assert.strictEqual(ghost.status, 400, 'a null ceiling must not produce an estimated share');
});

test('the rule holds across the bands, not just at $47.13', async () => {
  for (const raw of ['0.40', '1.99', '4.99', '5.00', '12.75', '49.99', '50.00', '99.99', '9999.99']) {
    reset();
    flock.budget_ceiling = raw;
    const want = bandCeiling(raw);

    const detail = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
    const list = await call('GET', '/api/flocks', 1);
    const ghost = await call('POST', `/api/billing/${FLOCK_ID}/ghost-commit`, 1);
    assertQueriesUnderstood();

    assert.strictEqual(detail.body.flock.budget_ceiling, want, `detail route at ${raw}`);
    assert.strictEqual(list.body.flocks.find((f) => f.id === FLOCK_ID).budget_ceiling, want, `list route at ${raw}`);
    assert.strictEqual(ghost.body.estimatedShare, want, `ghost commit at ${raw}`);
    assert.ok(want <= Number(raw), `bandCeiling rounded UP at ${raw}`);
  }
});


test('flocks.js and billing.js import the ceiling rules rather than reimplementing them', () => {
  // Source-level, because the behavioural tests above would pass just as happily against
  // a duplicate.
  const fs = require('node:fs');
  const path = require('node:path');
  for (const file of ['flocks.js', 'billing.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'routes', file), 'utf8');
    assert.ok(
      /require\('\.\/budget'\)/.test(src),
      `routes/${file} no longer imports the ceiling rules from the route that owns them`
    );
    assert.ok(
      /settledCeiling/.test(src),
      `routes/${file} publishes the cached ceiling without the settle gate`
    );
    assert.ok(
      !/CEILING_BANDS|SUB_DOLLAR_CEILING|function bandCeiling|function settledCeiling/.test(src),
      `routes/${file} has grown its own copy of a ceiling rule`
    );
  }

  const flocksSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'flocks.js'), 'utf8');
  const cases = flocksSrc.match(/CASE WHEN[\s\S]*?AS budget_ceiling/g) || [];
  assert.strictEqual(cases.length, 2, 'expected the list and detail budget_ceiling CASEs');
  for (const c of cases) {
    assert.match(c, /f\.budget_locked/, 'a budget_ceiling CASE publishes a ceiling from an open budget');
    assert.match(c, />= 3/, 'a budget_ceiling CASE dropped the three-amount support gate');
  }
});

// The same five readers, because the same mistake is available to all of them: serving a
// live column that happens to be sitting there.

test('an OPEN budget publishes no ceiling on any of the five readers', async () => {
  // Everything a reveal needs exists except the settle: three shared amounts,
  // and a cached column holding a number. Every door answers nothing.
  flock.budget_locked = false;
  flock.budget_ceiling = '60.00';

  const list = await call('GET', '/api/flocks', 1);
  const detail = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
  const updated = await call('PUT', `/api/flocks/${FLOCK_ID}`, 1, { venue_name: 'The Fig' });
  const budget = await call('GET', `/api/budget/${FLOCK_ID}`, 1);
  assertQueriesUnderstood();

  assert.strictEqual(list.body.flocks.find((f) => f.id === FLOCK_ID).budget_ceiling, null);
  assert.strictEqual(detail.body.flock.budget_ceiling, null);
  assert.strictEqual(updated.body.flock.budget_ceiling, null);
  assert.strictEqual(budget.body.ceiling, null);
  assert.strictEqual(budget.body.isReady, true,
    'isReady still says the group CAN settle, which is what the lock button is gated on');

  const ghost = await call('POST', `/api/billing/${FLOCK_ID}/ghost-commit`, 1);
  assert.strictEqual(ghost.status, 400, ghost.text);
  assert.strictEqual(shares.length, 0, 'a ghost commit wrote a share from an unpublished ceiling');
  for (const res of [list, detail, updated, budget, ghost]) {
    assert.ok(!res.text.includes('60'), `an open budget put its running minimum on the wire: ${res.text}`);
  }
});

test('a polling client cannot difference the five readers either, because the number does not move', async () => {
  // The read-path form of the attack: poll while the flock answers. The only
  // transition any reader can show is "nothing" to "the number".
  flock.budget_locked = false;
  flock.budget_ceiling = '60.00';
  const observed = [];
  const pollAll = async () => {
    const list = await call('GET', '/api/flocks', 1);
    const detail = await call('GET', `/api/flocks/${FLOCK_ID}`, 1);
    const budget = await call('GET', `/api/budget/${FLOCK_ID}`, 1);
    observed.push(
      list.body.flocks.find((f) => f.id === FLOCK_ID).budget_ceiling,
      detail.body.flock.budget_ceiling,
      budget.body.ceiling,
    );
  };

  await pollAll();                       // three amounts in, still open
  flock.budget_ceiling = '52.00';        // a fourth, lower amount arrives
  await pollAll();
  flock.budget_ceiling = '47.13';        // and a fifth, lower again
  await pollAll();
  // The last member answers, the budget settles, and THAT is the publication.
  flock.budget_locked = true;
  await pollAll();
  assertQueriesUnderstood();

  const distinct = [...new Set(observed.filter((v) => v !== null))];
  assert.deepStrictEqual(distinct, [BAND],
    `a poller saw more than one number: ${JSON.stringify(observed)}`);
  assert.deepStrictEqual(observed.slice(0, 9), [null, null, null, null, null, null, null, null, null],
    'a reader published a number while the budget was still open');
});
