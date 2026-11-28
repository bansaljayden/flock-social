'use strict';
// Run: node --test __tests__/moneyHub.test.js  (from backend/)
//
// THE OWNER'S MONEY HUB AND THE EXPENSE LIST.
//
// What is pinned here, and why each one matters:
//
//   1. The gate. Every new route answers a non-admin with 403 before a query,
//      a Stripe call or a RevenueCat call. (adminEvidence.test.js sweeps the
//      whole router too; this names the money routes and the vendor calls.)
//   2. Honest absence. With no Stripe key and no RevenueCat key the revenue
//      blocks say "not_connected" and carry no numbers, net revenue is null
//      rather than $0, and the cost half still stands.
//   3. Real numbers. Against a fake Stripe and a fake RevenueCat: counts by
//      plan, a 100% off code reading as free rather than as revenue, MRR,
//      what was collected this month less refunds, disputes and fees, the
//      App Store split from each Pro account's own record, promotion code
//      redemptions, and every price beside what the code states.
//   4. A failure names itself without echoing the key, and the vendor reads
//      are cached so a reload does not reach Stripe again.
//   5. The expense routes: validation (shape first), the upsert on import,
//      one transaction, and "Row 3:" in the error a paste gets back.
//   6. The cost arithmetic: a row that stands in for a code line counts once,
//      a lookalike is flagged, yearly bills are spread, one-time bills land
//      only in their own month.
//   7. Every price services/statedPrices.js lists is where it says, at the
//      amount it says.
//   8. Crowd data: with no BestTime key the block says not connected and asks
//      nothing; with one it reads the key endpoint once per hold, carries the
//      counters under BestTime's names and never either key; a failure is a
//      reason in our words with no numbers; the plan terms beside it are the
//      code's, labelled as stated.
//   9. The model: the loaded version (or the artifact on disk, labelled not
//      loaded), within one crowd band from the database with its sample and
//      window, the goal and the gap, the share withheld under the minimum,
//      and the check held for an hour.
//  10. The operator's own steps: each check the server can make reads to do
//      or done from the variable or table behind it, the database step
//      follows the host the pool really dials and carries its fix, one
//      SELECT 1 is timed and held like a vendor read and fails into words,
//      the steps the server cannot see carry no state, and no variable's
//      value (a key, the host, the user, the password) reaches the payload
//      or a log line.
//
// Stripe is a fake installed in the require cache before the billing service
// loads it, RevenueCat and BestTime are a fake global fetch, the predictor's
// coverage read is stubbed on its module, and Postgres is a scripted fake.
// Nothing leaves the process.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'money-hub-test-secret';

// The clock is pinned (helpers/pinnedClock.js) to noon UTC on 2026-10-07, a
// day the dated bills below were written around, before anything below loads.
// Two things read it. utils/placesBudget.js keys its count on the UTC date and
// GET /costs prices the day from it, so from the real clock a test that
// charged before 00:00 UTC and priced after it read the new day's zero. And
// MONTH is today in the hub's zone: the upcoming-bill tests count a monthly
// bill's charges inside 90 days, which is three from October but four when
// the window holds a short February, so from the real clock they failed every
// day from November 30 to February 28.
const { pinClock } = require('./helpers/pinnedClock');
const pinnedClock = pinClock(Date.UTC(2026, 9, 7, 12, 0, 0));
test.after(() => pinnedClock.restore());

// Fake, and assembled at runtime so nothing here looks like a real key.
const STRIPE_KEY = ['sk', 'test', `moneyhub${'0'.repeat(20)}`].join('_');
const RC_KEY = 'rc_secret_moneyhub_fake_key_000';
const RC_V2_KEY = 'rc_v2_secret_moneyhub_fake_000';
const BT_KEY = ['pri', 'feedface'.repeat(4)].join('_');
const BT_PUBLIC_KEY = ['pub', 'decafbad'.repeat(4)].join('_');
// Railway's reconciled figure in the cost model, in cents. Read from there so
// recording a new estimate is one edit in services/costModel.js; the value
// itself is pinned in costModel.test.js.
const railwayCodeCents = () => Math.round(
  require('../services/costModel').RECONCILED.lines.find((l) => l.id === 'railway').usdPerMonth * 100
);

// ---- the fake Stripe -------------------------------------------------------
const stripeCalls = [];
let stripeState;
let stripeFailure = null;
function resetStripeState() {
  stripeState = {
    subscriptions: { active: [], trialing: [], past_due: [], unpaid: [] },
    balance: [],
    // true: every balance page says there is another, so the read runs out of
    // pages the way it would on a month with more entries than it reads.
    balanceEndless: false,
    invoices: [],
    disputes: [],
    // When set, the dispute list answers these pages in turn.
    disputePages: null,
    promotionCodes: [],
    prices: [],
    retrievable: {},
    coupons: {},
    params: { balance: [], invoices: [], disputes: [] },
  };
  stripeCalls.length = 0;
  stripeFailure = null;
}
resetStripeState();
const call = (name, fn) => async (...args) => {
  stripeCalls.push(name);
  if (stripeFailure) throw stripeFailure;
  return fn(...args);
};
function FakeStripe() {
  return {
    subscriptions: { list: call('subscriptions.list', async (p) => ({ data: stripeState.subscriptions[p.status] || [], has_more: false })) },
    balanceTransactions: {
      list: call('balanceTransactions.list', async (p) => {
        stripeState.params.balance.push(p);
        return { data: stripeState.balance, has_more: stripeState.balanceEndless };
      }),
    },
    // Honours `created`, as Stripe does, so a window too narrow to reach an
    // invoice really does miss it here.
    invoices: {
      list: call('invoices.list', async (p) => {
        stripeState.params.invoices.push(p);
        if (stripeState.invoicesFail) throw Object.assign(new Error('invoices unavailable'), { type: 'StripeAPIError', statusCode: 500 });
        const gte = p && p.created && p.created.gte;
        const data = stripeState.invoices.filter((inv) => !Number.isFinite(gte) || !Number.isFinite(inv.created) || inv.created >= gte);
        return { data, has_more: false };
      }),
    },
    disputes: {
      list: call('disputes.list', async (p) => {
        stripeState.params.disputes.push(p);
        if (!stripeState.disputePages) return { data: stripeState.disputes, has_more: false };
        const page = p && p.starting_after
          ? stripeState.disputePages.findIndex((pg) => pg.length && pg[pg.length - 1].id === p.starting_after) + 1
          : 0;
        return { data: stripeState.disputePages[page] || [], has_more: page < stripeState.disputePages.length - 1 };
      }),
    },
    promotionCodes: { list: call('promotionCodes.list', async () => ({ data: stripeState.promotionCodes, has_more: false })) },
    prices: {
      list: call('prices.list', async () => {
        if (stripeState.pricesFail) throw Object.assign(new Error('prices unavailable'), { type: 'StripeAPIError', statusCode: 500 });
        return { data: stripeState.prices, has_more: false };
      }),
      retrieve: call('prices.retrieve', async (id) => {
        if (stripeState.retrievable[id]) return stripeState.retrievable[id];
        const err = new Error('No such price');
        err.statusCode = 404;
        err.code = 'resource_missing';
        throw err;
      }),
    },
    coupons: { retrieve: call('coupons.retrieve', async (id) => stripeState.coupons[id] || null) },
  };
}
require.cache[require.resolve('stripe')] = { id: require.resolve('stripe'), filename: require.resolve('stripe'), loaded: true, exports: FakeStripe };

// ---- the fake RevenueCat -----------------------------------------------------
const rcCalls = [];
let rc;
function resetRc() {
  rc = { v2: 'refuse', productsRefused: false, failIds: new Set(), subscribers: {}, projects: [], metrics: [], revenue: null, products: [], offerings: [], packages: [] };
  rcCalls.length = 0;
}
resetRc();

// ---- the fake BestTime -------------------------------------------------------
// Every besttime.app URL is answered here, whatever the test, so no run of this
// suite can reach the real key endpoint even with a real key in the shell.
const btCalls = [];
let bt;
function resetBt() {
  bt = {
    // 'ok' answers `body`; 'status' answers `status` with `body`; 'throw'
    // rejects the way a failed fetch does; 'text' answers 200 with no JSON.
    mode: 'ok',
    status: 200,
    body: {
      api_key_private: BT_KEY,
      api_key_public: BT_PUBLIC_KEY,
      status: 'OK',
      active: true,
      valid: true,
      credits_forecast: 1,
      credits_query: 1,
      restricted_website_public: 'https://example.invalid',
      restricted_website_private: '',
    },
    error: null,
  };
  btCalls.length = 0;
}
resetBt();

const realFetch = global.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
// MapTiler's service API, as services/maptilerUsage.js asks it. `body` is the
// JSON timeline it answers with; `status` a refusal.
const MT_TOKEN = ['mt', 'service', 'moneyhub', 'fixture', '000'].join('_');
const mtCalls = [];
const mt = { status: 200, body: null };
function resetMt() {
  mt.status = 200;
  mt.body = { since: '2026-09-07', until: '2026-10-06', datasets: [], legend: [] };
  mtCalls.length = 0;
}
resetMt();
// Resend's usage API, as services/resendUsage.js asks it. `body` is the JSON
// it answers with; `status` a refusal.
const RS_KEY = ['re', 'moneyhub', 'fixture', 'resend', '000'].join('_');
const rsCalls = [];
const rs = { status: 200, body: null };
function rsUsage({ daily = 0, monthly = 0 } = {}) {
  return {
    object: 'usage',
    emails: {
      daily: { used: daily, limit: 100, sent: daily, received: 0, resets_at: '2026-10-08T23:59:59.999Z' },
      monthly: { used: monthly, limit: 3000, sent: monthly, received: 0, resets_at: '2026-10-28T08:20:02.910Z' },
    },
    contacts: {},
  };
}
function resetRs() {
  rs.status = 200;
  rs.body = rsUsage();
  rsCalls.length = 0;
}
resetRs();
global.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://api.resend.com/')) {
    rsCalls.push({ url: u, auth: init && init.headers && init.headers.Authorization });
    if (rs.status !== 200) return json({ message: 'nope' }, rs.status);
    return json(rs.body);
  }
  if (u.startsWith('https://service.maptiler.com/')) {
    mtCalls.push({ url: u, auth: init && init.headers && init.headers.Authorization });
    if (mt.status !== 200) return json({ detail: 'nope' }, mt.status);
    return json(mt.body);
  }
  if (u.startsWith('https://besttime.app/')) {
    btCalls.push({ url: u, method: init && init.method });
    if (bt.mode === 'throw') throw bt.error;
    if (bt.mode === 'text') return new Response('<html>maintenance</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    return json(bt.body, bt.mode === 'status' ? bt.status : 200);
  }
  if (!u.startsWith('https://api.revenuecat.com/')) return realFetch(url, init);
  rcCalls.push(u);
  const auth = init && init.headers && init.headers.Authorization;
  // RevenueCat keeps its two APIs' keys apart: v1 routes take the v1 key, and
  // API v2 answers a v1 key with 403, the refusal production showed.
  if (u.includes('/v1/') && auth !== `Bearer ${RC_KEY}`) return json({ message: 'bad key' }, 401);
  if (u.includes('/v2/') && auth === `Bearer ${RC_KEY}`) return json({ message: 'v1 key' }, 403);
  if (u.includes('/v2/') && auth !== `Bearer ${RC_V2_KEY}`) return json({ message: 'bad key' }, 401);
  if (u.includes('/v1/subscribers/')) {
    const id = decodeURIComponent(u.split('/v1/subscribers/')[1]);
    if (rc.failIds.has(id)) return json({ message: 'upstream' }, 500);
    return json(rc.subscribers[id] || { subscriber: { subscriptions: {} } });
  }
  if (u.includes('/v2/')) {
    if (rc.v2 === 'refuse') return json({ message: 'forbidden' }, 403);
    if (/\/v2\/projects\?/.test(u)) return json({ items: rc.projects });
    if (u.includes('/metrics/overview')) return json({ object: 'overview_metrics', metrics: rc.metrics, currency: 'USD' });
    if (u.includes('/metrics/revenue')) return rc.revenue === null ? json({}, 404) : json({ value: rc.revenue });
    if (u.includes('/products')) return rc.productsRefused ? json({ message: 'forbidden' }, 403) : json({ items: rc.products });
    if (/\/offerings\/[^/]+\/packages/.test(u)) return json({ items: rc.packages });
    if (u.includes('/offerings')) return json({ items: rc.offerings });
  }
  return json({}, 404);
};

// ---- the scripted Postgres ---------------------------------------------------
const pool = require('../config/database');
let handlers = [];
let log = [];
function dispatch(sql, params) {
  const text = String(sql).replace(/\s+/g, ' ').trim();
  log.push({ sql: text, params });
  for (const [re, fn] of handlers) {
    if (re.test(text)) {
      const out = fn(params || [], text);
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${text.slice(0, 160)}`));
}
pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
      log.push({ sql: String(sql).trim(), params: null });
      return Promise.resolve({ rows: [] });
    }
    return dispatch(sql, params);
  },
  release: () => {},
});

// The photo ledger is its own module with its own SQL. Stubbed on the module
// object, which is how moneyHub reads it.
const photoStore = require('../services/photoStore');
photoStore.photoSpendStatus = async () => ({ monthUsed: 12, monthUsd: 0, dayUsed: 1, limits: {} });

// The predictor's coverage read, stubbed on its module the same way: the hub
// asks it which model is loaded, and no test here loads the 11 MB artifact.
const mlPredictor = require('../services/mlPredictor');
const LOADED_MODEL = { modelVersion: '2.6.0-starling', modelLoaded: true };
let modelCoverage = LOADED_MODEL;
mlPredictor.predictionCoverage = () => ({ total: 0, ml: 0, ruleEngine: 0, modelShare: null, byMethod: {}, inMemory: true, ...modelCoverage });

// ---- the app -----------------------------------------------------------------
const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 9, role: 'admin' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };
const adminRouter = require('../routes/admin');
const moneyHub = require('../services/moneyHub');
const billing = require('../services/proBilling');
const { STATED_PRICES } = require('../services/statedPrices');
// The in-memory Places ledger GET /costs reads, charged directly by the one
// test that needs calls on it.
const placesBudget = require('../utils/placesBudget');

const app = express();
app.use(express.json());
app.use('/api/admin', adminRouter);
const server = http.createServer(app);
let base;
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  global.fetch = realFetch;
}));

async function req(method, p, body) {
  const res = await realFetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: parsed, text };
}

const ENV_KEYS = [
  'STRIPE_SECRET_KEY', 'REVENUECAT_SECRET_API_KEY', 'STRIPE_PRICE_PRO_MONTHLY', 'STRIPE_PRICE_PRO_YEARLY',
  'STRIPE_PRICE_ROOST_MONTHLY', 'STRIPE_PRICE_ROOST_YEARLY', 'STRIPE_PRICE_ROOST_FOUNDING',
  'STRIPE_PRICE_ROOST_LEGACY', 'PAYWALL_ENABLED', 'VENUE_BILLING_ENABLED', 'REVENUECAT_PROJECT_ID',
  'REVENUECAT_V2_SECRET_API_KEY',
  'BESTTIME_API_KEY',
  // The operator's steps (section 10) read these. The pool itself never sees
  // them change: it is scripted below and was built before any test ran.
  'REVENUECAT_WEBHOOK_SECRET', 'SENTRY_DSN', 'STRIPE_WEBHOOK_SECRET', 'RESEND_WEBHOOK_SECRET',
  'MAPTILER_SERVICE_TOKEN', 'RESEND_API_KEY',
  'DATABASE_URL', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE',
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
test.after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const MONTH = moneyHub.monthOf(moneyHub.ymdIn(moneyHub.HUB_TZ));
const IN_MONTH_SEC = MONTH.startUnix + 3600;
const FUTURE_ISO = new Date(Date.now() + 20 * 86400000).toISOString();
const THIS_MONTH_ISO = new Date(IN_MONTH_SEC * 1000 + 60000).toISOString();

let expenseRows = [];
function dbRow(x) {
  return {
    id: x.id,
    vendor: x.vendor,
    product: x.product || null,
    category: x.category || null,
    kind: x.kind,
    amount_cents: x.amount_cents,
    currency: x.currency || 'USD',
    cadence: x.cadence,
    last_charged_on: x.last_charged_on || null,
    renews_on: x.renews_on || null,
    active: x.active !== false,
    verified: x.verified === true,
    note: x.note || null,
    replaces_line: x.replaces_line || null,
    is_credit: x.is_credit === true,
    ends_on: x.ends_on || null,
    updated_at: new Date('2026-09-20T12:00:00Z'),
  };
}

// The served-forecast check's one row, as Postgres answers it: six counts and
// the model versions seen. The default is a quiet month with nothing paired.
const QUIET_ACCURACY = { served: 0, matched: 0, days: 0, within_one_band: 0, exact_band: 0, from_curve: 0, versions: [] };

// The five people statements' rows, as Postgres answers them. The default is a
// quiet fortnight: nobody new, nobody active, no plans.
const QUIET_PEOPLE = {
  byDay: [],
  weeks: { last_7: 0, prior_7: 0 },
  activation: { cohort: 0, activated: 0 },
  active: { last_7: 0, prior_7: 0 },
  plans: { made_last_7: 0, made_prior_7: 0, passed_last_7: 0, confirmed_last_7: 0, guests_last_7: 0, guests_prior_7: 0 },
};
const one = (row) => ({ rows: [row], rowCount: 1 });
function peopleHandlers(people = QUIET_PEOPLE) {
  const answer = (fn) => () => (people instanceof Error ? Promise.reject(people) : fn());
  return [
    [/AS day, COUNT\(\*\)::int AS n FROM users u/, answer(() => ({ rows: people.byDay, rowCount: people.byDay.length }))],
    [/AS prior_7 FROM users u WHERE/, answer(() => one(people.weeks))],
    [/AS cohort/, answer(() => one(people.activation))],
    [/^WITH acts AS/, answer(() => one(people.active))],
    [/^WITH plans AS/, answer(() => one(people.plans))],
  ];
}

// Everything the hub asks Postgres, answered with a quiet but real database.
function hubHandlers({ collectorMinutesAgo = 20, premiumIds = [5, 7, 14], accuracy = QUIET_ACCURACY, people = QUIET_PEOPLE, coverage = [] } = {}) {
  return [
    // The people statements name users, flocks and served_predictions, which
    // the patterns below look for, so they are answered first.
    ...peopleHandlers(people),
    // What answered each serve this week: one row per method, as Postgres
    // groups them. The default is a week nobody was served a forecast.
    [/AS method, COUNT\(\*\)::int AS served/, () => (coverage instanceof Error ? Promise.reject(coverage) : { rows: coverage, rowCount: coverage.length })],
    // First, because its WITH clause names no table the other patterns look for,
    // and a check that fell through to "unscripted" would read as an error.
    [/FROM served_predictions sp/, () => (accuracy instanceof Error ? Promise.reject(accuracy) : { rows: [accuracy], rowCount: 1 })],
    [/FROM business_expenses/, () => ({ rows: expenseRows.map(dbRow), rowCount: expenseRows.length })],
    [/FROM cost_reconciled/, () => ({ rows: [], rowCount: 0 })],
    [/SELECT id FROM users WHERE is_premium = true/, () => ({ rows: premiumIds.map((id) => ({ id })), rowCount: premiumIds.length })],
    [/SELECT COUNT\(\*\)::int AS n FROM users WHERE is_premium = true/, () => ({ rows: [{ n: premiumIds.length }], rowCount: 1 })],
    [/FROM venue_subscriptions/, () => ({ rows: [{ n: 0 }], rowCount: 1 })],
    [/ORDER BY collected_at DESC/, () => (collectorMinutesAgo === null
      ? { rows: [], rowCount: 0 }
      : { rows: [{ collected_at: new Date(Date.now() - collectorMinutesAgo * 60000) }], rowCount: 1 })],
    [/COUNT\(DISTINCT date_trunc/, () => ({ rows: [{ n: 3000, hours: 24 }], rowCount: 1 })],
    [/FROM ops_alert_ledger/, () => ({ rows: [{ last: null }], rowCount: 1 })],
    // The round trip the operator's database step times.
    [/^SELECT 1$/, () => ({ rows: [{ '?column?': 1 }], rowCount: 1 })],
  ];
}

function clearVendors() {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.REVENUECAT_SECRET_API_KEY;
  delete process.env.REVENUECAT_V2_SECRET_API_KEY;
  delete process.env.REVENUECAT_PROJECT_ID;
  delete process.env.BESTTIME_API_KEY;
  delete process.env.REVENUECAT_WEBHOOK_SECRET;
  delete process.env.SENTRY_DSN;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.RESEND_WEBHOOK_SECRET;
  delete process.env.MAPTILER_SERVICE_TOKEN;
  delete process.env.RESEND_API_KEY;
  for (const k of ['DATABASE_URL', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE']) delete process.env[k];
  for (const k of ENV_KEYS.filter((x) => x.startsWith('STRIPE_PRICE_'))) delete process.env[k];
}

test.beforeEach(() => {
  handlers = [];
  log = [];
  expenseRows = [];
  CURRENT_USER = { id: 9, role: 'admin' };
  resetStripeState();
  resetRc();
  resetBt();
  resetMt();
  resetRs();
  modelCoverage = LOADED_MODEL;
  clearVendors();
  moneyHub.__test.resetCache();
  billing.__test.resetStripe();
});

// A Stripe account with one paying Pro subscriber, one on a 100% off code, one
// yearly trial and one Roost venue on the yearly plan.
function seedStripe() {
  process.env.STRIPE_SECRET_KEY = STRIPE_KEY;
  process.env.STRIPE_PRICE_PRO_MONTHLY = 'price_pro_m';
  process.env.STRIPE_PRICE_PRO_YEARLY = 'price_pro_y';
  process.env.STRIPE_PRICE_ROOST_MONTHLY = 'price_roost_m';
  process.env.STRIPE_PRICE_ROOST_YEARLY = 'price_roost_y';
  const price = (id, amount, interval) => ({ id, unit_amount: amount, currency: 'usd', recurring: { interval, interval_count: 1 } });
  stripeState.subscriptions.active = [
    { id: 'sub_paid', status: 'active', items: { data: [{ price: price('price_pro_m', 399, 'month'), quantity: 1 }] }, metadata: { app_user_id: '5' }, discounts: [] },
    {
      id: 'sub_code', status: 'active', items: { data: [{ price: price('price_pro_m', 399, 'month'), quantity: 1 }] }, metadata: { app_user_id: '14' },
      discounts: [{ id: 'di_1', source: { coupon: 'cpn_friends', type: 'coupon' }, end: null }],
    },
    { id: 'sub_venue', status: 'active', items: { data: [{ price: price('price_roost_y', 99000, 'year'), quantity: 1 }] }, metadata: { kind: 'venue', flock_venue_user_id: '3' }, discounts: [] },
  ];
  stripeState.subscriptions.trialing = [
    { id: 'sub_trial', status: 'trialing', items: { data: [{ price: price('price_pro_y', 2999, 'year'), quantity: 1 }] }, metadata: { app_user_id: '7' }, discounts: [] },
  ];
  stripeState.coupons.cpn_friends = { id: 'cpn_friends', percent_off: 100, duration: 'forever' };
  stripeState.balance = [
    { id: 'txn_1', reporting_category: 'charge', amount: 399, fee: 44, net: 355, currency: 'usd' },
    { id: 'txn_2', reporting_category: 'charge', amount: 99000, fee: 2901, net: 96099, currency: 'usd' },
    { id: 'txn_3', reporting_category: 'refund', amount: -399, fee: 0, net: -399, currency: 'usd' },
    { id: 'txn_4', reporting_category: 'dispute', amount: -399, fee: 1500, net: -1899, currency: 'usd' },
    { id: 'txn_5', reporting_category: 'fee', amount: -28, fee: 0, net: -28, currency: 'usd' },
    { id: 'txn_6', reporting_category: 'payout', amount: -50000, fee: 0, net: -50000, currency: 'usd' },
  ];
  stripeState.invoices = [
    { id: 'in_1', status: 'paid', amount_paid: 399, currency: 'usd', created: IN_MONTH_SEC, status_transitions: { paid_at: IN_MONTH_SEC }, parent: { subscription_details: { metadata: { app_user_id: '5' } } } },
    { id: 'in_2', status: 'paid', amount_paid: 0, currency: 'usd', created: IN_MONTH_SEC, status_transitions: { paid_at: IN_MONTH_SEC }, parent: { subscription_details: { metadata: { app_user_id: '14' } } } },
    { id: 'in_3', status: 'paid', amount_paid: 99000, currency: 'usd', created: IN_MONTH_SEC, status_transitions: { paid_at: IN_MONTH_SEC }, parent: { subscription_details: { metadata: { kind: 'venue' } } } },
    { id: 'in_old', status: 'paid', amount_paid: 5000, currency: 'usd', created: MONTH.startUnix - 3 * 86400, status_transitions: { paid_at: MONTH.startUnix - 86400 }, parent: null },
  ];
  stripeState.disputes = [{ id: 'dp_1', status: 'needs_response', amount: 399, currency: 'usd' }, { id: 'dp_2', status: 'won', amount: 100, currency: 'usd' }];
  stripeState.promotionCodes = [{ id: 'promo_1', code: 'FLOCKFRIENDS', active: true, times_redeemed: 3, max_redemptions: null, promotion: { coupon: 'cpn_friends', type: 'coupon' } }];
  stripeState.prices = [
    { ...price('price_pro_m', 399, 'month'), active: true, product: { name: 'Flock Pro' } },
    { ...price('price_pro_y', 2999, 'year'), active: true, product: { name: 'Flock Pro' } },
    { ...price('price_roost_m', 10900, 'month'), active: true, product: { name: 'Roost' } },
    { ...price('price_roost_y', 99000, 'year'), active: true, product: { name: 'Roost' } },
    { ...price('price_old', 499, 'month'), active: true, product: { name: 'Flock Pro' } },
  ];
}

// RevenueCat: account 5 bought monthly Pro in the App Store this month,
// account 14 is the web subscriber, account 7 is a sandbox tester.
function seedRevenueCat({ v2 = 'refuse' } = {}) {
  process.env.REVENUECAT_SECRET_API_KEY = RC_KEY;
  if (v2 === 'unset') delete process.env.REVENUECAT_V2_SECRET_API_KEY;
  else process.env.REVENUECAT_V2_SECRET_API_KEY = RC_V2_KEY;
  rc.v2 = v2;
  rc.subscribers = {
    5: { subscriber: { subscriptions: { flock_pro_monthly: { store: 'app_store', is_sandbox: false, period_type: 'normal', purchase_date: THIS_MONTH_ISO, expires_date: FUTURE_ISO, price: { amount: 3.99, currency: 'USD' } } } } },
    14: { subscriber: { subscriptions: { prod_web: { store: 'stripe', is_sandbox: false, period_type: 'normal', purchase_date: THIS_MONTH_ISO, expires_date: FUTURE_ISO } } } },
    7: { subscriber: { subscriptions: { flock_pro_yearly: { store: 'app_store', is_sandbox: true, period_type: 'normal', purchase_date: THIS_MONTH_ISO, expires_date: FUTURE_ISO } } } },
  };
  rc.projects = [{ id: 'proj1', name: 'Flock' }];
  rc.metrics = [
    { object: 'overview_metric', id: 'active_subscriptions', name: 'Active Subscriptions', value: 3, unit: '#', period: 'P0D' },
    { object: 'overview_metric', id: 'mrr', name: 'MRR', value: 7.98, unit: '$', period: 'P0D' },
  ];
  rc.revenue = 3.99;
  rc.products = [
    { id: 'prodA', store_identifier: 'flock_pro_monthly', app: { type: 'app_store' }, subscription: { duration: 'P1M' } },
    { id: 'prodB', store_identifier: 'flock_pro_yearly', app: { type: 'app_store' }, subscription: { duration: 'P1M' } },
  ];
  rc.offerings = [{ id: 'ofrng1', lookup_key: 'default', is_current: true }];
  rc.packages = [
    { lookup_key: '$rc_monthly', products: { items: [{ product_id: 'prodA' }] } },
    { lookup_key: '$rc_annual', products: { items: [{ product_id: 'prodB' }] } },
  ];
}

// ===========================================================================
// 1. THE GATE
// ===========================================================================

test('every money and expense route refuses a non-admin before a query or a vendor call', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'ok' });
  process.env.BESTTIME_API_KEY = BT_KEY;
  const routes = [
    ['GET', '/api/admin/money'],
    ['GET', '/api/admin/expenses'],
    ['POST', '/api/admin/expenses', { vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1 }],
    ['PUT', '/api/admin/expenses/1', { vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1 }],
    ['DELETE', '/api/admin/expenses/1'],
    ['POST', '/api/admin/expenses/import', { expenses: [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1 }] }],
  ];
  for (const role of ['user', 'venue_owner', undefined, 'ADMIN']) {
    for (const [method, p, body] of routes) {
      CURRENT_USER = { id: 42, role };
      log = [];
      stripeCalls.length = 0;
      rcCalls.length = 0;
      btCalls.length = 0;
      const r = await req(method, p, body);
      assert.strictEqual(r.status, 403, `${method} ${p} answered ${r.status} for role ${String(role)}`);
      assert.deepStrictEqual(log, [], `${method} ${p} touched the database first`);
      assert.deepStrictEqual(stripeCalls, [], `${method} ${p} called Stripe first`);
      assert.deepStrictEqual(rcCalls, [], `${method} ${p} called RevenueCat first`);
      assert.deepStrictEqual(btCalls, [], `${method} ${p} called BestTime first`);
    }
  }
});

// ===========================================================================
// 2. HONEST ABSENCE
// ===========================================================================

test('with no keys, revenue says not connected and carries no numbers, and costs still stand', async () => {
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const h = r.body;
  assert.strictEqual(h.revenue.stripe.status, 'not_connected');
  assert.match(h.revenue.stripe.reason, /STRIPE_SECRET_KEY/);
  assert.strictEqual(h.revenue.stripe.subscriptions, undefined, 'an unread source must not carry a subscription count');
  assert.strictEqual(h.revenue.revenuecat.status, 'not_connected');
  assert.match(h.revenue.revenuecat.reason, /REVENUECAT_SECRET_API_KEY/);
  assert.strictEqual(h.net.revenueThisMonthCents, null, 'unread revenue is null, never $0');
  assert.strictEqual(h.net.netThisMonthCents, null);
  assert.ok(h.net.revenueMissing.includes('stripe'));
  assert.ok(h.costs.totals.perMonthCents > 0, 'the code lines and the reconciled bills still count');
  for (const s of h.pricing.stated) {
    assert.ok(['unchecked', 'unsold'].includes(s.verdict), `${s.id} claimed ${s.verdict} with no Stripe to check against`);
  }
  assert.strictEqual(stripeCalls.length, 0);
  assert.strictEqual(rcCalls.length, 0);
  assert.strictEqual(h.health.backups.recorded, false, 'nothing in the database records a backup, so nothing is invented');
});

test('the database being down leaves the hub standing and says what could not be read', async () => {
  handlers = [[/.*/, () => Promise.reject(new Error('connection terminated'))]];
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.costs.status, 'error');
  assert.strictEqual(r.body.expenses.status, 'error');
  assert.strictEqual(r.body.health.collector.status, 'error');
  assert.strictEqual(r.body.revenue.database.proAccounts, null);
  assert.ok(r.body.costs.totals.perMonthCents > 0, 'the code figures stand in when the list cannot be read');
});

// ===========================================================================
// 3. REAL NUMBERS
// ===========================================================================

test('Stripe subscriptions: counts by plan, a 100% off code is free, MRR is what is actually paid', async () => {
  seedStripe();
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const s = r.body.revenue.stripe;
  assert.strictEqual(s.status, 'ok');
  assert.strictEqual(s.mode, 'test', 'a test key is labelled test, so a test figure is never read as money');
  const pro = s.subscriptions.pro;
  assert.strictEqual(pro.live, 2);
  assert.strictEqual(pro.trialing, 1);
  assert.strictEqual(pro.freeViaCode, 1, 'FLOCKFRIENDS at 100% off is a subscriber, not revenue');
  assert.strictEqual(pro.mrrCents, 399);
  assert.strictEqual(pro.byPlan.monthly.live, 2);
  assert.strictEqual(pro.byPlan.yearly.trialing, 1);
  assert.strictEqual(pro.mrrNetCents, Math.round(399 * (1 - 0.036) - 30), 'net of Stripe card and Billing shares and the fixed fee');
  const roost = s.subscriptions.roost;
  assert.strictEqual(roost.live, 1);
  assert.strictEqual(roost.mrrCents, 8250, 'a yearly plan is recurring revenue at a twelfth a month');
  assert.strictEqual(s.subscriptions.webProAccountCount, 3, 'the paying, the free-code and the trialing account each hold a web subscription');
  assert.strictEqual(s.subscriptions._webProAccounts, undefined, 'account ids stay on the server');
});

test('this month in Stripe: gross, refunds, disputes and fees, with payouts left out', async () => {
  seedStripe();
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const b = r.body.revenue.stripe.balance;
  assert.strictEqual(b.status, 'ok');
  assert.strictEqual(b.grossCents, 99399);
  assert.strictEqual(b.refundsCents, -399);
  assert.strictEqual(b.disputesCents, -399);
  assert.strictEqual(b.feesCents, 44 + 2901 + 1500 + 28, 'card fees, the dispute fee and the separately billed fee');
  assert.strictEqual(b.netCents, 99399 - 399 - 399 - (44 + 2901 + 1500 + 28));
  const inv = r.body.revenue.stripe.invoices.byProduct;
  assert.strictEqual(inv.pro.paidCents, 399);
  assert.strictEqual(inv.pro.zeroInvoices, 1, 'the $0 invoice from the code is counted and named');
  assert.strictEqual(inv.roost.paidCents, 99000);
  assert.strictEqual(inv.other.paidCents, 0, 'last month\'s invoice is not this month\'s money');
  assert.strictEqual(r.body.revenue.stripe.disputes.open, 1);
  assert.strictEqual(r.body.revenue.stripe.disputes.openAmountCents, 399);
  const code = r.body.revenue.stripe.promotionCodes.codes[0];
  assert.strictEqual(code.code, 'FLOCKFRIENDS');
  assert.strictEqual(code.timesRedeemed, 3);
  assert.strictEqual(code.coupon.percentOff, 100);
  assert.strictEqual(code.coupon.duration, 'forever');
});

test('every live price beside every stated one, with each disagreement in words', async () => {
  seedStripe();
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const byId = Object.fromEntries(r.body.pricing.stated.map((s) => [s.id, s]));
  assert.strictEqual(byId['pro-monthly-paywall-doc'].verdict, 'match');
  assert.strictEqual(byId['pro-monthly-projections'].verdict, 'match');
  assert.strictEqual(byId['pro-yearly-paywall-doc'].verdict, 'match');
  assert.strictEqual(byId['roost-yearly-terms'].verdict, 'match');
  assert.strictEqual(byId['roost-yearly-terms-served'].verdict, 'match');
  // The crawler copy of the Terms is its own published place, so a Stripe
  // price that disagrees with it is named there too.
  for (const id of ['roost-monthly-admin', 'roost-monthly-app', 'roost-monthly-terms', 'roost-monthly-terms-served']) {
    assert.strictEqual(byId[id].verdict, 'mismatch', `${id} should disagree with a $109 Stripe price`);
    assert.match(byId[id].words, /Stripe charges \$109/);
    assert.match(byId[id].words, /\$99/);
  }
  assert.strictEqual(byId['roost-founding-env-doc'].verdict, 'unset');
  assert.match(byId['roost-founding-env-doc'].words, /STRIPE_PRICE_ROOST_FOUNDING is not set/);
  // Every other place a price is written down is checked the same way: the
  // crawler summary, the Roost notice email and the two public docs.
  for (const id of ['roost-monthly-llms', 'roost-monthly-notice-email', 'roost-monthly-readme', 'roost-monthly-money-model']) {
    assert.strictEqual(byId[id].verdict, 'mismatch', `${id} should disagree with a $109 Stripe price`);
    assert.match(byId[id].words, /Stripe charges \$109/);
  }
  for (const id of ['roost-yearly-llms', 'roost-yearly-notice-email', 'roost-yearly-readme', 'roost-yearly-money-model',
    'pro-monthly-money-model', 'pro-yearly-money-model']) {
    assert.strictEqual(byId[id].verdict, 'match', id);
  }
  // No row is a price that nothing in Stripe sells. The retired $35 venue plan
  // was the one that was, and it is gone from the app and from this list.
  assert.deepStrictEqual(r.body.pricing.stated.filter((s) => s.verdict === 'unsold').map((s) => s.id), []);
  assert.deepStrictEqual(r.body.pricing.unreferenced.map((p) => p.id), ['price_old'], 'a live price no plan points at is named');
  assert.ok(r.body.pricing.mismatches >= 3);
  assert.match(r.body.pricing.paywallNote, /No Pro price is typed into it/);
});

test('a retired Roost price in STRIPE_PRICE_ROOST_LEGACY counts as Roost and is not named as a stray', async () => {
  seedStripe();
  const retired = { id: 'price_roost_m_old', unit_amount: 7900, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } };
  // Still active in Stripe, so without the legacy list it would read as a
  // price nothing in the app knows about.
  stripeState.prices.push({ ...retired, active: true, product: { name: 'Roost' } });
  stripeState.subscriptions.active.push({
    id: 'sub_venue_old', status: 'active', items: { data: [{ price: retired, quantity: 1 }] }, metadata: { kind: 'venue', flock_venue_user_id: '4' }, discounts: [],
  });
  process.env.STRIPE_PRICE_ROOST_LEGACY = 'price_roost_m_old';
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.revenue.stripe.subscriptions.roost.live, 2, 'the venue still billed on the old price is a Roost subscriber');
  assert.ok(!r.body.pricing.unreferenced.some((p) => p.id === 'price_roost_m_old'), 'a price venues are still billed on is not a stray');
});

test('an archived or unknown configured price is named, not compared as if it were live', async () => {
  seedStripe();
  stripeState.prices = stripeState.prices.filter((p) => p.id !== 'price_pro_y');
  stripeState.retrievable.price_pro_y = { id: 'price_pro_y', unit_amount: 2999, currency: 'usd', recurring: { interval: 'year', interval_count: 1 }, active: false };
  process.env.STRIPE_PRICE_ROOST_FOUNDING = 'price_gone';
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const byId = Object.fromEntries(r.body.pricing.stated.map((s) => [s.id, s]));
  assert.strictEqual(byId['pro-yearly-paywall-doc'].verdict, 'mismatch');
  assert.match(byId['pro-yearly-paywall-doc'].words, /archived/);
  assert.strictEqual(byId['roost-founding-env-doc'].verdict, 'missing');
  assert.match(byId['roost-founding-env-doc'].words, /price_gone/);
});

test('the code disagreeing with itself is flagged even with Stripe switched off', () => {
  const pricing = moneyHub.buildPricing({ stripe: { status: 'not_connected' }, revenuecat: { status: 'not_connected' }, venuePriceUsd: 109 });
  assert.strictEqual(pricing.internal.length, 1);
  assert.match(pricing.internal[0].words, /backend\/routes\/admin\.js says \$109/);
  assert.match(pricing.internal[0].words, /frontend\/src\/App\.js says \$99/);
});

test('RevenueCat: a key without v2 access says so, and the App Store split still comes from each Pro account', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'refuse' });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const rcv = r.body.revenue.revenuecat;
  assert.strictEqual(rcv.status, 'ok');
  assert.strictEqual(rcv.overview.status, 'refused');
  assert.match(rcv.overview.reason, /403/);
  assert.match(rcv.overview.reason, /v2 secret key/);
  const sub = rcv.subscribers;
  assert.strictEqual(sub.status, 'ok');
  assert.strictEqual(sub.checked, 3);
  assert.strictEqual(sub.stores.app_store.live, 1);
  assert.strictEqual(sub.stores.app_store.byPlan.monthly.live, 1);
  assert.strictEqual(sub.stores.app_store.mrrCents, 399);
  assert.strictEqual(sub.stores.app_store.monthChargedCents, 399);
  assert.strictEqual(sub.stores.stripe.live, 1);
  assert.strictEqual(sub.sandbox, 1, 'a sandbox purchase is counted apart and never as money');
  // App Store money this month, after Apple's standard cut, is in the net.
  assert.strictEqual(r.body.net.revenueParts.appStoreNetCents, Math.round(399 * 0.7));
  assert.strictEqual(r.body.net.revenueThisMonthCents, r.body.revenue.stripe.balance.netCents + Math.round(399 * 0.7));
  const app = r.body.pricing.appStore.find((a) => a.productId === 'flock_pro_monthly');
  assert.strictEqual(app.verdict, 'match', 'the last App Store charge matches the stated $3.99');
});

test('RevenueCat: with no v2 key the project figures are not asked for, and each Pro account is still read with the v1 key', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'unset' });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const rcv = r.body.revenue.revenuecat;
  assert.strictEqual(rcv.status, 'ok');
  assert.strictEqual(rcv.overview.status, 'not_connected');
  assert.match(rcv.overview.reason, /REVENUECAT_V2_SECRET_API_KEY is not set/);
  assert.match(rcv.overview.reason, /REVENUECAT_SECRET_API_KEY stays the v1 key/);
  assert.ok(!rcCalls.some((u) => u.includes('/v2/')), 'nothing is sent to API v2 without a v2 key');
  assert.strictEqual(rcv.subscribers.status, 'ok');
  assert.strictEqual(rcv.subscribers.checked, 3);
  assert.strictEqual(r.body.pricing.offering.status, 'not_connected');
  assert.match(r.body.pricing.offering.reason, /REVENUECAT_V2_SECRET_API_KEY/);
});

test('RevenueCat: each API gets its own key, so the v2 figures load and the v1 reads keep the entitlement key', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'ok' });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const rcv = r.body.revenue.revenuecat;
  assert.strictEqual(rcv.overview.status, 'ok');
  assert.strictEqual(rcv.overview.monthRevenueUsd, 3.99);
  assert.strictEqual(rcv.subscribers.status, 'ok');
  assert.ok(rcCalls.some((u) => u.includes('/v2/projects/proj1/metrics/overview')));
  assert.ok(rcCalls.some((u) => u.includes('/v1/subscribers/')));
  assert.ok(!r.text.includes(RC_KEY) && !r.text.includes(RC_V2_KEY), 'neither key reaches the client');
});

test('RevenueCat v2: the overview, this month, and a package pointed at the wrong length', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'ok' });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const o = r.body.revenue.revenuecat.overview;
  assert.strictEqual(o.status, 'ok');
  assert.deepStrictEqual(o.metrics.map((m) => m.id), ['active_subscriptions', 'mrr']);
  assert.strictEqual(o.monthRevenueUsd, 3.99);
  const f = r.body.pricing.offering;
  assert.strictEqual(f.status, 'ok');
  const bad = f.findings.filter((x) => !x.ok);
  assert.strictEqual(bad.length, 1);
  assert.match(bad[0].words, /flock_pro_yearly in \$rc_annual lasts P1M, not P1Y/);
});

test('a key that can read the metrics but not the products says the offering was not checked, not that it is wrong', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'ok' });
  rc.productsRefused = true;
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.body.revenue.revenuecat.overview.status, 'ok', 'the metrics still arrive');
  assert.strictEqual(r.body.pricing.offering.status, 'error');
  assert.match(r.body.pricing.offering.reason, /could not be checked/);
  assert.deepStrictEqual(r.body.pricing.offering.findings, [], 'no package is called wrong on a permission gap');
});

// ===========================================================================
// 4. FAILURE AND CACHE
// ===========================================================================

test('a refused Stripe key is a named error with no numbers and no key in it', async () => {
  seedStripe();
  const err = new Error(`Invalid API Key provided: ${STRIPE_KEY}`);
  err.type = 'StripeAuthenticationError';
  err.statusCode = 401;
  stripeFailure = err;
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.revenue.stripe.status, 'error');
  assert.match(r.body.revenue.stripe.reason, /refused the key \(401\)/);
  assert.strictEqual(r.body.revenue.stripe.subscriptions, undefined);
  assert.ok(!r.text.includes(STRIPE_KEY), 'the key must never reach the client');
  assert.ok(!r.text.includes(RC_KEY));
  assert.ok(!r.text.includes(RC_V2_KEY));
});

test('vendor reads are cached, and a refresh inside a minute does not reach Stripe again', async () => {
  seedStripe();
  handlers = hubHandlers();
  const first = await req('GET', '/api/admin/money');
  assert.strictEqual(first.body.revenue.stripe.cached, false);
  const calls = stripeCalls.length;
  assert.ok(calls > 0);
  const second = await req('GET', '/api/admin/money');
  assert.strictEqual(second.body.revenue.stripe.cached, true);
  const third = await req('GET', '/api/admin/money?refresh=1');
  assert.strictEqual(third.body.revenue.stripe.cached, true, 'a refresh is honoured only once the answer is a minute old');
  assert.strictEqual(stripeCalls.length, calls, 'nothing was asked of Stripe twice');
});

test('the payload carries counts and sums, never an email or an account id list', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'ok' });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.ok(!/@/.test(r.text), 'no email address in the hub');
  assert.ok(!/app_user_id/.test(r.text), 'no subscriber account ids in the hub');
});

// ===========================================================================
// 5. THE EXPENSE ROUTES
// ===========================================================================

function writeHandlers() {
  const inserted = [];
  let nextId = 100;
  return {
    inserted,
    handlers: [
      [/^INSERT INTO business_expenses/, (p) => {
        const row = { id: nextId++, vendor: p[0], product: p[1], category: p[2], kind: p[3], amount_cents: p[4], currency: p[5], cadence: p[6], last_charged_on: p[7], renews_on: p[8], active: p[9], verified: p[10], note: p[11], replaces_line: p[12], is_credit: p[13], ends_on: p[14] };
        inserted.push({ params: p, row });
        return { rows: [dbRow(row)], rowCount: 1 };
      }],
    ],
  };
}

test('POST /expenses validates shape first and stores cents, stamped by the admin', async () => {
  const w = writeHandlers();
  handlers = w.handlers;
  const bad = [
    [{ kind: 'tooling', cadence: 'monthly', amount: 20 }, /vendor is required/],
    [{ vendor: ['Railway'], kind: 'tooling', cadence: 'monthly', amount: 20 }, /vendor is required/],
    [{ vendor: 'X', kind: 'snacks', cadence: 'monthly', amount: 20 }, /kind must be one of/],
    [{ vendor: 'X', kind: 'other', cadence: 'weekly', amount: 20 }, /cadence must be one of/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: '12.345' }, /amount must be/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: -1 }, /amount must be/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amountCents: 1.5 }, /amount must be/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1, lastChargedOn: '2026-02-30' }, /lastChargedOn must be a date/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1, lastChargedOn: '2999-01-01' }, /cannot be in the future/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1, currency: 'dollars' }, /three-letter code/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1, replacesLine: 'constructor' }, /replacesLine must be one of/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1, active: 'maybe' }, /active must be true or false/],
  ];
  for (const [body, re] of bad) {
    const r = await req('POST', '/api/admin/expenses', body);
    assert.strictEqual(r.status, 400, `expected 400 for ${JSON.stringify(body)}: ${r.text}`);
    assert.match(r.body.error, re);
  }
  assert.strictEqual(w.inserted.length, 0, 'nothing invalid was written');

  const ok = await req('POST', '/api/admin/expenses', {
    vendor: '  <b>Registrar</b> ', product: 'flockcorp.com', kind: 'infrastructure', cadence: 'annual',
    amount: '$11.08', renewsOn: '2027-08-01', replacesLine: 'domain', verified: true,
  });
  assert.strictEqual(ok.status, 201, ok.text);
  assert.strictEqual(w.inserted.length, 1);
  const p = w.inserted[0].params;
  assert.strictEqual(p[0], 'Registrar', 'markup is stripped and the name trimmed');
  assert.strictEqual(p[4], 1108, 'dollars become integer cents');
  assert.strictEqual(p[5], 'USD');
  assert.strictEqual(p[6], 'yearly', '"annual" is folded onto the stored cadence');
  assert.strictEqual(p[9], true, 'a new bill is active unless it says otherwise');
  assert.strictEqual(p[12], 'domain');
  assert.strictEqual(p[13], false, 'a bill is a charge unless it says it is a credit');
  // Migration 117 put ends_on last among the row's fields, so updated_by
  // moved from p[14] to p[15].
  assert.strictEqual(p[14], null, 'a bill renews unless it says the day it ends');
  assert.strictEqual(p[15], 9, 'updated_by is the admin who wrote it');
  assert.strictEqual(ok.body.expense.amountCents, 1108);
  assert.strictEqual(ok.body.expense.endsOn, null);
});

test('PUT and DELETE settle the id first and answer 404 for a row that is not there', async () => {
  handlers = [
    [/^UPDATE business_expenses/, (p) => (p[0] === 5
      ? { rows: [dbRow({ id: 5, vendor: p[1], kind: p[4], amount_cents: p[5], cadence: p[7], active: p[10] })], rowCount: 1 }
      : { rows: [], rowCount: 0 })],
    [/^DELETE FROM business_expenses/, (p) => (p[0] === 5 ? { rows: [{ id: 5 }], rowCount: 1 } : { rows: [], rowCount: 0 })],
  ];
  const body = { vendor: 'Railway', kind: 'infrastructure', cadence: 'monthly', amount: 20, active: false };
  for (const bad of ['0', 'abc', '99999999999', '1.5']) {
    log = [];
    const r = await req('PUT', `/api/admin/expenses/${bad}`, body);
    assert.strictEqual(r.status, 404, `PUT ${bad}`);
    assert.deepStrictEqual(log, [], `PUT ${bad} reached the database`);
  }
  let r = await req('PUT', '/api/admin/expenses/6', body);
  assert.strictEqual(r.status, 404);
  r = await req('PUT', '/api/admin/expenses/5', body);
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.expense.active, false, 'deactivating is the same write with active false');
  r = await req('DELETE', '/api/admin/expenses/6');
  assert.strictEqual(r.status, 404);
  r = await req('DELETE', '/api/admin/expenses/5');
  assert.strictEqual(r.status, 200);
});

const NO_MATCH = [/^SELECT .* FROM business_expenses WHERE lower\(vendor\)/, () => ({ rows: [], rowCount: 0 })];

test('import: a bare pasted array works, every row is checked first, and a bad row names its number', async () => {
  const w = writeHandlers();
  handlers = [NO_MATCH, ...w.handlers];
  const list = [
    { vendor: 'Railway', product: 'Pro', kind: 'infra', cadence: 'monthly', amount: 20, replaces_line: 'railway' },
    { vendor: 'Some tool', kind: 'tools', cadence: 'Monthly', amount_cents: 2000 },
  ];
  let r = await req('POST', '/api/admin/expenses/import', [...list, { vendor: '', kind: 'legal', cadence: 'one-time', amount: 50 }]);
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /^Row 3: vendor is required/);
  assert.strictEqual(w.inserted.length, 0, 'one bad row writes nothing at all');
  assert.ok(!log.some((q) => q.sql === 'BEGIN'), 'validation refuses before a transaction opens');

  r = await req('POST', '/api/admin/expenses/import', list);
  assert.strictEqual(r.status, 201, r.text);
  assert.strictEqual(r.body.inserted, 2);
  assert.strictEqual(r.body.updated, 0);
  assert.deepStrictEqual(w.inserted.map((x) => x.params[3]), ['infrastructure', 'tooling']);
  assert.deepStrictEqual(w.inserted.map((x) => x.params[6]), ['monthly', 'monthly']);
  assert.strictEqual(w.inserted[1].params[4], 2000);
  assert.strictEqual(w.inserted[0].params[12], 'railway');
  const sqls = log.map((q) => q.sql);
  assert.strictEqual(sqls[0], 'BEGIN');
  assert.strictEqual(sqls[sqls.length - 1], 'COMMIT');
});

test('import: pasting the list again updates the matching bill, and keeps what the paste left out', async () => {
  const w = writeHandlers();
  const matches = [];
  const updates = [];
  handlers = [
    [/^SELECT .* FROM business_expenses WHERE lower\(vendor\)/, (p, sql) => {
      matches.push({ p, sql });
      return { rows: [dbRow({ id: 7, vendor: 'Railway', product: 'Pro', kind: 'infrastructure', amount_cents: 2000, cadence: 'monthly', renews_on: '2026-10-16', note: 'typed on the screen', verified: true })], rowCount: 1 };
    }],
    [/^UPDATE business_expenses SET vendor/, (p) => {
      updates.push(p);
      return { rows: [dbRow({ id: p[0], vendor: p[1], product: p[2], kind: p[4], amount_cents: p[5], cadence: p[7], renews_on: p[9], note: p[12] })], rowCount: 1 };
    }],
    ...w.handlers,
  ];
  const r = await req('POST', '/api/admin/expenses/import', { expenses: [{ vendor: 'railway', product: 'pro', kind: 'infrastructure', cadence: 'monthly', amount: 25 }] });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.updated, 1);
  assert.strictEqual(r.body.inserted, 0);
  assert.strictEqual(w.inserted.length, 0);
  assert.deepStrictEqual(matches[0].p, ['railway', 'pro', 'monthly', false], 'matched on vendor, product, cadence and charge or credit');
  assert.match(matches[0].sql, /FOR UPDATE/, 'the row is locked between the read and the write');
  const u = updates[0];
  assert.strictEqual(u[0], 7, 'written back by id');
  assert.strictEqual(u[5], 2500, 'the pasted amount wins');
  assert.strictEqual(u[9], '2026-10-16', 'a renewal date the paste did not mention is kept');
  assert.strictEqual(u[12], 'typed on the screen', 'so is the note');
  assert.strictEqual(u[11], true, 'and the verified mark');
  assert.strictEqual(u[14], false, 'still a charge');
  // ends_on (migration 117) sits after is_credit, so the admin moved to u[16].
  assert.strictEqual(u[15], null, 'no end date was stored, and the paste named none');
  assert.strictEqual(u[16], 9, 'stamped by the admin');
});

test('import: a failed write rolls the whole paste back', async () => {
  handlers = [
    NO_MATCH,
    [/^INSERT INTO business_expenses/, () => Promise.reject(new Error('disk full'))],
  ];
  const r = await req('POST', '/api/admin/expenses/import', [{ vendor: 'A', kind: 'other', cadence: 'monthly', amount: 1 }]);
  assert.strictEqual(r.status, 500);
  assert.ok(log.some((q) => q.sql === 'ROLLBACK'));
  assert.ok(!log.some((q) => q.sql === 'COMMIT'));
});

test('import refuses an empty list and one longer than the ceiling', async () => {
  handlers = [];
  let r = await req('POST', '/api/admin/expenses/import', { expenses: [] });
  assert.strictEqual(r.status, 400);
  r = await req('POST', '/api/admin/expenses/import', { expenses: Array.from({ length: 201 }, () => ({ vendor: 'A', kind: 'other', cadence: 'monthly', amount: 1 })) });
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /1 to 200/);
  assert.deepStrictEqual(log, []);
});

// ===========================================================================
// 6. THE COST ARITHMETIC
// ===========================================================================

const expense = (over) => ({
  id: 1, vendor: 'X', product: null, category: null, kind: 'other', amountCents: 0, currency: 'USD', cadence: 'monthly',
  lastChargedOn: null, renewsOn: null, active: true, verified: true, note: null, replacesLine: null, ...over,
});

test('a row that stands in for a code line counts once, and a lookalike is flagged rather than linked', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const railway = base.lines.find((l) => l.id === 'railway');
  assert.strictEqual(railway.counted, true);
  // Railway is a reconciled line now, so a row still names it by the same id.
  assert.strictEqual(railway.origin, 'reconciled');
  assert.strictEqual(railway.amountCents, railwayCodeCents());

  const linked = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'Railway', kind: 'infrastructure', amountCents: 2500, replacesLine: 'railway' })],
    month: MONTH,
  });
  assert.strictEqual(linked.lines.find((l) => l.id === 'railway').counted, false);
  assert.strictEqual(linked.totals.perMonthCents, base.totals.perMonthCents - railwayCodeCents() + 2500, 'the reconciled code figure leaves and the row $25 arrives');
  assert.deepStrictEqual(linked.replaced.map((x) => x.id), ['railway']);
  assert.deepStrictEqual(linked.possibleDoubles, []);

  const unlinked = moneyHub.buildCostPicture({
    expenses: [expense({ id: 2, vendor: 'Railway', product: 'Pro plan', kind: 'infrastructure', amountCents: 2000 })],
    month: MONTH,
  });
  assert.strictEqual(unlinked.possibleDoubles.length, 1);
  assert.strictEqual(unlinked.possibleDoubles[0].codeLineId, 'railway');
  assert.strictEqual(unlinked.possibleDoubles[0].expenseId, 2);
});

test('the monthly total counts Railway once at its real bill, not with the plan fee again on top', () => {
  // Railway moved from a fixed $20.00 line (the plan fee alone) to a
  // reconciled line (the fee plus usage past the credit). Left in both blocks,
  // the hub would count the $20 fee twice.
  const cm = require('../services/costModel');
  const pic = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const railwayLines = pic.lines.filter((l) => /railway/i.test(`${l.id} ${l.label}`));
  assert.deepStrictEqual(
    railwayLines.map((l) => [l.id, l.origin, l.cadence, l.counted, l.perMonthCents]),
    [['railway', 'reconciled', 'usage', true, railwayCodeCents()]],
    'one Railway line, reconciled, at the code figure'
  );
  assert.strictEqual(railwayLines.reduce((s, l) => s + l.perMonthCents, 0), railwayCodeCents());
  // Hosting is Railway and Vercel, so the category shows the same single count.
  const vercel = cm.FIXED_MONTHLY.find((e) => e.id === 'vercel');
  assert.strictEqual(pic.byCategory.find((c) => c.category === 'Hosting').perMonthCents, railwayCodeCents() + Math.round(vercel.usd * 100));
  // And the whole total is every code line once: fixed monthly in full, yearly
  // at a twelfth, each reconciled line in full.
  const expected = cm.FIXED_MONTHLY.reduce((s, e) => s + Math.round(e.usd * 100), 0)
    + cm.FIXED_ANNUAL.reduce((s, e) => s + Math.round(Math.round(e.usd * 100) / 12), 0)
    + cm.RECONCILED.lines.reduce((s, l) => s + Math.round(l.usdPerMonth * 100), 0);
  assert.strictEqual(pic.totals.perMonthCents, expected);
  // The id is still a line an expense row may name, listed once, as usage.
  const ids = moneyHub.codeLineIds();
  assert.strictEqual(ids.filter((id) => id === 'railway').length, 1);
  assert.strictEqual(new Set(ids).size, ids.length, 'no code line id is listed twice');
});

test('a Railway figure saved from the dashboard is the one the hub counts, once', async () => {
  expenseRows = [];
  handlers = [
    [/FROM cost_reconciled/, () => ({ rows: [{ line_id: 'railway', usd_per_month: '35.10', as_of: '2026-09-28', note: null, updated_at: null }], rowCount: 1 })],
    ...hubHandlers(),
  ];
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const railway = r.body.costs.lines.filter((l) => /railway/i.test(`${l.id} ${l.label}`));
  assert.deepStrictEqual(railway.map((l) => [l.id, l.recordedIn, l.perMonthCents]), [['railway', 'dashboard', 3510]]);
  // The expense form's "Counts instead of" list still offers Railway, once.
  assert.deepStrictEqual(r.body.expenses.codeLines.filter((l) => l.id === 'railway'),
    [{ id: 'railway', label: 'Railway (backend and Postgres)', cadence: 'usage' }]);
  handlers = hubHandlers();
  const code = await req('GET', '/api/admin/money');
  assert.strictEqual(code.status, 200, code.text);
  assert.strictEqual(r.body.costs.totals.perMonthCents - code.body.costs.totals.perMonthCents, 3510 - railwayCodeCents(),
    'the saved figure replaces the code one rather than adding to it');
});

test('tooling comes from the list; yearly is spread; one-time lands only in its own month; other currencies are named', () => {
  const lastMonth = moneyHub.__test.addMonthsYmd(MONTH.startYmd, -1);
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Tool', kind: 'tooling', amountCents: 2000, cadence: 'monthly', category: 'Developer tools' }),
      expense({ id: 2, vendor: 'State', kind: 'legal', amountCents: 12000, cadence: 'yearly', category: 'Company' }),
      expense({ id: 3, vendor: 'Filing', kind: 'legal', amountCents: 12500, cadence: 'one_time', lastChargedOn: MONTH.startYmd }),
      expense({ id: 4, vendor: 'Old filing', kind: 'legal', amountCents: 9000, cadence: 'one_time', lastChargedOn: lastMonth }),
      expense({ id: 5, vendor: 'Abroad', kind: 'other', amountCents: 1000, cadence: 'monthly', currency: 'EUR' }),
      expense({ id: 6, vendor: 'Stopped', kind: 'tooling', amountCents: 5000, cadence: 'monthly', active: false }),
    ],
    month: MONTH,
  });
  const kind = Object.fromEntries(pic.byKind.map((k) => [k.kind, k]));
  assert.strictEqual(kind.tooling.perMonthCents, 2000, 'an inactive row is kept on the list and out of the total');
  assert.strictEqual(kind.legal.perMonthCents, 1000, 'a yearly bill is a twelfth a month in the burn');
  assert.strictEqual(kind.legal.thisMonthCents, 1000 + 12500, 'a one-time bill dated this month is in this month only');
  assert.strictEqual(kind.other.perMonthCents, 0, 'a euro bill is not added into dollars');
  assert.deepStrictEqual(pic.nonUsd.map((x) => x.currency), ['EUR']);
  assert.ok(pic.byCategory.some((c) => c.category === 'Developer tools' && c.perMonthCents === 2000));
  assert.strictEqual(pic.totals.thisMonthCents - pic.totals.perMonthCents, 12500);
});

test('renewals in the next sixty days, typed or worked out from the last charge', () => {
  const soon = moneyHub.__test.addMonthsYmd(MONTH.todayYmd, 1);
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Typed', cadence: 'yearly', amountCents: 9900, renewsOn: soon }),
      expense({ id: 2, vendor: 'Monthly', cadence: 'monthly', amountCents: 2000, lastChargedOn: MONTH.startYmd }),
      expense({ id: 3, vendor: 'Far', cadence: 'yearly', amountCents: 1200, renewsOn: moneyHub.__test.addMonthsYmd(MONTH.todayYmd, 6) }),
      expense({ id: 4, vendor: 'Off', cadence: 'monthly', amountCents: 100, lastChargedOn: MONTH.startYmd, active: false }),
    ],
    month: MONTH,
  });
  const labels = pic.upcoming.map((u) => u.label);
  assert.ok(labels.includes('Typed'));
  assert.ok(labels.includes('Monthly'));
  assert.ok(!labels.includes('Far'), 'six months out is past the window');
  assert.ok(!labels.includes('Off'), 'an inactive bill does not renew');
  assert.strictEqual(pic.upcoming.find((u) => u.label === 'Typed').estimated, false);
  assert.strictEqual(pic.upcoming.find((u) => u.label === 'Monthly').estimated, true);
});

test('GET /costs carries the list\'s totals, so the Costs tab reads tooling from it', async () => {
  expenseRows = [{ id: 1, vendor: 'Tool', kind: 'tooling', amount_cents: 2000, cadence: 'monthly' }];
  handlers = [
    [/FROM business_expenses/, () => ({ rows: expenseRows.map(dbRow), rowCount: 1 })],
    [/FROM cost_reconciled/, () => ({ rows: [], rowCount: 0 })],
    [/.*/, () => ({ rows: [], rowCount: 0 })],
  ];
  const r = await req('GET', '/api/admin/costs');
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.expenses.status, 'ok');
  assert.strictEqual(r.body.expenses.toolingMonthlyUsd, 20);
  assert.strictEqual(r.body.fixed.toolingMonthlyUsd, 0, 'no tooling bill is written into the code any more');
  assert.ok(r.body.expenses.burnMonthlyUsd > r.body.fixed.effectiveMonthlyUsd);
});

test('GET /costs prices Text Search and Place Details from the ledger\'s own photo share', async () => {
  // costModel.test.js pins what buildObserved does with the count the route
  // hands it, placesPhotoCallsThisProcess: the photo proxy's share of the
  // same in-memory ledger, so the difference is exactly the other calls.
  // This pins the route handing it over. Without that line the remainder has
  // nothing in its own window to subtract and the line reads unmeasured, and
  // the old subtraction of the durable day count (stubbed at 1 above) gives
  // 7 here instead of 5.
  placesBudget.__resetPlacesBudget();
  try {
    for (let i = 0; i < 5; i += 1) assert.strictEqual(placesBudget.allowGlobalPlacesCall(1), true);
    for (let i = 0; i < 3; i += 1) assert.strictEqual(placesBudget.allowGlobalPlacesCall(1, { photo: true }), true);
    handlers = [
      [/FROM business_expenses/, () => ({ rows: [], rowCount: 0 })],
      [/FROM cost_reconciled/, () => ({ rows: [], rowCount: 0 })],
      [/.*/, () => ({ rows: [], rowCount: 0 })],
    ];
    const r = await req('GET', '/api/admin/costs');
    assert.strictEqual(r.status, 200, r.text);
    const other = r.body.observed.lines.find((l) => l.id === 'places-other');
    assert.ok(other, 'the Text Search and Place Details line is on the panel');
    assert.strictEqual(other.count, 5, 'eight calls on the ledger, three of them photos');
    assert.ok(Number.isFinite(other.usd) && other.usd > 0, 'and it is priced, not left at zero');
    assert.ok(!r.body.observed.unmeasuredLines.includes('places-other'));
  } finally {
    placesBudget.__resetPlacesBudget();
  }
});

test('net and break-even: this month, the burn, and how many would cover it', async () => {
  seedStripe();
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const n = r.body.net;
  assert.strictEqual(n.revenueThisMonthCents, r.body.revenue.stripe.balance.netCents, 'with RevenueCat off, revenue is Stripe alone');
  assert.ok(n.revenueMissing.includes('app_store'), 'and it says the App Store is missing from it');
  assert.strictEqual(n.netThisMonthCents, n.revenueThisMonthCents - n.costsThisMonthCents);
  assert.deepStrictEqual(n.costsMissing, []);
  assert.strictEqual(n.burnCents, r.body.costs.totals.perMonthCents);
  const pro = n.breakEven.proWeb;
  assert.strictEqual(pro.source, 'stripe');
  assert.strictEqual(pro.priceCents, 399);
  assert.strictEqual(pro.needed, Math.ceil(n.burnCents / pro.netPerUnitCents));
  assert.strictEqual(n.breakEven.roost.priceCents, 10900, 'break-even uses what Stripe charges, even when the code disagrees');
  // Pro is sold in two stores, and one of them was not read: no count at all
  // rather than the web half passed off as the whole.
  assert.strictEqual(n.breakEven.payingPro, null, 'App Store subscribers are unknown, so paying Pro is unknown');
  assert.deepStrictEqual(n.breakEven.payingProMissing, ['app_store']);
  assert.strictEqual(n.recurringNetCents, null, 'the same for recurring revenue');
  assert.deepStrictEqual(n.recurringMissing, ['app_store']);
  assert.strictEqual(n.netBurnCents, null);
  assert.strictEqual(n.breakEven.payingRoost, 1, 'Roost is sold only on Stripe, so Stripe alone answers it');
});

test('with both stores read in full, paying Pro and recurring revenue add the App Store in', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'refuse' });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const n = r.body.net;
  assert.strictEqual(r.body.revenue.revenuecat.subscribers.complete, true);
  assert.deepStrictEqual(n.revenueMissing, []);
  assert.strictEqual(n.breakEven.payingPro, 2, 'the paying web subscriber and the App Store one; the free code is not paying');
  const subs = r.body.revenue.stripe.subscriptions;
  const web = subs.pro.mrrNetCents + subs.roost.mrrNetCents + subs.other.mrrNetCents;
  assert.strictEqual(n.recurringNetCents, web + Math.round(399 * 0.7));
  assert.strictEqual(n.netBurnCents, n.burnCents - n.recurringNetCents);
});

// ===========================================================================
// 6b. A PARTIAL SOURCE IS NOT A WHOLE ONE
// ===========================================================================

test('a RevenueCat read that answers for some Pro accounts and not others keeps its tally out of every total', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'refuse' });
  rc.failIds.add('7');
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const sub = r.body.revenue.revenuecat.subscribers;
  assert.strictEqual(sub.status, 'ok', 'what did answer is still shown, labelled');
  assert.strictEqual(sub.failed, 1);
  assert.strictEqual(sub.complete, false);
  const n = r.body.net;
  assert.strictEqual(n.revenueParts.appStoreNetCents, null, 'a partial App Store sum is not App Store revenue');
  assert.ok(n.revenueMissing.includes('app_store_partial'));
  assert.strictEqual(n.revenueThisMonthCents, r.body.revenue.stripe.balance.netCents, 'the headline is Stripe alone, and says so');
  assert.strictEqual(n.recurringNetCents, null);
  assert.deepStrictEqual(n.recurringMissing, ['app_store_partial']);
  assert.strictEqual(n.breakEven.payingPro, null);
  assert.deepStrictEqual(n.breakEven.payingProMissing, ['app_store_partial']);
});

test('more Pro accounts than RevenueCat is asked about is a partial tally too', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'refuse' });
  const cap = moneyHub.__test.RC_SUBSCRIBER_CAP;
  handlers = hubHandlers({ premiumIds: Array.from({ length: cap + 1 }, (_, i) => i + 1) });
  const r = await req('GET', '/api/admin/money');
  const sub = r.body.revenue.revenuecat.subscribers;
  assert.strictEqual(sub.checked, cap, 'only the first cap accounts are asked');
  assert.strictEqual(sub.capped, true);
  assert.strictEqual(sub.complete, false);
  assert.ok(r.body.net.revenueMissing.includes('app_store_partial'));
  assert.strictEqual(r.body.net.breakEven.payingPro, null);
});

test('an expense list that cannot be read leaves every net cost figure unread, not smaller', async () => {
  seedStripe();
  handlers = [[/FROM business_expenses/, () => Promise.reject(new Error('relation is locked'))], ...hubHandlers()];
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.costs.status, 'error', 'the Costs card still says what it could read');
  assert.ok(r.body.costs.totals.perMonthCents > 0);
  const n = r.body.net;
  assert.strictEqual(n.costsThisMonthCents, null);
  assert.deepStrictEqual(n.costsMissing, ['expenses']);
  assert.strictEqual(n.burnCents, null);
  assert.strictEqual(n.netThisMonthCents, null);
  assert.ok(n.netMissing.includes('expenses'));
  assert.strictEqual(n.netBurnCents, null);
  assert.strictEqual(n.breakEven.proWeb.needed, null, 'no break-even from a burn that is missing its bills');
  assert.strictEqual(n.breakEven.roost.needed, null);
  assert.deepStrictEqual(n.breakEven.burnMissing, ['expenses']);
  assert.notStrictEqual(n.revenueThisMonthCents, null, 'revenue does not depend on the list, so it still stands');
});

test('a Stripe balance read that ran out of pages withholds the headline instead of showing it short', async () => {
  seedStripe();
  stripeState.balanceEndless = true;
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const bal = r.body.revenue.stripe.balance;
  assert.strictEqual(bal.truncated, true);
  assert.strictEqual(stripeState.params.balance.length, moneyHub.__test.BALANCE_MAX_PAGES, 'it read every page it is allowed');
  const n = r.body.net;
  assert.strictEqual(n.revenueThisMonthCents, null, 'a missing page can move the net either way, so no headline');
  assert.ok(n.revenueMissing.includes('stripe_partial'));
  assert.strictEqual(n.netThisMonthCents, null);
});

// ===========================================================================
// 6c. THE CACHE ANSWERS ONLY THE QUESTION IT WAS ASKED
// ===========================================================================

test('a new month is a new Stripe read, and last month\'s answer is dropped', async () => {
  seedStripe();
  handlers = hubHandlers();
  const lastDay = new Date('2026-09-30T23:58:00-04:00');
  const firstDay = new Date('2026-10-01T00:02:00-04:00');
  const sep = await moneyHub.buildMoneyHub({ db: pool, now: lastDay });
  const oct = await moneyHub.buildMoneyHub({ db: pool, now: firstDay });
  assert.strictEqual(sep.month.startYmd, '2026-09-01');
  assert.strictEqual(oct.month.startYmd, '2026-10-01');
  assert.strictEqual(oct.revenue.stripe.cached, false, 'four minutes later, but a different month: read again');
  const gtes = stripeState.params.balance.map((p) => p.created.gte);
  assert.deepStrictEqual(gtes, [moneyHub.monthOf('2026-09-30').startUnix, moneyHub.monthOf('2026-10-01').startUnix]);
  assert.deepStrictEqual(moneyHub.__test.cacheKeys().filter((k) => k.startsWith('stripe:')), ['stripe:2026-10-01']);
});

test('a new Pro account is a new RevenueCat read, not a cached tally that leaves them out', async () => {
  seedRevenueCat({ v2: 'refuse' });
  handlers = hubHandlers({ premiumIds: [5] });
  const first = await req('GET', '/api/admin/money');
  assert.strictEqual(first.body.revenue.revenuecat.subscribers.checked, 1);
  handlers = hubHandlers({ premiumIds: [5, 14] });
  const second = await req('GET', '/api/admin/money');
  assert.strictEqual(second.body.revenue.revenuecat.cached, false);
  assert.strictEqual(second.body.revenue.revenuecat.subscribers.checked, 2, 'the new subscriber is counted at once');
  assert.ok(rcCalls.some((u) => u.endsWith('/v1/subscribers/14')));
  assert.strictEqual(moneyHub.__test.cacheKeys().filter((k) => k.startsWith('revenuecat:')).length, 1, 'one answer held per source');
});

test('two reads in flight for different Pro accounts do not share an answer', async () => {
  seedRevenueCat({ v2: 'refuse' });
  const dbWith = (ids) => ({
    query: (sql) => {
      const text = String(sql).replace(/\s+/g, ' ');
      if (/SELECT id FROM users WHERE is_premium = true/.test(text)) return Promise.resolve({ rows: ids.map((id) => ({ id })) });
      if (/COUNT\(\*\)::int AS n FROM users WHERE is_premium = true/.test(text)) return Promise.resolve({ rows: [{ n: ids.length }] });
      return dispatch(sql);
    },
  });
  handlers = hubHandlers();
  const [a, b] = await Promise.all([
    moneyHub.buildMoneyHub({ db: dbWith([5]) }),
    moneyHub.buildMoneyHub({ db: dbWith([5, 14]) }),
  ]);
  assert.strictEqual(a.revenue.revenuecat.subscribers.checked, 1);
  assert.strictEqual(b.revenue.revenuecat.subscribers.checked, 2);
});

// ===========================================================================
// 6d. REVIEW FINDINGS, ONE TEST EACH
// ===========================================================================

test('a bill in another currency cannot take a code line out of the total', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const pic = moneyHub.buildCostPicture({
    expenses: [expense({ id: 9, vendor: 'Railway', kind: 'infrastructure', amountCents: 1900, currency: 'EUR', replacesLine: 'railway' })],
    month: MONTH,
  });
  assert.strictEqual(pic.lines.find((l) => l.id === 'railway').counted, true, 'the reconciled Railway line still counts');
  assert.strictEqual(pic.totals.perMonthCents, base.totals.perMonthCents, 'nothing left and nothing arrived');
  assert.deepStrictEqual(pic.replaced, []);
  assert.deepStrictEqual(pic.nonUsd, [{ label: 'Railway', amountCents: 1900, currency: 'EUR', replacesLine: 'railway', isCredit: false }]);
});

test('import: a bill another import inserted a moment earlier is merged into, not added twice', async () => {
  const w = writeHandlers();
  let matchCalls = 0;
  const conflictInserts = [];
  const updates = [];
  handlers = [
    // The first look finds nothing; the concurrent import commits the bill
    // before this one inserts, so the insert does nothing; the second look
    // finds the committed row.
    [/^SELECT .* FROM business_expenses WHERE lower\(vendor\)/, () => {
      matchCalls += 1;
      return matchCalls === 1
        ? { rows: [], rowCount: 0 }
        : { rows: [dbRow({ id: 31, vendor: 'Registrar', product: 'flockcorp.com', kind: 'infrastructure', amount_cents: 1108, cadence: 'yearly', renews_on: '2027-08-01' })], rowCount: 1 };
    }],
    [/^INSERT INTO business_expenses .* ON CONFLICT \(lower\(vendor\), lower\(COALESCE\(product, ''\)\), cadence, is_credit\) DO NOTHING/, (p) => {
      conflictInserts.push(p);
      return { rows: [], rowCount: 0 };
    }],
    [/^UPDATE business_expenses SET vendor/, (p) => {
      updates.push(p);
      return { rows: [dbRow({ id: p[0], vendor: p[1], product: p[2], kind: p[4], amount_cents: p[5], cadence: p[7], renews_on: p[9] })], rowCount: 1 };
    }],
    ...w.handlers,
  ];
  const r = await req('POST', '/api/admin/expenses/import', [{ vendor: 'Registrar', product: 'flockcorp.com', kind: 'infrastructure', cadence: 'yearly', amount: 12.5 }]);
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.inserted, 0);
  assert.strictEqual(r.body.updated, 1);
  assert.strictEqual(conflictInserts.length, 1, 'the import insert names the bill key');
  assert.strictEqual(w.inserted.length, 0, 'no plain insert that could duplicate the bill');
  assert.strictEqual(matchCalls, 2, 'the bill is read again after the insert found it taken');
  assert.strictEqual(updates[0][0], 31);
  assert.strictEqual(updates[0][5], 1250);
  assert.strictEqual(updates[0][9], '2027-08-01', 'and what the paste left out is kept');
});

test('the add and edit forms answer a duplicate bill with 409, not a server error', async () => {
  const duplicate = () => {
    const err = new Error('duplicate key value violates unique constraint "business_expenses_bill_key"');
    err.code = '23505';
    err.constraint = 'business_expenses_bill_key';
    return Promise.reject(err);
  };
  handlers = [[/^INSERT INTO business_expenses/, duplicate], [/^UPDATE business_expenses/, duplicate]];
  const bill = { vendor: 'Railway', product: 'Pro', kind: 'infrastructure', cadence: 'monthly', amount: 20 };
  let r = await req('POST', '/api/admin/expenses', bill);
  assert.strictEqual(r.status, 409, r.text);
  assert.match(r.body.error, /already on the list/);
  r = await req('PUT', '/api/admin/expenses/5', bill);
  assert.strictEqual(r.status, 409, r.text);
});

test('the bill key is unique in the migration, so the database holds the rule and not only the import', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '080_business_expenses.sql'), 'utf8');
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS business_expenses_bill_key\s+ON business_expenses \(lower\(vendor\), lower\(COALESCE\(product, ''\)\), cadence\)/);
  // 096 widens it to charge or credit, under the same name, and the import's
  // ON CONFLICT names exactly those four expressions.
  const sql096 = fs.readFileSync(path.join(__dirname, '..', 'migrations', '096_business_expense_quarterly_credits.sql'), 'utf8');
  assert.match(sql096, /CREATE UNIQUE INDEX business_expenses_bill_key\s+ON business_expenses \(lower\(vendor\), lower\(COALESCE\(product, ''\)\), cadence, is_credit\)/);
  assert.match(moneyHub.EXPENSE_IMPORT_INSERT_SQL, /ON CONFLICT \(lower\(vendor\), lower\(COALESCE\(product, ''\)\), cadence, is_credit\)/);
});

// ===========================================================================
// 6e. QUARTERLY BILLS AND CREDITS (migration 096)
// ===========================================================================

test('the cadence list in the migration is the one the routes accept', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '096_business_expense_quarterly_credits.sql'), 'utf8');
  const m = /CHECK \(cadence IN \(([^)]*)\)\)/.exec(sql);
  assert.ok(m, '096 names the cadence list');
  const inTable = m[1].split(',').map((s) => s.trim().replace(/'/g, ''));
  assert.deepStrictEqual([...inTable].sort(), [...moneyHub.EXPENSE_CADENCES].sort());
  assert.match(sql, /ADD COLUMN IF NOT EXISTS is_credit BOOLEAN NOT NULL DEFAULT false/);
  assert.match(sql, /business_expenses_credit_line_check\s+CHECK \(NOT is_credit OR replaces_line IS NULL\)/);
});

test('a quarterly bill is a third a month in the burn and this month, and renews three months on', () => {
  const lastCharged = moneyHub.__test.addMonthsYmd(MONTH.todayYmd, -2);
  const pic = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'Quarterly tool', kind: 'tooling', category: 'Developer tools', amountCents: 3000, cadence: 'quarterly', lastChargedOn: lastCharged })],
    month: MONTH,
  });
  const line = pic.lines.find((l) => l.expenseId === 1);
  assert.strictEqual(line.perMonthCents, 1000);
  assert.strictEqual(line.thisMonthCents, 1000, 'spread like a yearly bill, not charged in full in its renewal month');
  const kind = Object.fromEntries(pic.byKind.map((k) => [k.kind, k]));
  assert.strictEqual(kind.tooling.perMonthCents, 1000);
  assert.ok(pic.byCategory.some((c) => c.category === 'Developer tools' && c.perMonthCents === 1000));
  const due = pic.upcoming.find((u) => u.expenseId === 1);
  assert.ok(due, 'a quarterly bill is in the renewals');
  assert.strictEqual(due.on, moneyHub.__test.addMonthsYmd(lastCharged, 3), 'three months after the last charge');
  assert.strictEqual(due.estimated, true);
  assert.strictEqual(due.cadence, 'quarterly');

  const ledger = moneyHub.costsLedger({ expenses: [expense({ id: 1, kind: 'tooling', amountCents: 3000, cadence: 'quarterly' })], month: MONTH });
  assert.strictEqual(ledger.toolingMonthlyUsd, 10);
});

test('a credit comes off every total, its kind and its category, and is never a renewal or a stand-in', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Tool', kind: 'tooling', category: 'Developer tools', amountCents: 5000, cadence: 'monthly' }),
      expense({ id: 2, vendor: 'Tool', product: 'Startup credit', kind: 'tooling', category: 'Developer tools', amountCents: 1500, cadence: 'monthly', isCredit: true, lastChargedOn: MONTH.startYmd }),
      expense({ id: 3, vendor: 'Filing', kind: 'legal', category: 'Company', amountCents: 12500, cadence: 'one_time', lastChargedOn: MONTH.startYmd }),
      expense({ id: 4, vendor: 'Filing', product: 'Refund', kind: 'legal', category: 'Company', amountCents: 2500, cadence: 'one_time', isCredit: true, lastChargedOn: MONTH.startYmd }),
      expense({ id: 5, vendor: 'Quarterly', kind: 'other', category: 'Misc', amountCents: 900, cadence: 'quarterly', isCredit: true }),
      // A credit naming a code line is refused by the route and the table;
      // should one ever arrive, the code figure still counts.
      expense({ id: 6, vendor: 'Railway', kind: 'infrastructure', amountCents: 500, cadence: 'monthly', isCredit: true, replacesLine: 'railway' }),
    ],
    month: MONTH,
  });
  const line = (id) => pic.lines.find((l) => l.expenseId === id);
  assert.strictEqual(line(2).perMonthCents, -1500);
  assert.strictEqual(line(2).isCredit, true);
  assert.strictEqual(line(4).perMonthCents, 0, 'a one-time refund is not in the run rate');
  assert.strictEqual(line(4).thisMonthCents, -2500, 'and comes off the month it is dated in');
  assert.strictEqual(line(5).perMonthCents, -300, 'a quarterly credit is a third a month');

  const kind = Object.fromEntries(pic.byKind.map((k) => [k.kind, k]));
  assert.strictEqual(kind.tooling.perMonthCents, 5000 - 1500);
  assert.strictEqual(kind.legal.thisMonthCents, 12500 - 2500);
  assert.strictEqual(kind.other.perMonthCents, -300, 'a kind holding only a credit reads below zero, it is not floored');
  const cat = Object.fromEntries(pic.byCategory.map((c) => [c.category, c]));
  assert.strictEqual(cat['Developer tools'].perMonthCents, 3500);
  assert.strictEqual(cat.Company.thisMonthCents, 10000);

  assert.strictEqual(pic.lines.find((l) => l.id === 'railway').counted, true, 'a credit never takes a code line out');
  assert.deepStrictEqual(pic.replaced, []);
  assert.strictEqual(
    pic.totals.perMonthCents,
    base.totals.perMonthCents + 5000 - 1500 - 300 - 500,
    'the burn falls by each credit\'s run rate'
  );
  assert.strictEqual(
    pic.totals.thisMonthCents,
    base.totals.thisMonthCents + 5000 - 1500 + 12500 - 2500 - 300 - 500,
  );
  const sumKinds = pic.byKind.reduce((s, k) => s + k.perMonthCents, 0);
  const sumCats = pic.byCategory.reduce((s, c) => s + c.perMonthCents, 0);
  assert.strictEqual(sumKinds, pic.totals.perMonthCents, 'the kinds still add up to the total');
  assert.strictEqual(sumCats, pic.totals.perMonthCents, 'and so do the categories');
  assert.ok(!pic.upcoming.some((u) => u.expenseId === 2), 'a credit is not a charge to plan for');
  assert.ok(!pic.possibleDoubles.some((d) => d.expenseId === 6), 'nor a lookalike of a code line');

  const ledger = moneyHub.costsLedger({ expenses: [expense({ id: 1, kind: 'tooling', amountCents: 5000 }), expense({ id: 2, kind: 'tooling', amountCents: 1500, isCredit: true })], month: MONTH });
  assert.strictEqual(ledger.toolingMonthlyUsd, 35, 'the Costs tab reads the same net figure');
});

test('a credit and a charge of an odd amount cancel to exactly zero', () => {
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, kind: 'other', category: 'Z', amountCents: 1001, cadence: 'yearly' }),
      expense({ id: 2, kind: 'other', category: 'Z', amountCents: 1001, cadence: 'yearly', isCredit: true, product: 'refund' }),
    ],
    month: MONTH,
  });
  const cat = pic.byCategory.find((c) => c.category === 'Z');
  assert.strictEqual(cat.perMonthCents, 0);
  assert.ok(Object.is(pic.lines.find((l) => l.expenseId === 2).perMonthCents, -83));
});

test('the add form takes a credit and a quarterly bill, and refuses what does not fit', async () => {
  const w = writeHandlers();
  handlers = w.handlers;
  const bad = [
    [{ vendor: 'X', kind: 'other', cadence: 'biweekly', amount: 1 }, /cadence must be one of monthly, quarterly, yearly, usage, one_time/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1, isCredit: 'maybe' }, /isCredit must be true or false/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: 1, isCredit: 1 }, /isCredit must be true or false/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amount: -5, isCredit: true }, /amount must be/],
    [{ vendor: 'X', kind: 'other', cadence: 'monthly', amountCents: -500, isCredit: true }, /amount must be/],
    [{ vendor: 'Railway', kind: 'infrastructure', cadence: 'monthly', amount: 5, isCredit: true, replacesLine: 'railway' }, /a credit cannot count instead of a code line/],
  ];
  for (const [body, re] of bad) {
    const r = await req('POST', '/api/admin/expenses', body);
    assert.strictEqual(r.status, 400, `expected 400 for ${JSON.stringify(body)}: ${r.text}`);
    assert.match(r.body.error, re);
  }
  assert.strictEqual(w.inserted.length, 0);

  let r = await req('POST', '/api/admin/expenses', { vendor: 'Host', product: 'Refund', kind: 'infrastructure', cadence: 'one_time', amount: '12.50', isCredit: true });
  assert.strictEqual(r.status, 201, r.text);
  assert.strictEqual(w.inserted[0].params[4], 1250, 'the amount is stored positive');
  assert.strictEqual(w.inserted[0].params[13], true, 'the flag makes it a credit');
  assert.strictEqual(r.body.expense.isCredit, true);

  r = await req('POST', '/api/admin/expenses', { vendor: 'Tool', kind: 'tooling', cadence: 'Quarter', amount: 30 });
  assert.strictEqual(r.status, 201, r.text);
  assert.strictEqual(w.inserted[1].params[6], 'quarterly', '"Quarter" is folded onto the stored cadence');
  assert.strictEqual(w.inserted[1].params[13], false);
  assert.strictEqual(r.body.expense.isCredit, false);
});

test('import: quarterly bills and credits in one paste, and a credit never merges into the charge it refunds', async () => {
  const w = writeHandlers();
  const matches = [];
  handlers = [
    [/^SELECT .* FROM business_expenses WHERE lower\(vendor\)/, (p, sql) => { matches.push({ p, sql }); return { rows: [], rowCount: 0 }; }],
    ...w.handlers,
  ];
  const r = await req('POST', '/api/admin/expenses/import', [
    { vendor: 'Host', product: 'Setup', kind: 'infra', cadence: 'one-time', amount: 50 },
    { vendor: 'Host', product: 'Setup', kind: 'infra', cadence: 'one-time', amount: 20, is_credit: 'yes' },
    { vendor: 'Tool', kind: 'tools', cadence: 'quarterly', amount_cents: 9000, credit: false },
  ]);
  assert.strictEqual(r.status, 201, r.text);
  assert.strictEqual(r.body.inserted, 3);
  assert.deepStrictEqual(matches.map((m) => m.p), [
    ['Host', 'Setup', 'one_time', false],
    ['Host', 'Setup', 'one_time', true],
    ['Tool', null, 'quarterly', false],
  ], 'the charge and its refund are looked up as two bills');
  assert.match(matches[0].sql, /AND is_credit = \$4/);
  assert.deepStrictEqual(w.inserted.map((x) => x.params[13]), [false, true, false]);
  assert.deepStrictEqual(w.inserted.map((x) => x.params[6]), ['one_time', 'one_time', 'quarterly']);
  assert.deepStrictEqual(w.inserted.map((x) => x.params[4]), [5000, 2000, 9000]);

  const bad = await req('POST', '/api/admin/expenses/import', [
    { vendor: 'A', kind: 'other', cadence: 'quarterly', amount: 1 },
    { vendor: 'B', kind: 'other', cadence: 'monthly', amount: 1, isCredit: 'sometimes' },
  ]);
  assert.strictEqual(bad.status, 400);
  assert.match(bad.body.error, /^Row 2: isCredit must be true or false/);
});

test('import: a pasted credit keeps its side when it updates the stored credit', async () => {
  const updates = [];
  handlers = [
    [/^SELECT .* FROM business_expenses WHERE lower\(vendor\)/, () => ({
      rows: [dbRow({ id: 12, vendor: 'Host', product: 'Setup', kind: 'infrastructure', amount_cents: 2000, cadence: 'one_time', is_credit: true })], rowCount: 1,
    })],
    [/^UPDATE business_expenses SET vendor/, (p) => {
      updates.push(p);
      return { rows: [dbRow({ id: p[0], vendor: p[1], product: p[2], kind: p[4], amount_cents: p[5], cadence: p[7], is_credit: p[14] })], rowCount: 1 };
    }],
  ];
  const r = await req('POST', '/api/admin/expenses/import', [{ vendor: 'host', product: 'setup', kind: 'infrastructure', cadence: 'one_time', amount: 25, isCredit: true }]);
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(updates[0][5], 2500);
  assert.strictEqual(updates[0][14], true);
  assert.strictEqual(r.body.expenses[0].isCredit, true);
});

test('a renewal retried and paid this month on an invoice from last month is in this month\'s money', async () => {
  seedStripe();
  // Created forty days before the month began, paid this month after retries.
  stripeState.invoices.push({
    id: 'in_retry', status: 'paid', amount_paid: 399, currency: 'usd', created: MONTH.startUnix - 40 * 86400,
    status_transitions: { paid_at: IN_MONTH_SEC }, parent: { subscription_details: { metadata: { app_user_id: '5' } } },
  });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const inv = r.body.revenue.stripe.invoices;
  assert.strictEqual(inv.byProduct.pro.paidCents, 399 + 399);
  assert.strictEqual(inv.lookbackDays, moneyHub.__test.INVOICE_LOOKBACK_DAYS);
  const gte = stripeState.params.invoices[0].created.gte;
  assert.ok(gte <= MONTH.startUnix - 60 * 86400, 'the window reaches back past Stripe\'s two-month retry limit');
});

test('the App Store price is the newest full-price purchase, and two live prices for one product disagree', async () => {
  seedRevenueCat({ v2: 'refuse' });
  const older = new Date(IN_MONTH_SEC * 1000 - 20 * 86400000).toISOString();
  rc.subscribers = {
    // Lower id, NEWER purchase, higher price: the id order used to decide.
    5: { subscriber: { subscriptions: { flock_pro_monthly: { store: 'app_store', is_sandbox: false, period_type: 'normal', purchase_date: THIS_MONTH_ISO, expires_date: FUTURE_ISO, price: { amount: 4.99, currency: 'USD' } } } } },
    6: { subscriber: { subscriptions: { flock_pro_monthly: { store: 'app_store', is_sandbox: false, period_type: 'normal', purchase_date: older, expires_date: FUTURE_ISO, price: { amount: 3.99, currency: 'USD' } } } } },
    // An introductory price is a different price on purpose and is not compared.
    7: { subscriber: { subscriptions: { flock_pro_yearly: { store: 'app_store', is_sandbox: false, period_type: 'intro', purchase_date: THIS_MONTH_ISO, expires_date: FUTURE_ISO, price: { amount: 9.99, currency: 'USD' } } } } },
  };
  handlers = hubHandlers({ premiumIds: [5, 6, 7] });
  const r = await req('GET', '/api/admin/money');
  const prices = r.body.revenue.revenuecat.subscribers.appStorePrices;
  assert.strictEqual(prices.flock_pro_monthly.amountCents, 499, 'the newest purchase, not the last account in id order');
  assert.deepStrictEqual(prices.flock_pro_monthly.distinctAmountsCents, [399, 499]);
  assert.strictEqual(prices.flock_pro_yearly, undefined, 'the introductory price is not the product\'s price');
  const monthly = r.body.pricing.appStore.find((a) => a.productId === 'flock_pro_monthly');
  assert.strictEqual(monthly.verdict, 'mismatch');
  assert.match(monthly.words, /pay different full prices: \$3\.99, \$4\.99/);
});

test('a null App Store amount is unpriced, not a purchase that cost nothing', async () => {
  seedRevenueCat({ v2: 'refuse' });
  rc.subscribers = {
    5: { subscriber: { subscriptions: { flock_pro_monthly: { store: 'app_store', is_sandbox: false, period_type: 'normal', purchase_date: THIS_MONTH_ISO, expires_date: FUTURE_ISO, price: { amount: null, currency: 'USD' } } } } },
  };
  handlers = hubHandlers({ premiumIds: [5] });
  const r = await req('GET', '/api/admin/money');
  const app = r.body.revenue.revenuecat.subscribers.stores.app_store;
  assert.strictEqual(app.unpriced, 1);
  assert.strictEqual(app.mrrCents, 0);
  assert.strictEqual(r.body.revenue.revenuecat.subscribers.appStorePrices.flock_pro_monthly, undefined);
});

test('an App Store subscription with no price keeps the App Store out of the totals it would shrink, and names the gap', async () => {
  // The tally counted it and left it out of every sum, and completeness only
  // asked whether each account answered, so the revenue and recurring totals
  // went out with a zero in them and no word that one was missing.
  seedStripe();
  seedRevenueCat({ v2: 'refuse' });
  rc.subscribers[5].subscriber.subscriptions.flock_pro_monthly.price = { amount: null, currency: 'USD' };
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const sub = r.body.revenue.revenuecat.subscribers;
  assert.strictEqual(sub.complete, true, 'every Pro account answered; it is the price that is missing');
  assert.strictEqual(sub.stores.app_store.unpriced, 1);
  assert.strictEqual(sub.stores.app_store.unpricedThisMonth, 1, 'bought this month, so this month\'s money is short by it');
  const n = r.body.net;
  assert.strictEqual(n.revenueParts.appStoreNetCents, null, 'an App Store sum missing one of its charges is not the App Store revenue');
  assert.deepStrictEqual(n.revenueMissing, ['app_store_unpriced']);
  assert.strictEqual(n.revenueThisMonthCents, r.body.revenue.stripe.balance.netCents, 'the headline is Stripe alone, and says so');
  assert.deepStrictEqual(n.netMissing, ['app_store_unpriced']);
  assert.strictEqual(n.recurringNetCents, null, 'recurring revenue with a paying subscriber left out would read short');
  assert.deepStrictEqual(n.recurringMissing, ['app_store_unpriced']);
  assert.strictEqual(n.netBurnCents, null);
  assert.deepStrictEqual(n.netBurnMissing, ['app_store_unpriced']);
  assert.strictEqual(n.breakEven.payingPro, 2, 'a count of subscribers is not short: the unpriced one is still counted as paying');
});

test('an unpriced App Store subscription last charged before this month leaves the month whole but not the recurring total', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'refuse' });
  const s = rc.subscribers[5].subscriber.subscriptions.flock_pro_monthly;
  s.price = { amount: 3.99, currency: 'EUR' }; // no dollar price is a missing price here: nothing converts currencies
  s.purchase_date = new Date(MONTH.startUnix * 1000 - 5 * 86400000).toISOString();
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const app = r.body.revenue.revenuecat.subscribers.stores.app_store;
  assert.strictEqual(app.unpriced, 1);
  assert.strictEqual(app.unpricedThisMonth, 0);
  const n = r.body.net;
  assert.deepStrictEqual(n.revenueMissing, [], 'nothing charged this month went unpriced');
  assert.strictEqual(n.revenueParts.appStoreNetCents, 0);
  assert.strictEqual(n.recurringNetCents, null);
  assert.deepStrictEqual(n.recurringMissing, ['app_store_unpriced']);
});

test('a Stripe subscription whose price or discount cannot be worked out withholds recurring revenue, not the month\'s money', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'refuse' });
  // A discount Stripe returned as a bare id: nothing says what it takes off.
  stripeState.subscriptions.active.push({
    id: 'sub_unreadable', status: 'active',
    items: { data: [{ price: { id: 'price_pro_m', unit_amount: 399, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }, quantity: 1 }] },
    metadata: { app_user_id: '21' },
    discounts: ['di_only_an_id'],
  });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.body.revenue.stripe.subscriptions.pro.notPriced, 1);
  const n = r.body.net;
  assert.strictEqual(n.recurringNetCents, null, 'recurring revenue that leaves a live subscription out would read short');
  assert.deepStrictEqual(n.recurringMissing, ['stripe_unpriced']);
  assert.strictEqual(n.netBurnCents, null);
  assert.deepStrictEqual(n.netBurnMissing, ['stripe_unpriced']);
  assert.deepStrictEqual(n.revenueMissing, [], 'this month\'s money is read from the balance, which a price cannot shorten');
  assert.strictEqual(n.revenueThisMonthCents, r.body.revenue.stripe.balance.netCents + Math.round(399 * 0.7));
});

test('the App Store part says it counts current Pro accounts only, and still says so when none is left to ask about', async () => {
  // Account 5 bought Pro in the App Store this month and then deleted itself,
  // so no account in the database is Pro. The per-account read asks nobody
  // and is complete over nobody; the figure it gives is not the month's App
  // Store revenue, and the payload says what it is.
  seedStripe();
  seedRevenueCat({ v2: 'ok' });
  handlers = hubHandlers({ premiumIds: [] });
  const r = await req('GET', '/api/admin/money');
  const sub = r.body.revenue.revenuecat.subscribers;
  assert.strictEqual(sub.checked, 0);
  assert.ok(!rcCalls.some((u) => u.includes('/v1/subscribers/')), 'there is no Pro account left to ask about');
  const n = r.body.net;
  assert.strictEqual(n.appStoreFrom, 'current_pro_accounts');
  assert.strictEqual(n.revenueParts.appStoreNetCents, 0);
  assert.strictEqual(n.revenueThisMonthCents, r.body.revenue.stripe.balance.netCents);
  // RevenueCat's project figure does count the deleted account, and every
  // store with it, so it stays a cross-check beside the total, not part of it.
  assert.strictEqual(r.body.revenue.revenuecat.overview.monthRevenueUsd, 3.99);
});

test('a key that can see more than one RevenueCat project is not allowed to pick one', async () => {
  seedRevenueCat({ v2: 'ok' });
  rc.projects = [{ id: 'proj1', name: 'Flock' }, { id: 'proj2', name: 'Something else' }];
  handlers = hubHandlers();
  let r = await req('GET', '/api/admin/money');
  const o = r.body.revenue.revenuecat.overview;
  assert.strictEqual(o.status, 'error');
  assert.match(o.reason, /more than one RevenueCat project/);
  assert.match(o.reason, /REVENUECAT_PROJECT_ID/);
  assert.ok(!rcCalls.some((u) => u.includes('/metrics/')), 'no figures were read from a guessed project');

  process.env.REVENUECAT_PROJECT_ID = 'proj2';
  moneyHub.__test.resetCache();
  rcCalls.length = 0;
  r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.body.revenue.revenuecat.overview.status, 'ok');
  assert.ok(rcCalls.some((u) => u.includes('/v2/projects/proj2/metrics/overview')), 'the configured project is the one read');
  assert.ok(!rcCalls.some((u) => /\/v2\/projects\?/.test(u)), 'and the project list is not consulted');
});

test('open disputes are read across every page, and only dollars are added', async () => {
  seedStripe();
  stripeState.disputePages = [
    [{ id: 'dp_a', status: 'needs_response', amount: 399, currency: 'usd' }, { id: 'dp_b', status: 'won', amount: 999, currency: 'usd' }],
    [{ id: 'dp_c', status: 'under_review', amount: 1500, currency: 'usd' }, { id: 'dp_d', status: 'needs_response', amount: 500, currency: 'eur' }],
  ];
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const d = r.body.revenue.stripe.disputes;
  assert.strictEqual(stripeState.params.disputes.length, 2, 'the second page was read');
  assert.strictEqual(d.open, 2);
  assert.strictEqual(d.openAmountCents, 399 + 1500, 'euro cents are not added to dollar cents');
  assert.strictEqual(d.openOtherCurrency, 1);
  assert.strictEqual(d.truncated, false);
});

// ===========================================================================
// 7. EVERY STATED PRICE IS WHERE THE LIST SAYS
// ===========================================================================

test('every price in services/statedPrices.js is in its file, at its amount', () => {
  const REPO = path.join(__dirname, '..', '..');
  assert.ok(STATED_PRICES.length >= 8);
  for (const s of STATED_PRICES) {
    const file = path.join(REPO, s.file);
    // A private entry names a file the repository does not carry; only that
    // kind may be absent, and only then is it skipped.
    if (s.private && !fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const m = new RegExp(s.pattern).exec(text);
    assert.ok(m, `${s.id}: the pattern no longer finds a price in ${s.file}. Move the list and the file together.`);
    const found = Number(String(m[s.group]).replace(/,/g, ''));
    assert.strictEqual(found, s.usd, `${s.id}: ${s.file} says ${found}, the list says ${s.usd}`);
  }
  const runtime = STATED_PRICES.find((s) => s.runtime === 'VENUE_PRICE_USD');
  assert.strictEqual(adminRouter.__test.VENUE_PRICE_USD, runtime.usd);
});

test('every Roost trial the repo writes down is in its file, and is the trial checkout gives', () => {
  // A trial is not a Stripe price, so the hub cannot check it; this does.
  // venueBilling.js TRIAL_DAYS is what checkout actually sets.
  const REPO = path.join(__dirname, '..', '..');
  const { STATED_TRIALS } = require('../services/statedPrices');
  const { TRIAL_DAYS } = require('../services/venueBilling');
  assert.ok(STATED_TRIALS.length >= 5);
  for (const t of STATED_TRIALS) {
    const text = fs.readFileSync(path.join(REPO, t.file), 'utf8');
    const m = new RegExp(t.pattern).exec(text);
    assert.ok(m, `${t.id}: the pattern no longer finds a trial in ${t.file}. Move the list and the file together.`);
    assert.strictEqual(Number(m[t.group]), t.days, `${t.id}: ${t.file} says ${m[t.group]} days, the list says ${t.days}`);
    assert.strictEqual(t.days, TRIAL_DAYS, `${t.id}: the list says ${t.days} days and checkout gives ${TRIAL_DAYS}`);
  }
});

test('no stated price names a product Stripe does not sell', () => {
  // The retired $35 venue plan used to sit on this list as the one price
  // nothing could sell. Every product left on it has a Stripe price to be
  // checked against.
  const { PRICE_ENV } = require('../services/statedPrices');
  for (const s of STATED_PRICES) {
    assert.ok(PRICE_ENV[s.product] && PRICE_ENV[s.product][s.plan], `${s.id}: nothing in Stripe sells ${s.product} ${s.plan}`);
  }
});

test('the health block reads the collector from its own rows', async () => {
  handlers = hubHandlers({ collectorMinutesAgo: 20 });
  let r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.body.health.collector.state, 'fresh');
  assert.strictEqual(r.body.health.collector.rows24h, 3000);
  handlers = hubHandlers({ collectorMinutesAgo: 60 * 5 });
  r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.body.health.collector.state, 'late');
  handlers = hubHandlers({ collectorMinutesAgo: null });
  r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.body.health.collector.state, 'stopped');
  assert.strictEqual(r.body.health.collector.latestAt, null);
});

// ===========================================================================
// 8. CROWD DATA: what BestTime's key endpoint says, and the plan the code records
// ===========================================================================

// Every console line written while fn runs, so a test can prove none of them
// carries the key.
async function capturingLogs(fn) {
  const saved = { error: console.error, warn: console.warn, log: console.log };
  const lines = [];
  const grab = (...args) => lines.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' '));
  console.error = grab;
  console.warn = grab;
  console.log = grab;
  try {
    return { result: await fn(), lines: lines.join('\n') };
  } finally {
    console.error = saved.error;
    console.warn = saved.warn;
    console.log = saved.log;
  }
}

function assertNoBestTimeKey(text, what) {
  assert.ok(!text.includes(BT_KEY), `the private key reached ${what}`);
  assert.ok(!text.includes(BT_PUBLIC_KEY), `the public key reached ${what}`);
  assert.ok(!/\b(pri|pub)_[0-9a-f]{8,}/i.test(text), `something shaped like a BestTime key reached ${what}`);
}

test('crowd data with no BestTime key says not connected, asks nothing, and still states the plan', async () => {
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const cd = r.body.crowdData;
  assert.strictEqual(cd.besttime.status, 'not_connected');
  assert.match(cd.besttime.reason, /BESTTIME_API_KEY is not set on the server/);
  for (const field of ['key', 'counters', 'reported']) {
    assert.strictEqual(cd.besttime[field], undefined, `an unread BestTime must not carry ${field}`);
  }
  assert.deepStrictEqual(btCalls, [], 'nothing is asked without a key');
  // The plan beside it is the code's, and says where it came from.
  const line = require('../services/costModel').FIXED_MONTHLY.find((e) => e.id === 'besttime-subscription');
  assert.strictEqual(cd.plan.label, line.label);
  assert.strictEqual(cd.plan.name, 'Pro, Package 100');
  assert.strictEqual(cd.plan.usdPerMonth, line.usd);
  assert.strictEqual(cd.plan.checked, line.checked);
  assert.strictEqual(cd.plan.source, 'backend/services/costModel.js');
  // The subscription was cancelled on 2026-11-25, so the plan goes out as
  // ended, at $0, with no allowance and no cycle or reset worked out from
  // today: a 100-a-month cap that starts again on the 1st would describe a
  // plan that is not running.
  assert.strictEqual(cd.plan.endedOn, '2026-11-25');
  assert.strictEqual(cd.plan.endedOn, line.endedOn);
  assert.strictEqual(cd.plan.usdPerMonth, 0);
  for (const field of ['newVenuesPerMonth', 'cycle', 'cycleEndsOn', 'resetsOn']) {
    assert.strictEqual(cd.plan[field], null, `an ended plan must not carry ${field}`);
  }
  // The collector's rows stay the Health block's one read, not a second one.
  assert.strictEqual(r.body.health.collector.rows24h, 3000);
  assert.strictEqual(log.filter((q) => /COUNT\(DISTINCT date_trunc/.test(q.sql)).length, 1);
});

test('the stated admission cap is the number in the plan name the cost model records', () => {
  const { STATED_PLAN } = require('../services/besttimeAccount');
  const line = require('../services/costModel').FIXED_MONTHLY.find((e) => e.id === STATED_PLAN.costLineId);
  assert.ok(line, 'the cost model no longer carries the BestTime line the plan terms point at');
  const m = /Package\s+(\d+)/.exec(line.label);
  assert.ok(m, `the cost model's plan label "${line.label}" no longer names a package size`);
  assert.strictEqual(Number(m[1]), STATED_PLAN.newVenuesPerMonth,
    'the plan changed in the cost model and not in the stated allowance, or the other way round');
});

test('the cycle dates are worked out from the calendar month, the rule the command-line check prints', () => {
  // The rule a running plan's cycle rows use. The plan itself ended on
  // 2026-11-25, so statedBestTimePlan works out no cycle for it on any day
  // (below); the rule stays for a plan that runs again.
  const { calendarMonthEnd, nextCalendarMonthStart } = require('../services/besttimeAccount');
  const sep = new Date('2026-09-25T13:00:00Z');
  assert.strictEqual(calendarMonthEnd(sep), '2026-09-30');
  assert.strictEqual(nextCalendarMonthStart(sep), '2026-10-01');
  const feb = new Date('2028-02-10T00:00:00Z');
  assert.strictEqual(calendarMonthEnd(feb), '2028-02-29');
  assert.strictEqual(nextCalendarMonthStart(feb), '2028-03-01');
  assert.strictEqual(nextCalendarMonthStart(new Date('2026-12-31T23:59:00Z')), '2027-01-01');
  for (const day of ['2026-09-25T13:00:00Z', '2026-11-30T12:00:00Z', '2026-12-31T23:59:00Z']) {
    const plan = moneyHub.statedBestTimePlan(new Date(day));
    assert.strictEqual(plan.endedOn, '2026-11-25', day);
    assert.deepStrictEqual([plan.newVenuesPerMonth, plan.cycle, plan.cycleEndsOn, plan.resetsOn], [null, null, null, null], day);
  }
  // A running plan (no endedOn on the line, as a new subscription would leave
  // it) gets its cycle from the same rule, through statedBestTimePlan itself
  // (review 2026-11-25: the helpers alone left that wiring untested).
  const { STATED_PLAN } = require('../services/besttimeAccount');
  const line = require('../services/costModel').FIXED_MONTHLY.find((e) => e.id === STATED_PLAN.costLineId);
  const savedEndedOn = line.endedOn;
  delete line.endedOn;
  try {
    const running = moneyHub.statedBestTimePlan(sep);
    assert.deepStrictEqual(
      [running.endedOn, running.newVenuesPerMonth, running.cycle, running.cycleEndsOn, running.resetsOn],
      [null, STATED_PLAN.newVenuesPerMonth, STATED_PLAN.cycle, '2026-09-30', '2026-10-01'],
    );
    const leap = moneyHub.statedBestTimePlan(feb);
    assert.deepStrictEqual([leap.cycleEndsOn, leap.resetsOn], ['2028-02-29', '2028-03-01']);
    assert.strictEqual(moneyHub.statedBestTimePlan(new Date('2026-12-31T23:59:00Z')).resetsOn, '2027-01-01');
  } finally {
    line.endedOn = savedEndedOn;
  }
});

test('crowd data reads the key endpoint once, carries the counters under BestTime\'s names, and never a key', async () => {
  process.env.BESTTIME_API_KEY = BT_KEY;
  bt.body = {
    ...bt.body,
    plan_name: 'Pro Package 100',
    venues_new_remaining: 58,
    subscription_ref: `ref ${BT_KEY}`,
    account_email: 'owner@example.invalid',
  };
  handlers = hubHandlers();
  const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  const b = r.body.crowdData.besttime;
  assert.strictEqual(b.status, 'ok');
  assert.strictEqual(b.cached, false);
  assert.ok(Number.isFinite(Date.parse(b.asOf)));
  assert.deepStrictEqual(b.key, { healthy: true, status: 'OK', valid: true, active: true });
  assert.deepStrictEqual(b.counters, { creditsForecast: 1, creditsQuery: 1 });
  // Plan and quota fields by BestTime's own names, in its order; one carrying
  // the key is withheld whole, and the email and website are not quota fields.
  assert.deepStrictEqual(b.reported, [
    { name: 'plan_name', value: 'Pro Package 100' },
    { name: 'venues_new_remaining', value: 58 },
    { name: 'subscription_ref', withheld: true },
  ]);
  // One read, of the key endpoint, with the key where BestTime wants it.
  assert.strictEqual(btCalls.length, 1);
  assert.strictEqual(btCalls[0].url, `https://besttime.app/api/v1/keys/${BT_KEY}`);
  assert.strictEqual(btCalls[0].method, 'GET');
  // And nowhere else: not in the payload, not in a log line.
  assertNoBestTimeKey(r.text, 'the payload');
  assertNoBestTimeKey(lines, 'the log');
  assert.ok(!r.text.includes('example.invalid'), 'the key\'s website restriction and the account email are not quota fields');
});

test('a key BestTime answers for but calls invalid reads as not working, with the three fields it sent', async () => {
  process.env.BESTTIME_API_KEY = BT_KEY;
  bt.body = { ...bt.body, status: 'Error', valid: false, active: true };
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.body.crowdData.besttime.status, 'ok', 'BestTime answered, so the read is ok and the key is what is not');
  assert.deepStrictEqual(r.body.crowdData.besttime.key, { healthy: false, status: 'Error', valid: false, active: true });
});

test('a BestTime failure is a reason in our words, with no numbers, no key and none of BestTime\'s text', async () => {
  const cases = [
    {
      set: () => { bt.mode = 'status'; bt.status = 403; bt.body = { api_key_private: BT_KEY, message: `Key ${BT_KEY} blocked for abuse` }; },
      reason: /^BestTime refused the key \(403\): a rejected key or account, or its guard after a burst of calls\.$/,
    },
    {
      set: () => { bt.mode = 'status'; bt.status = 401; bt.body = { message: 'Unauthorized key' }; },
      reason: /^BestTime refused the key \(401\)\. BESTTIME_API_KEY needs checking\.$/,
    },
    {
      set: () => { bt.mode = 'status'; bt.status = 503; bt.body = { message: 'upstream exploded' }; },
      reason: /^BestTime answered 503, a fault on its side\.$/,
    },
    {
      set: () => { bt.mode = 'status'; bt.status = 429; bt.body = { message: 'slow down' }; },
      reason: /^BestTime is rate limiting this key \(429\)\.$/,
    },
    {
      set: () => { bt.mode = 'text'; },
      reason: /^BestTime answered, but not with the JSON its key endpoint sends\.$/,
    },
    {
      set: () => {
        bt.mode = 'throw';
        bt.error = new TypeError(`fetch failed: https://besttime.app/api/v1/keys/${BT_KEY}`);
        bt.error.cause = { code: 'ECONNRESET' };
      },
      reason: /^The request to BestTime failed \(ECONNRESET\)\.$/,
    },
    {
      set: () => {
        bt.mode = 'throw';
        bt.error = new DOMException(`timed out reading /api/v1/keys/${BT_KEY}`, 'TimeoutError');
      },
      reason: /^BestTime did not answer in time\.$/,
    },
  ];
  for (const c of cases) {
    resetBt();
    moneyHub.__test.resetCache();
    process.env.BESTTIME_API_KEY = BT_KEY;
    handlers = hubHandlers();
    c.set();
    const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
    assert.strictEqual(r.status, 200, r.text);
    const b = r.body.crowdData.besttime;
    assert.strictEqual(b.status, 'error', r.text);
    assert.match(b.reason, c.reason);
    for (const field of ['key', 'counters', 'reported']) {
      assert.strictEqual(b[field], undefined, `a failed BestTime read carried ${field}`);
    }
    assertNoBestTimeKey(r.text, `the payload on "${b.reason}"`);
    assertNoBestTimeKey(lines, `the log on "${b.reason}"`);
    assert.ok(!/blocked for abuse|upstream exploded|Unauthorized key|slow down|maintenance|fetch failed|timed out reading/.test(r.text + lines),
      `BestTime's own words, or a fetch error's, reached the hub on "${b.reason}"`);
  }
});

test('the BestTime answer is held like the vendor reads: five minutes after a good one, one after a failure', async () => {
  process.env.BESTTIME_API_KEY = BT_KEY;
  handlers = hubHandlers();
  const first = await req('GET', '/api/admin/money');
  assert.strictEqual(first.body.crowdData.besttime.cached, false);
  const second = await req('GET', '/api/admin/money?refresh=1');
  assert.strictEqual(second.body.crowdData.besttime.cached, true, 'a refresh is honoured only once the answer is a minute old');
  assert.strictEqual(btCalls.length, 1);
  moneyHub.__test.ageCache(moneyHub.__test.EXTERNAL_TTL_MS);
  const third = await req('GET', '/api/admin/money');
  assert.strictEqual(third.body.crowdData.besttime.cached, false, 'five minutes on, BestTime is asked again');
  assert.strictEqual(btCalls.length, 2);

  resetBt();
  moneyHub.__test.resetCache();
  bt.mode = 'status';
  bt.status = 502;
  await req('GET', '/api/admin/money');
  const held = await req('GET', '/api/admin/money');
  assert.strictEqual(held.body.crowdData.besttime.cached, true, 'a failure is held too, so a reload is not a retry storm');
  assert.strictEqual(btCalls.length, 1);
  moneyHub.__test.ageCache(moneyHub.__test.EXTERNAL_FAIL_TTL_MS);
  await req('GET', '/api/admin/money');
  assert.strictEqual(btCalls.length, 2, 'a minute on, a failure is asked about again');
  assert.ok(moneyHub.__test.cacheKeys().includes(moneyHub.__test.besttimeCacheKey()));
});

// ===========================================================================
// 9. THE MODEL: what makes the numbers, and how the served ones are doing
// ===========================================================================

// 261 of 412 venue-hours within one band: 63.35%, shown as 63.3; 169 of them
// at the exact band: 41.02%, shown as 41.0. 300 of the 412 pairs the venue's
// own curve made, the other 112 the trained model.
const MEASURED = { served: 1280, matched: 412, days: 26, within_one_band: 261, exact_band: 169, from_curve: 300, versions: ['2.6.0-starling', '2.6.0-starling+curve_offset'] };
const servedChecks = () => log.filter((q) => /FROM served_predictions sp/.test(q.sql));

test('the model block: the loaded version, within one band from the database with its sample, the goal and the gap', async () => {
  handlers = hubHandlers({ accuracy: MEASURED });
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const m = r.body.model;
  assert.deepStrictEqual(m.version, { status: 'ok', value: '2.6.0-starling', source: 'loaded', loaded: true });
  const a = m.accuracy;
  assert.strictEqual(a.status, 'ok');
  assert.strictEqual(a.cached, false);
  assert.strictEqual(a.windowDays, 30);
  assert.strictEqual(a.served, 1280);
  assert.strictEqual(a.matched, 412);
  assert.strictEqual(a.days, 26);
  assert.strictEqual(a.enough, true);
  assert.strictEqual(a.minSample, 100);
  assert.strictEqual(a.minDays, 5);
  assert.strictEqual(a.withinOneBand, 261);
  assert.strictEqual(a.percent, 63.3);
  // The exact band on the same pairs, so the share is never read alone.
  assert.strictEqual(a.exactBand, 169);
  assert.strictEqual(a.exactPercent, 41);
  assert.strictEqual(a.fromCurve, 300, 'how many of the pairs the curve made, so the card can say what was scored');
  assert.deepStrictEqual(a.versions, ['2.6.0-starling', '2.6.0-starling+curve_offset']);
  assert.deepStrictEqual(m.goal, { percent: 85, metric: 'within_one_band' });
  assert.strictEqual(m.gapPoints, 21.7);
  assert.deepStrictEqual(m.bands, [
    { label: 'Quiet', upTo: 20 },
    { label: 'Not Busy', upTo: 39 },
    { label: 'Steady', upTo: 69 },
    { label: 'Busy', upTo: 84 },
    { label: 'Packed', upTo: null },
  ]);
  assert.deepStrictEqual(m.cache, { ttlSeconds: 3600 });
  // The stub predictor names no switches, so the arithmetic is not claimed.
  assert.deepStrictEqual(m.serving, { mode: null, nowcast: null });
  // Asked the window, crowdEngine's cuts, the pairing window and the label
  // quarantine's windows (services/labelQuarantine.json), and nothing else.
  const q = servedChecks();
  assert.strictEqual(q.length, 1);
  assert.deepStrictEqual(q[0].params, [30, [20, 39, 69, 84], 3, ['2026-10-23'], ['2026-11-25']]);
  // The blended training figure is not this and appears nowhere in it.
  assert.ok(!/85\.1|87\.3/.test(JSON.stringify(m)), 'the blended training figure reached the model block');
});

test('under the minimum the share is withheld, count and all, so no noisy percentage can be printed', async () => {
  assert.strictEqual(moneyHub.__test.MODEL_MIN_SAMPLE, 100);
  assert.strictEqual(moneyHub.__test.MODEL_MIN_DAYS, 5);
  const cases = [
    [{ served: 300, matched: 99, days: 12, within_one_band: 99, exact_band: 60, from_curve: 99, versions: [] }, false, 'one venue-hour short'],
    [{ served: 900, matched: 400, days: 4, within_one_band: 300, exact_band: 120, from_curve: 0, versions: [] }, false, 'plenty of venue-hours, too few days'],
    [{ served: 0, matched: 0, days: 0, within_one_band: 0, exact_band: 0, from_curve: 0, versions: [] }, false, 'nothing paired at all'],
    [{ served: 400, matched: 100, days: 5, within_one_band: 62, exact_band: 31, from_curve: 100, versions: [] }, true, 'exactly at both floors'],
  ];
  for (const [row, enough, why] of cases) {
    moneyHub.__test.resetCache();
    handlers = hubHandlers({ accuracy: row });
    const r = await req('GET', '/api/admin/money');
    const a = r.body.model.accuracy;
    assert.strictEqual(a.status, 'ok', why);
    assert.strictEqual(a.enough, enough, why);
    assert.strictEqual(a.matched, row.matched, why);
    assert.strictEqual(a.days, row.days, why);
    assert.strictEqual(a.served, row.served, why);
    // What made the pairs says nothing of how well they did, so it stands.
    assert.strictEqual(a.fromCurve, row.from_curve, why);
    if (enough) {
      assert.strictEqual(a.percent, 62, why);
      assert.strictEqual(a.withinOneBand, 62, why);
      assert.strictEqual(a.exactPercent, 31, why);
      assert.strictEqual(a.exactBand, 31, why);
      assert.strictEqual(r.body.model.gapPoints, 23, why);
    } else {
      assert.strictEqual(a.percent, null, why);
      assert.strictEqual(a.withinOneBand, null, `${why}: the count would let anyone work the share out`);
      assert.strictEqual(a.exactPercent, null, why);
      assert.strictEqual(a.exactBand, null, `${why}: the exact count is withheld with the rest`);
      assert.strictEqual(r.body.model.gapPoints, null, why);
    }
  }
});

// Review of the public copy (2026-10-06): within one band alone flatters a
// forecast that always names the same level. MODEL-METRICS.md measured a
// constant "Not Busy" at 75.8% within one band and 14.4% exact on live
// readings, so the check reports both, from the same pairs.
test('the exact band comes from the same pairs as within one, so a forecast that hedges shows as one', async () => {
  const hedge = { served: 1000, matched: 1000, days: 8, within_one_band: 758, exact_band: 144, from_curve: 0, versions: [] };
  const a = await moneyHub.readServedBandAccuracy({ query: async () => ({ rows: [hedge] }) }, { cuts: [20, 39, 69, 84] });
  assert.strictEqual(a.percent, 75.8);
  assert.strictEqual(a.exactPercent, 14.4, 'the figure that gives the hedge away');
  assert.strictEqual(a.exactBand, 144);
  // An exact count can never pass the within-one count it is part of.
  const odd = await moneyHub.readServedBandAccuracy({ query: async () => ({ rows: [{ ...hedge, exact_band: 900 }] }) }, { cuts: [20, 39, 69, 84] });
  assert.strictEqual(odd.exactBand, 758);
  assert.strictEqual(odd.exactPercent, 75.8);
});

test('the served-forecast check is held for an hour, not the five minutes a vendor read is', async () => {
  handlers = hubHandlers({ accuracy: MEASURED });
  const first = await req('GET', '/api/admin/money');
  assert.strictEqual(first.body.model.accuracy.cached, false);
  moneyHub.__test.ageCache(moneyHub.__test.EXTERNAL_TTL_MS + 1000);
  const second = await req('GET', '/api/admin/money');
  assert.strictEqual(second.body.model.accuracy.cached, true, 'past the vendor hold, the check is still held');
  assert.strictEqual(servedChecks().length, 1);
  moneyHub.__test.ageCache(moneyHub.__test.MODEL_TTL_MS);
  const third = await req('GET', '/api/admin/money');
  assert.strictEqual(third.body.model.accuracy.cached, false, 'an hour on, it is checked again');
  assert.strictEqual(servedChecks().length, 2);
  assert.ok(moneyHub.__test.cacheKeys().includes(moneyHub.__test.modelAccuracyCacheKey(30, [20, 39, 69, 84])));
});

test('a check the database could not finish is an error with no figure and no gap, and the rest stands', async () => {
  handlers = hubHandlers({ accuracy: new Error('canceling statement due to statement timeout') });
  const { result: r } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  const m = r.body.model;
  assert.strictEqual(m.accuracy.status, 'error');
  assert.match(m.accuracy.reason, /did not finish the check of served forecasts/);
  for (const field of ['percent', 'matched', 'withinOneBand', 'served', 'fromCurve', 'exactBand', 'exactPercent']) {
    assert.strictEqual(m.accuracy[field], undefined, `a failed check carried ${field}`);
  }
  assert.strictEqual(m.gapPoints, null);
  assert.deepStrictEqual(m.goal, { percent: 85, metric: 'within_one_band' }, 'the goal is a stated target and stands either way');
  assert.strictEqual(m.version.value, '2.6.0-starling', 'the version is its own read');
  assert.strictEqual(r.body.health.collector.status, 'ok');
});

test('with no model loaded, the version is the artifact on disk, labelled as not loaded', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moneyhub-model-'));
  try {
    const meta = path.join(dir, 'model_metadata.json');
    fs.writeFileSync(meta, JSON.stringify({ model_version: '9.9.9-fixture', training_metrics: { within_15: 87.3 } }));
    handlers = hubHandlers();
    const notLoaded = { predictionCoverage: () => ({ modelLoaded: false, modelVersion: null }) };
    const h = await moneyHub.buildMoneyHub({ db: pool, predictor: notLoaded, modelMetaPath: meta });
    assert.deepStrictEqual(h.model.version, { status: 'ok', value: '9.9.9-fixture', source: 'artifact', loaded: false });
    assert.ok(!/87\.3/.test(JSON.stringify(h.model)), 'only the version is read from the artifact');

    const missing = await moneyHub.buildMoneyHub({ db: pool, predictor: notLoaded, modelMetaPath: path.join(dir, 'absent.json') });
    assert.strictEqual(missing.model.version.status, 'error');
    assert.strictEqual(missing.model.version.value, null);
    assert.match(missing.model.version.reason, /no model_metadata\.json to read a version from/);

    fs.writeFileSync(meta, JSON.stringify({ best_model: 'xgboost' }));
    const unnamed = await moneyHub.buildMoneyHub({ db: pool, predictor: notLoaded, modelMetaPath: meta });
    assert.strictEqual(unnamed.model.version.status, 'error');
    assert.match(unnamed.model.version.reason, /names no version/);

    // A loaded model wins over the file, whatever the file says.
    const loaded = await moneyHub.buildMoneyHub({
      db: pool,
      predictor: { predictionCoverage: () => ({ modelLoaded: true, modelVersion: '2.6.0-starling' }) },
      modelMetaPath: meta,
    });
    assert.deepStrictEqual(loaded.model.version, { status: 'ok', value: '2.6.0-starling', source: 'loaded', loaded: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Review of the public copy (2026-10-06): prediction_method 'ml' is the
// venue's own curve and live readings in curve_offset mode, where no model
// runs, so the card is told which arithmetic is serving.
test('the model block says which arithmetic makes the numbers, from the predictor\'s own switches', async () => {
  handlers = hubHandlers();
  const curve = { predictionCoverage: () => ({ modelLoaded: true, modelVersion: '2.6.0-starling', serveMode: 'curve_offset', nowcastEnabled: true }) };
  let h = await moneyHub.buildMoneyHub({ db: pool, predictor: curve });
  assert.deepStrictEqual(h.model.serving, { mode: 'curve_offset', nowcast: true });
  assert.strictEqual(h.model.version.value, '2.6.0-starling', 'the version is still read, loaded and not serving');
  const model = { predictionCoverage: () => ({ modelLoaded: true, modelVersion: '2.6.0-starling', serveMode: 'model', nowcastEnabled: false }) };
  h = await moneyHub.buildMoneyHub({ db: pool, predictor: model });
  assert.deepStrictEqual(h.model.serving, { mode: 'model', nowcast: false });
  // The November retrain's mix is a mode the hub names, not one it drops.
  const mix = { predictionCoverage: () => ({ modelLoaded: true, modelVersion: '2.6.0-starling', serveMode: 'model_when_fresh', nowcastEnabled: true }) };
  h = await moneyHub.buildMoneyHub({ db: pool, predictor: mix });
  assert.deepStrictEqual(h.model.serving, { mode: 'model_when_fresh', nowcast: true });
  // A mode this file does not know, or a predictor that throws, claims nothing.
  assert.deepStrictEqual(moneyHub.__test.readServing({ predictor: { predictionCoverage: () => ({ serveMode: 'other', nowcastEnabled: 'yes' }) } }), { mode: null, nowcast: null });
  const { result } = await capturingLogs(async () => moneyHub.__test.readServing({ predictor: { predictionCoverage: () => { throw new Error('not ready'); } } }));
  assert.deepStrictEqual(result, { mode: null, nowcast: null });
});

test('the band ladder is crowdEngine\'s own, and a score\'s band is how many cuts it exceeds', () => {
  const { getLabel } = require('../services/crowdEngine');
  const ladder = moneyHub.crowdBandLadder();
  // The ladder scripts/ml/MODEL-METRICS.md scores its band table on (re-cut 2026-08-28).
  assert.deepStrictEqual(ladder.cuts, [20, 39, 69, 84]);
  const names = ladder.bands.map((b) => b.label);
  for (let s = 0; s <= 100; s += 1) {
    const band = ladder.cuts.filter((c) => s > c).length;
    assert.strictEqual(names[band], getLabel(s), `score ${s} lands in a different band than the card prints`);
  }
});

test('the check pairs forecasts made from a venue\'s own data with live readings of the same venue and hour, once per venue-hour', () => {
  const sql = moneyHub.SERVED_BAND_ACCURACY_SQL.replace(/\s+/g, ' ');
  assert.match(sql, /sp\.prediction_method = 'ml'/, 'only forecasts made from a venue\'s own data, never the rule engine\'s');
  assert.match(sql, /t\.label_source = 'live'/, 'only readings that are observations, never the vendor\'s forecast');
  assert.match(sql, /t\.collection_mode = 'realtime'/);
  assert.match(sql, /t\.day_of_week = s\.local_day AND t\.hour = s\.local_hour/, 'the same weekday and hour');
  assert.match(sql, /t\.collected_at BETWEEN s\.served_at - make_interval\(hours => \$3::int\) AND s\.served_at \+ make_interval\(hours => \$3::int\)/,
    'inside the window where that weekday and hour can only be the same day');
  assert.match(sql, /DISTINCT ON \(t\.venue_id, t\.observed_date, t\.hour\)/, 'one pair per venue and hour');
  assert.match(sql, /abs\(b\.served_band - b\.observed_band\) <= 1/, 'within one band, not the exact band');
  // And the exact band on the same pairs, counted beside it.
  assert.match(sql, /COUNT\(\*\) FILTER \(WHERE b\.served_band = b\.observed_band\)::int AS exact_band/);
  // prediction_method 'ml' is the curve's number in curve_offset mode; the
  // row's version says which, so the pairs are split by it. strpos, since a
  // LIKE pattern's _ matches any character.
  assert.match(sql, /COUNT\(\*\) FILTER \(WHERE strpos\(p\.model_version, '\+curve_offset'\) > 0\)::int AS from_curve/);
  // The qualifier searched for is the one the predictor writes, and only the
  // curve writes it.
  const I = mlPredictor._internals;
  assert.ok(I.servedModelVersion('2.6.0-starling', true, null).includes('+curve_offset'));
  assert.ok(I.servedModelVersion('2.6.0-starling', true, { bucket: 1 }).includes('+curve_offset'));
  assert.ok(!I.servedModelVersion('2.6.0-starling', false, { bucket: 1 }).includes('+curve_offset'), 'the nowcast on the model\'s number is still the model\'s');
  assert.ok(!/\$\{/.test(moneyHub.SERVED_BAND_ACCURACY_SQL), 'static, so the sqlParameterTypes suite prepares it');
  // The label quarantine (services/labelQuarantine.json): a live row dated
  // inside a window is the provider's forecast, so it is never a reading here.
  assert.match(sql, /AND NOT EXISTS \(SELECT 1 FROM unnest\(\$4::date\[\], \$5::date\[\]\) AS q\(from_date, through_date\) WHERE t\.observed_date BETWEEN q\.from_date AND q\.through_date\)/);
  // The pairing window is short of the week that separates two of the same
  // weekday and hour, by a wide margin.
  assert.ok(moneyHub.__test.MODEL_PAIR_WINDOW_HOURS * 2 < 7 * 24);
});

// What answered: the week's serves, by what answered each, from
// served_predictions. Sorted as the statement sorts them, most served first.
// 1,290 of the 1,310 'ml' serves the venue's own curve made.
const COVERAGE = [
  { method: 'ml', served: 1310, venues: 80, from_curve: 1290 },
  { method: 'rule_engine_no_baseline', served: 1204, venues: 212, from_curve: 0 },
  { method: 'owner_report', served: 40, venues: 3, from_curve: 0 },
  { method: 'rule_engine_fallback', served: 12, venues: 9, from_curve: 0 },
  { method: 'unknown', served: 3, venues: 2, from_curve: 0 },
];
const coverageChecks = () => log.filter((q) => /AS method, COUNT\(\*\)::int AS served/.test(q.sql));

test('what answered: the week\'s serves by what answered them, the share from a venue\'s own data split by what made it, the most common fallback', async () => {
  handlers = hubHandlers({ accuracy: MEASURED, coverage: COVERAGE });
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const c = r.body.model.coverage;
  assert.strictEqual(c.status, 'ok');
  assert.strictEqual(c.cached, false);
  assert.strictEqual(c.windowDays, 7);
  // Every serve counted once, the ones with no method recorded included.
  assert.strictEqual(c.total, 2569);
  assert.strictEqual(c.ml, 1310);
  assert.strictEqual(c.mlFromCurve, 1290, 'the curve made these; the other 20 the trained model made');
  assert.strictEqual(c.mlPercent, 51);
  assert.deepStrictEqual(c.byMethod, COVERAGE.map((m) => ({ method: m.method, served: m.served, venues: m.venues })));
  assert.deepStrictEqual(c.topFallback, { method: 'rule_engine_no_baseline', served: 1204, venues: 212 });
  // Asked the window and the ceiling on methods, once, beside the accuracy
  // check, which still scores serves made from a venue's own data only.
  const q = coverageChecks();
  assert.strictEqual(q.length, 1);
  assert.deepStrictEqual(q[0].params, [7, 20]);
  assert.strictEqual(r.body.model.accuracy.percent, 63.3);
  assert.strictEqual(servedChecks().length, 1, 'the coverage read is not mistaken for the accuracy check');
});

test('the owner\'s report and an unrecorded method are never the fallback, and a quiet week has no share', async () => {
  let c = await moneyHub.readModelCoverage({
    query: async () => ({ rows: [
      { method: 'owner_report', served: 500, venues: 4 },
      { method: 'unknown', served: 400, venues: 30 },
      { method: 'ml', served: 100, venues: 20 },
      { method: 'rule_engine', served: 5, venues: 5 },
    ] }),
  });
  assert.deepStrictEqual(c.topFallback, { method: 'rule_engine', served: 5, venues: 5 });
  assert.strictEqual(c.total, 1005);
  assert.strictEqual(c.mlPercent, 10);
  assert.strictEqual(c.mlFromCurve, 0, 'a row with no curve count is no curve serves');

  c = await moneyHub.readModelCoverage({ query: async () => ({ rows: [{ method: 'ml', served: 42, venues: 7, from_curve: 42 }] }) });
  assert.strictEqual(c.topFallback, null, 'every serve came from a venue\'s own data');
  assert.strictEqual(c.mlPercent, 100);
  assert.strictEqual(c.mlFromCurve, 42);

  // A curve count larger than the serves it is part of is held to them.
  c = await moneyHub.readModelCoverage({ query: async () => ({ rows: [{ method: 'ml', served: 10, venues: 2, from_curve: 11 }] }) });
  assert.strictEqual(c.mlFromCurve, 10);

  c = await moneyHub.readModelCoverage({ query: async () => ({ rows: [] }) });
  assert.strictEqual(c.total, 0);
  assert.strictEqual(c.mlPercent, null, 'nothing served is no share, not 0%');
  assert.strictEqual(c.topFallback, null);
  assert.strictEqual(c.mlFromCurve, 0);
});

test('the coverage read is held for the hour with the check, and a failure is words with no numbers', async () => {
  handlers = hubHandlers({ accuracy: MEASURED, coverage: COVERAGE });
  await req('GET', '/api/admin/money');
  moneyHub.__test.ageCache(moneyHub.__test.EXTERNAL_TTL_MS + 1000);
  const held = await req('GET', '/api/admin/money');
  assert.strictEqual(held.body.model.coverage.cached, true);
  assert.strictEqual(coverageChecks().length, 1);
  moneyHub.__test.ageCache(moneyHub.__test.MODEL_TTL_MS);
  await req('GET', '/api/admin/money');
  assert.strictEqual(coverageChecks().length, 2, 'an hour on, it is counted again');
  assert.ok(moneyHub.__test.cacheKeys().includes(moneyHub.__test.modelCoverageCacheKey(7)));
  assert.ok(moneyHub.__test.cacheKeys().includes(moneyHub.__test.modelAccuracyCacheKey(30, [20, 39, 69, 84])),
    'the coverage answer does not push the accuracy answer out of the hold');

  moneyHub.__test.resetCache();
  handlers = hubHandlers({ accuracy: MEASURED, coverage: new Error('canceling statement due to statement timeout') });
  const { result: r } = await capturingLogs(() => req('GET', '/api/admin/money'));
  const c = r.body.model.coverage;
  assert.strictEqual(c.status, 'error');
  assert.match(c.reason, /did not finish counting what answered each forecast served/);
  for (const field of ['total', 'ml', 'mlFromCurve', 'mlPercent', 'byMethod', 'topFallback']) {
    assert.strictEqual(c[field], undefined, `a failed read carried ${field}`);
  }
  assert.strictEqual(r.body.model.accuracy.status, 'ok', 'the accuracy check is its own read');
});

test('the coverage statement counts cards served, names nobody, and is static', () => {
  const sql = moneyHub.MODEL_COVERAGE_SQL.replace(/\s+/g, ' ');
  assert.match(sql, /FROM served_predictions sv WHERE sv\.served_at >= NOW\(\) - make_interval\(days => \$1::int\)/);
  assert.match(sql, /COALESCE\(sv\.prediction_method, 'unknown'\) AS method/);
  assert.match(sql, /GROUP BY 1/);
  assert.match(sql, /LIMIT \$2::int/);
  assert.match(sql, /COUNT\(\*\) FILTER \(WHERE strpos\(sv\.model_version, '\+curve_offset'\) > 0\)::int AS from_curve/,
    'the serves the curve made, by the qualifier mlPredictor writes on them');
  assert.ok(!/user_id/.test(sql), 'who was served is not read');
  assert.ok(!/sp\b/.test(sql), 'the accuracy check\'s alias would make the two reads indistinguishable in a log');
  assert.ok(!moneyHub.MODEL_COVERAGE_SQL.includes('${'), 'static, so the sqlParameterTypes suite prepares it');
});

// ===========================================================================
// 10. ONLY YOU CAN DO THESE: the operator's own steps
// ===========================================================================

// Fake, and built at runtime like the keys at the top, so nothing here reads
// as a real credential. Each is distinctive enough that finding it anywhere in
// a response or a log line can only mean it leaked.
const DB_PUBLIC_HOST = ['moneyhub-fixture', 'proxy', 'example', 'invalid'].join('.');
const DB_PRIVATE_HOST = ['moneyhub-fixture-db', 'railway', 'internal'].join('.');
const DB_USER = ['moneyhub', 'fixture', 'user'].join('_');
const DB_PASSWORD = ['pw', 'moneyhub', 'f1xture', 'q9z7'].join('_');
const DB_NAME = ['moneyhub', 'fixture', 'db'].join('_');
const DB_PORT = '47913';
const WEBHOOK_SECRET = ['rcwh', 'moneyhub', 'fixture', '0123456789abcdef'].join('_');
const SENTRY_DSN_FAKE = ['https://', 'e'.repeat(32), '@', 'o0.ingest.example.invalid/0'].join('');
// An endpoint signing secret's shape, and a Resend one: whsec_ and the standard
// base64 of 24 different bytes.
const STRIPE_HOOK_FAKE = ['whsec', 'moneyhub', 'fixture', 'stripe', '0123456789'].join('_');
const RESEND_HOOK_BYTES = Buffer.from(Array.from({ length: 24 }, (_, i) => (i * 37 + 11) % 256)).toString('base64');
const RESEND_HOOK_FAKE = ['whsec', RESEND_HOOK_BYTES].join('_');
const dbUrl = (host) => ['postgresql://', DB_USER, ':', DB_PASSWORD, '@', host, ':', DB_PORT, '/', DB_NAME].join('');

// The command the database step offers, word for word, as the operator will
// paste it.
const PRIVATE_NETWORK_FIX = 'railway variables --service Flock-app- --set PGHOST=postgres.railway.internal --set PGPORT=5432';

const OWNER_STEP_IDS = [
  'database_private_network', 'revenuecat_project_figures', 'revenuecat_webhook', 'stripe_webhook', 'email_events_webhook',
  'expense_list', 'maptiler_service_token', 'error_reporting', 'sales_tax',
  'paid_apps_agreement', 'small_business_program', 'subscription_review_screenshot', 'apple_organization_account',
  'app_privacy_crash_data', 'eu_trader_status', 'maptiler_keys_locked',
];
const ownerStep = (body, id) => body.ownerActions.items.find((s) => s.id === id);
const roundTrips = () => log.filter((q) => q.sql === 'SELECT 1').length;
const aBill = { id: 1, vendor: 'Example Tool', product: 'Team', kind: 'tooling', amount_cents: 2000, cadence: 'monthly' };

test('with nothing set, every step the server checks reads to do, and the database step carries its fix and a timed round trip', async () => {
  process.env.PGHOST = DB_PUBLIC_HOST;
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const oa = r.body.ownerActions;
  assert.deepStrictEqual(oa.items.map((s) => s.id), OWNER_STEP_IDS);

  const db = ownerStep(r.body, 'database_private_network');
  assert.strictEqual(db.checkedBy, 'server');
  assert.strictEqual(db.state, 'todo');
  assert.strictEqual(db.network, 'public');
  assert.strictEqual(db.via, 'PGHOST');
  assert.strictEqual(db.fix, PRIVATE_NETWORK_FIX);
  assert.strictEqual(moneyHub.__test.DB_PRIVATE_NETWORK_FIX, PRIVATE_NETWORK_FIX);
  assert.match(db.words, /^PGHOST names no railway\.internal address, so every query travels through Railway's public proxy\./);
  // One SELECT 1, timed, on a connection checked out of the pool.
  assert.strictEqual(db.roundTrip.status, 'ok');
  assert.ok(Number.isFinite(db.roundTrip.ms) && db.roundTrip.ms >= 0, `round trip ${db.roundTrip.ms}`);
  assert.ok(Number.isFinite(Date.parse(db.roundTrip.asOf)));
  assert.strictEqual(db.roundTrip.cached, false);
  assert.strictEqual(roundTrips(), 1);

  for (const [id, words] of [
    ['revenuecat_project_figures', /^REVENUECAT_V2_SECRET_API_KEY is not set, so RevenueCat's project-wide figures and the offering are not read\. In RevenueCat, open Project settings, then API keys/],
    ['revenuecat_webhook', /^REVENUECAT_WEBHOOK_SECRET is not set to a usable value, 16 characters or more, so the server refuses every webhook RevenueCat sends\..*The server cannot see RevenueCat's side\.$/],
    ['expense_list', /^The expense list is empty, .*Paste the list into Import a list, at the bottom of the Expense list card\.$/],
    // Not "nothing sends an alert": utils/serverFault.js counts the 500s and a
    // burst raises an ops alert without Sentry.
    ['error_reporting', /^SENTRY_DSN is not set\. Server errors reach the Railway logs, and 10 of them in 15 minutes, or a background job that stops, raises an ops alert\./],
  ]) {
    const s = ownerStep(r.body, id);
    assert.strictEqual(s.checkedBy, 'server', id);
    assert.strictEqual(s.state, 'todo', id);
    assert.match(s.words, words, id);
    assert.strictEqual(s.fix, null, `${id} offered a command it does not have`);
  }
  assert.strictEqual(ownerStep(r.body, 'error_reporting').optional, true);
  assert.strictEqual(ownerStep(r.body, 'revenuecat_project_figures').lastRead, null, 'no key, so nothing to say about a read with it');
  for (const id of ['revenuecat_project_figures', 'revenuecat_webhook']) {
    assert.deepStrictEqual(ownerStep(r.body, id).link, { href: 'https://app.revenuecat.com/', text: 'RevenueCat' });
  }
  // Neither webhook has a secret, so both read to do, with the route's words.
  assert.strictEqual(ownerStep(r.body, 'stripe_webhook').state, 'todo');
  assert.match(ownerStep(r.body, 'stripe_webhook').words, /^Neither STRIPE_SECRET_KEY nor STRIPE_WEBHOOK_SECRET is set, so web checkout stays off \(it needs both\)/);
  assert.strictEqual(ownerStep(r.body, 'email_events_webhook').state, 'todo');
  assert.match(ownerStep(r.body, 'email_events_webhook').words, /^RESEND_WEBHOOK_SECRET is not set, so POST \/api\/email-events refuses every event Resend sends: /);
  // MapTiler's meter has no token, so it reads to do with the page to make one,
  // and MapTiler was not asked.
  const meter = ownerStep(r.body, 'maptiler_service_token');
  assert.strictEqual(meter.checkedBy, 'server');
  assert.strictEqual(meter.state, 'todo');
  assert.strictEqual(meter.lastRead, null);
  assert.match(meter.words, /^MAPTILER_SERVICE_TOKEN is not set, so the hub cannot read how many map sessions and API requests this billing period has used, or warn before the \$20 spending limit turns every map off\./);
  assert.deepStrictEqual(meter.link, { href: 'https://cloud.maptiler.com/account/credentials/', text: 'MapTiler credentials' });
  assert.strictEqual(r.body.costs.maptilerUsage.status, 'unset');
  assert.strictEqual(mtCalls.length, 0, 'no token, so MapTiler was not asked');
  // Seven required steps to do and two optional ones (error reporting, sales
  // tax), counted apart.
  assert.deepStrictEqual(oa.counts, { todo: 7, optionalTodo: 2, done: 0, unknown: 0, checkYourself: 7 });

  // A good round trip is held for the vendor reads' five minutes: a reload
  // and an early refresh reuse it rather than ping the database again.
  const again = await req('GET', '/api/admin/money?refresh=1');
  assert.strictEqual(ownerStep(again.body, 'database_private_network').roundTrip.cached, true);
  assert.strictEqual(roundTrips(), 1);
  assert.ok(moneyHub.__test.cacheKeys().includes(moneyHub.__test.databaseRoundTripCacheKey()));
  moneyHub.__test.ageCache(moneyHub.__test.EXTERNAL_TTL_MS);
  const later = await req('GET', '/api/admin/money');
  assert.strictEqual(ownerStep(later.body, 'database_private_network').roundTrip.cached, false);
  assert.strictEqual(roundTrips(), 2, 'five minutes on, it is timed again');
});

test('each step reads done once it is in place, and a v2 key is judged with what RevenueCat did with it', async () => {
  process.env.PGHOST = DB_PRIVATE_HOST;
  process.env.REVENUECAT_V2_SECRET_API_KEY = RC_V2_KEY;
  process.env.REVENUECAT_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.SENTRY_DSN = SENTRY_DSN_FAKE;
  seedStripe();
  process.env.STRIPE_WEBHOOK_SECRET = STRIPE_HOOK_FAKE;
  process.env.RESEND_WEBHOOK_SECRET = RESEND_HOOK_FAKE;
  process.env.MAPTILER_SERVICE_TOKEN = MT_TOKEN;
  expenseRows = [aBill];
  handlers = hubHandlers();
  let r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const db = ownerStep(r.body, 'database_private_network');
  assert.strictEqual(db.state, 'done');
  assert.strictEqual(db.network, 'private');
  assert.strictEqual(db.via, 'PGHOST');
  assert.strictEqual(db.fix, null, 'nothing to fix, so no command');
  assert.strictEqual(db.words, 'PGHOST names a railway.internal address, so every query stays on Railway\'s private network.');
  for (const id of ['revenuecat_project_figures', 'revenuecat_webhook', 'stripe_webhook', 'email_events_webhook', 'expense_list', 'maptiler_service_token', 'error_reporting']) {
    assert.strictEqual(ownerStep(r.body, id).state, 'done', id);
  }
  assert.strictEqual(ownerStep(r.body, 'maptiler_service_token').lastRead, 'read');
  assert.match(ownerStep(r.body, 'maptiler_service_token').words, /^MAPTILER_SERVICE_TOKEN is set, so the hub reads this billing period's map sessions and API requests from MapTiler/);
  assert.match(ownerStep(r.body, 'revenuecat_webhook').words,
    /^REVENUECAT_WEBHOOK_SECRET is set on the server\..*Authorization header, with or without Bearer in front\. The server cannot see RevenueCat's side, so that half is yours to check\.$/);
  assert.strictEqual(ownerStep(r.body, 'expense_list').words, 'The expense list has bills on it, so the costs on this page count them.');
  assert.strictEqual(ownerStep(r.body, 'error_reporting').words, 'SENTRY_DSN is set, so server errors are collected in Sentry with their stack, including the ones a route catches and answers with a 500.');
  // Sales tax stays an optional to do: STRIPE_AUTOMATIC_TAX is its own test below.
  assert.deepStrictEqual(r.body.ownerActions.counts, { todo: 0, optionalTodo: 1, done: 8, unknown: 0, checkYourself: 7 });
  // With no v1 key the hub asks RevenueCat nothing, so the v2 key is set and
  // not yet used, and the step says so rather than implying it works.
  let rc = ownerStep(r.body, 'revenuecat_project_figures');
  assert.strictEqual(rc.lastRead, 'not_asked');
  assert.match(rc.words, /asks RevenueCat nothing until REVENUECAT_SECRET_API_KEY is set as well, so it is not used yet\.$/);

  // Both keys, and RevenueCat refuses the v2 one: the variable is set, so the
  // step is done, and the refusal is said beside it.
  moneyHub.__test.resetCache();
  seedRevenueCat({ v2: 'refuse' });
  r = await req('GET', '/api/admin/money');
  rc = ownerStep(r.body, 'revenuecat_project_figures');
  assert.strictEqual(rc.state, 'done');
  assert.strictEqual(rc.lastRead, 'refused');
  assert.match(rc.words, /RevenueCat refused it on the last read\. It must be a secret key for API v2 with read access to charts and metrics and to project configuration\.$/);

  moneyHub.__test.resetCache();
  seedRevenueCat({ v2: 'ok' });
  r = await req('GET', '/api/admin/money');
  rc = ownerStep(r.body, 'revenuecat_project_figures');
  assert.strictEqual(rc.lastRead, 'answered');
  assert.match(rc.words, /so the hub reads RevenueCat's project-wide figures and the offering with it\.$/);
});

test('a secret too short to use counts as not set, the way the webhook route and the RevenueCat read count it', async () => {
  // The route strips a Bearer prefix and wants 16 characters; the hub wants 16
  // for a RevenueCat key. Present but short is refused by both, so the step
  // must not read done for it.
  process.env.REVENUECAT_WEBHOOK_SECRET = 'Bearer tooShort';
  process.env.REVENUECAT_V2_SECRET_API_KEY = 'sk_short';
  handlers = hubHandlers();
  const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(ownerStep(r.body, 'revenuecat_webhook').state, 'todo');
  const rc = ownerStep(r.body, 'revenuecat_project_figures');
  assert.strictEqual(rc.state, 'todo');
  assert.match(rc.words, /^REVENUECAT_V2_SECRET_API_KEY is too short to be a RevenueCat secret key, so the hub does not use it\./);
  for (const value of ['tooShort', 'sk_short']) {
    assert.ok(!r.text.includes(value), 'a short secret is still a secret');
    assert.ok(!lines.includes(value), 'the route names the length of a short secret, never the value');
  }
  // Whitespace is not a secret either.
  process.env.REVENUECAT_WEBHOOK_SECRET = '   ';
  const blank = await req('GET', '/api/admin/money');
  assert.strictEqual(ownerStep(blank.body, 'revenuecat_webhook').state, 'todo');
});

test('the Stripe and email webhook steps say what is wrong with a secret in the routes\' own words, and never its value', async () => {
  handlers = hubHandlers();
  // A Resend secret pasted with an upper-case prefix, the shape production
  // held when this step was added.
  const shouting = ['WHSEC', RESEND_HOOK_BYTES].join('_');
  process.env.RESEND_WEBHOOK_SECRET = shouting;
  // A Stripe secret with quotes around it, and no Stripe key.
  const quoted = `"${STRIPE_HOOK_FAKE}"`;
  process.env.STRIPE_WEBHOOK_SECRET = quoted;
  let r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const email = ownerStep(r.body, 'email_events_webhook');
  assert.strictEqual(email.checkedBy, 'server');
  assert.strictEqual(email.state, 'todo');
  assert.match(email.words, /^RESEND_WEBHOOK_SECRET is set but is not whsec_ followed by standard base64 \(.*\), so POST \/api\/email-events refuses every event Resend sends: .*Copy the signing secret from the webhook's page in Resend exactly as shown, whsec_ included, with no quotes around it\.$/);
  assert.deepStrictEqual(email.link, { href: 'https://resend.com/webhooks', text: 'Resend webhooks' });
  let stripe = ownerStep(r.body, 'stripe_webhook');
  assert.strictEqual(stripe.state, 'todo');
  // Both of the route's problems, in its order: no key, then the shape.
  assert.match(stripe.words, /^STRIPE_WEBHOOK_SECRET is set but STRIPE_SECRET_KEY is not, and the webhook needs both, .* STRIPE_WEBHOOK_SECRET does not start with whsec_, /);
  assert.deepStrictEqual(stripe.link, { href: 'https://dashboard.stripe.com/webhooks', text: 'Stripe webhooks' });
  for (const value of [shouting, quoted, STRIPE_HOOK_FAKE, RESEND_HOOK_BYTES]) {
    assert.ok(!r.text.includes(value), 'a secret reached the payload');
  }

  // The key without the secret.
  moneyHub.__test.resetCache();
  delete process.env.STRIPE_WEBHOOK_SECRET;
  seedStripe();
  r = await req('GET', '/api/admin/money');
  stripe = ownerStep(r.body, 'stripe_webhook');
  assert.strictEqual(stripe.state, 'todo');
  assert.match(stripe.words, /^STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET is not set to a usable value \(16 characters or more\), so POST \/api\/stripe-webhook answers 503 to every Stripe event/);

  // Both, and a usable Resend secret: done, and the words say what the server
  // cannot see.
  moneyHub.__test.resetCache();
  process.env.STRIPE_WEBHOOK_SECRET = STRIPE_HOOK_FAKE;
  process.env.RESEND_WEBHOOK_SECRET = RESEND_HOOK_FAKE;
  r = await req('GET', '/api/admin/money');
  stripe = ownerStep(r.body, 'stripe_webhook');
  assert.strictEqual(stripe.state, 'done');
  assert.match(stripe.words, /shows only in Stripe, where that endpoint lists each delivery and whether it failed\.$/);
  const ok = ownerStep(r.body, 'email_events_webhook');
  assert.strictEqual(ok.state, 'done');
  assert.match(ok.words, /^RESEND_WEBHOOK_SECRET is a usable signing secret, .*shows only there, where the webhook lists each delivery and whether it failed\.$/);
  assert.ok(!r.text.includes(RESEND_HOOK_BYTES) && !r.text.includes(STRIPE_HOOK_FAKE));
});

test('the database step follows DATABASE_URL when it is set, because the pool takes its host from it before PGHOST', async () => {
  handlers = hubHandlers();
  // A private PGHOST decides nothing while DATABASE_URL names a public host.
  process.env.PGHOST = DB_PRIVATE_HOST;
  process.env.DATABASE_URL = dbUrl(DB_PUBLIC_HOST);
  let db = ownerStep((await req('GET', '/api/admin/money')).body, 'database_private_network');
  assert.strictEqual(db.state, 'todo');
  assert.strictEqual(db.network, 'public');
  assert.strictEqual(db.via, 'DATABASE_URL');
  assert.strictEqual(db.fix, null, 'setting PGHOST cannot fix a host DATABASE_URL chooses, so that command is not offered');
  assert.match(db.words, /^DATABASE_URL names no railway\.internal address, .*ahead of PGHOST, so point DATABASE_URL at the private address, or remove it and let PGHOST decide\.$/);

  // And the other way round.
  process.env.PGHOST = DB_PUBLIC_HOST;
  process.env.DATABASE_URL = dbUrl(DB_PRIVATE_HOST);
  db = ownerStep((await req('GET', '/api/admin/money')).body, 'database_private_network');
  assert.strictEqual(db.state, 'done');
  assert.strictEqual(db.network, 'private');
  assert.strictEqual(db.via, 'DATABASE_URL');

  // A DATABASE_URL that will not parse is never taken for the private network.
  process.env.DATABASE_URL = 'not a connection string';
  db = ownerStep((await req('GET', '/api/admin/money')).body, 'database_private_network');
  assert.strictEqual(db.state, 'todo');
  assert.strictEqual(db.network, 'public');

  // The rule on its own, host case and all.
  const net = moneyHub.__test.databaseNetwork;
  assert.deepStrictEqual(net({ PGHOST: 'Postgres.Railway.Internal' }), { network: 'private', via: 'PGHOST' });
  assert.deepStrictEqual(net({ PGHOST: 'railway.internal.example.invalid' }), { network: 'public', via: 'PGHOST' });
  assert.deepStrictEqual(net({}), { network: 'public', via: 'PGHOST' });
  assert.deepStrictEqual(net({ DATABASE_URL: '  ', PGHOST: DB_PRIVATE_HOST }), { network: 'private', via: 'PGHOST' }, 'a blank DATABASE_URL is unset, as node-postgres reads it');
});

test('the expense list step: done with a bill, to do when empty, and not read when the list cannot be read', async () => {
  expenseRows = [aBill];
  handlers = hubHandlers();
  let s = ownerStep((await req('GET', '/api/admin/money')).body, 'expense_list');
  assert.strictEqual(s.state, 'done');

  expenseRows = [];
  s = ownerStep((await req('GET', '/api/admin/money')).body, 'expense_list');
  assert.strictEqual(s.state, 'todo');

  // An unread list is neither: no claim that it is empty, and no claim that it is not.
  handlers = [[/FROM business_expenses/, () => Promise.reject(new Error('relation "business_expenses" does not exist'))], ...hubHandlers()];
  const { result: r } = await capturingLogs(() => req('GET', '/api/admin/money'));
  s = ownerStep(r.body, 'expense_list');
  assert.strictEqual(s.state, 'unknown');
  assert.strictEqual(s.words, 'The expense list could not be read, so this step cannot be checked right now.');
  assert.strictEqual(r.body.ownerActions.counts.unknown, 1);
  assert.strictEqual(r.body.expenses.status, 'error', 'the same read the Expense list card reports');
});

test('a round trip that cannot be timed is an error with no number, the step still judges the network, and the failure is held a minute', async () => {
  process.env.PGHOST = DB_PUBLIC_HOST;
  // The words a real connection error carries, host and all.
  const unreachable = () => Promise.reject(Object.assign(new Error(`getaddrinfo ENOTFOUND ${DB_PUBLIC_HOST}`), { code: 'ENOTFOUND' }));
  handlers = [[/^SELECT 1$/, unreachable], ...hubHandlers()];
  const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  const db = ownerStep(r.body, 'database_private_network');
  assert.strictEqual(db.state, 'todo', 'the network comes from the variables, not from the round trip');
  assert.strictEqual(db.fix, PRIVATE_NETWORK_FIX);
  assert.strictEqual(db.roundTrip.status, 'error');
  assert.strictEqual(db.roundTrip.reason, 'The database did not answer SELECT 1, so there is no round trip to show.');
  assert.strictEqual(db.roundTrip.ms, undefined, 'no time for a trip that did not finish');
  assert.match(lines, /\[money\] database round trip failed: ENOTFOUND/);
  assert.ok(!lines.includes(DB_PUBLIC_HOST), 'the log names the error code, not the host in its message');
  assert.ok(!r.text.includes(DB_PUBLIC_HOST));
  assert.strictEqual(r.body.costs.status, 'ok', 'the rest of the hub stands');

  // Held a minute like a failed vendor read, even through a refresh, then timed again.
  assert.strictEqual(roundTrips(), 1);
  const held = await req('GET', '/api/admin/money?refresh=1');
  assert.strictEqual(ownerStep(held.body, 'database_private_network').roundTrip.cached, true);
  assert.strictEqual(roundTrips(), 1);
  moneyHub.__test.ageCache(moneyHub.__test.EXTERNAL_FAIL_TTL_MS);
  handlers = hubHandlers();
  const back = ownerStep((await req('GET', '/api/admin/money')).body, 'database_private_network').roundTrip;
  assert.strictEqual(back.status, 'ok');
  assert.strictEqual(back.cached, false);
  assert.strictEqual(roundTrips(), 2);

  // No connection to time at all is its own error, and the hub still stands.
  moneyHub.__test.resetCache();
  const realConnect = pool.connect;
  pool.connect = async () => { throw Object.assign(new Error(`connect ECONNREFUSED ${DB_PUBLIC_HOST}:${DB_PORT}`), { code: 'ECONNREFUSED' }); };
  try {
    const { result: none, lines: noneLines } = await capturingLogs(() => req('GET', '/api/admin/money'));
    assert.strictEqual(none.status, 200, none.text);
    const rt = ownerStep(none.body, 'database_private_network').roundTrip;
    assert.strictEqual(rt.status, 'error');
    assert.strictEqual(rt.reason, 'The server could not get a database connection to time, so there is no round trip to show.');
    assert.strictEqual(rt.ms, undefined);
    assert.match(noneLines, /\[money\] database round trip: no connection: ECONNREFUSED/);
    assert.ok(!noneLines.includes(DB_PUBLIC_HOST) && !none.text.includes(DB_PUBLIC_HOST));
  } finally {
    pool.connect = realConnect;
  }

  // A connection whose SELECT 1 failed goes back to the pool marked broken.
  const released = [];
  const failing = { connect: async () => ({ query: unreachable, release: (err) => released.push(err) }) };
  const { result: out } = await capturingLogs(() => moneyHub.__test.measureDatabaseRoundTrip(failing));
  assert.strictEqual(out.status, 'error');
  assert.strictEqual(released.length, 1);
  assert.ok(released[0] instanceof Error, 'a failed connection is handed back as broken, so the pool closes it');
  const healthy = [];
  const { result: good } = await capturingLogs(() => moneyHub.__test.measureDatabaseRoundTrip({
    connect: async () => ({ query: async () => ({ rows: [] }), release: (err) => healthy.push(err) }),
  }));
  assert.strictEqual(good.status, 'ok');
  assert.deepStrictEqual(healthy, [undefined], 'a good connection goes back to be lent again');
  // A db seam that can only query has no connection to lend: the same answer
  // as a pool that could not give one, and nothing logged as a failure.
  const { result: seam, lines: seamLines } = await capturingLogs(() => moneyHub.__test.measureDatabaseRoundTrip({ query: async () => ({ rows: [] }) }));
  assert.strictEqual(seam.status, 'error');
  assert.match(seam.reason, /could not get a database connection to time/);
  assert.strictEqual(seamLines, '');
});

test('the steps the server cannot see carry no state, and each links to the page where it is done', async () => {
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const yours = r.body.ownerActions.items.filter((s) => s.checkedBy === 'you');
  assert.deepStrictEqual(yours.map((s) => [s.id, s.link.href]), [
    ['paid_apps_agreement', 'https://appstoreconnect.apple.com/'],
    ['small_business_program', 'https://developer.apple.com/app-store/small-business-program/'],
    ['subscription_review_screenshot', 'https://appstoreconnect.apple.com/apps'],
    ['apple_organization_account', 'https://developer.apple.com/contact/'],
    ['app_privacy_crash_data', 'https://appstoreconnect.apple.com/apps'],
    ['eu_trader_status', 'https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/'],
    ['maptiler_keys_locked', 'https://cloud.maptiler.com/account/keys/'],
  ]);
  for (const s of yours) {
    assert.strictEqual(s.state, null, `${s.id} made a claim the server cannot check`);
    assert.strictEqual(s.fix, null, s.id);
    assert.ok(typeof s.label === 'string' && s.label && typeof s.words === 'string' && s.words, s.id);
    assert.ok(typeof s.link.text === 'string' && s.link.text, s.id);
  }
  assert.strictEqual(r.body.ownerActions.counts.checkYourself, 7);
  // The key step says which key goes where, and the one thing never to do.
  const keys = yours.find((s) => s.id === 'maptiler_keys_locked').words;
  assert.match(keys, /origins flockcorp\.com and \*\.flockcorp\.com/);
  assert.match(keys, /User-Agent FlockiOS/);
  assert.match(keys, /Never limit the old key to flockcorp\.com/);
  // The website is built for Cloudflare Pages, and nothing Flock serves runs
  // on Vercel (2026-11-05), so no step sends him to Vercel.
  assert.match(keys, /where the website is built for Cloudflare Pages/);
  assert.ok(!yours.some((s) => /vercel/i.test(`${s.id} ${s.words} ${s.link.href}`)), 'a step still sends him to Vercel');
  assert.match(yours.find((s) => s.id === 'app_privacy_crash_data').words, /not linked to the person, not used for tracking, for App Functionality/);
  assert.match(yours[0].words, /Apple sells no in-app purchase until the Account Holder signs it/);
  // The Small Business Program step quotes the cost model's two rates, and the
  // break-even it talks about is worked from the standard one.
  const { stores } = require('../services/costModel').RATES;
  const sbp = yours.find((s) => s.id === 'small_business_program');
  assert.match(sbp.words, new RegExp(`^Enrolling takes Apple's cut from ${stores.appleStandardPct}% to ${stores.appleSmallBusinessPct}%\\. The App Store break-even on this page assumes ${stores.appleStandardPct}%`));
  assert.strictEqual(r.body.net.appleCommissionPct, stores.appleStandardPct);
  // The BestTime subscription was cancelled on 2026-11-25, so no step counts
  // its admissions or asks BestTime support about an allowance that has ended.
  assert.ok(!yours.some((s) => /besttime/i.test(`${s.id} ${s.label} ${s.words} ${s.link.href}`)), 'a step still asks about the cancelled BestTime plan');

  // Plain sentences in the words this block sends: no em dash, and none of the
  // marketing words the copy rules ban.
  const text = JSON.stringify(r.body.ownerActions);
  assert.ok(!/—/.test(text), 'an em dash in the steps block');
  assert.ok(!/seamless|effortless|empower|unlock/i.test(text));
});

test('no variable\'s value reaches the payload or a log line: not a key, the host, the port, the user or the password', async () => {
  seedStripe();
  seedRevenueCat({ v2: 'ok' });
  process.env.BESTTIME_API_KEY = BT_KEY;
  process.env.REVENUECAT_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.SENTRY_DSN = SENTRY_DSN_FAKE;
  process.env.STRIPE_WEBHOOK_SECRET = STRIPE_HOOK_FAKE;
  process.env.RESEND_WEBHOOK_SECRET = RESEND_HOOK_FAKE;
  process.env.MAPTILER_SERVICE_TOKEN = MT_TOKEN;
  const values = [STRIPE_KEY, RC_KEY, RC_V2_KEY, BT_KEY, WEBHOOK_SECRET, SENTRY_DSN_FAKE, STRIPE_HOOK_FAKE, RESEND_HOOK_FAKE, RESEND_HOOK_BYTES, MT_TOKEN, DB_PUBLIC_HOST, DB_PRIVATE_HOST, DB_USER, DB_PASSWORD, DB_NAME, DB_PORT];
  // Twice: with the pool reading PGHOST and its siblings, and with a
  // DATABASE_URL that carries all of them at once. Each time the SELECT 1
  // fails with the words a real authentication error uses, user and host in
  // them, so the failure path is swept as well as the good one.
  const setups = [
    ['PG variables', () => {
      process.env.PGHOST = DB_PUBLIC_HOST;
      process.env.PGPORT = DB_PORT;
      process.env.PGUSER = DB_USER;
      process.env.PGPASSWORD = DB_PASSWORD;
      process.env.PGDATABASE = DB_NAME;
    }],
    ['DATABASE_URL', () => { process.env.DATABASE_URL = dbUrl(DB_PRIVATE_HOST); }],
  ];
  for (const [name, setup] of setups) {
    moneyHub.__test.resetCache();
    setup();
    const authFailed = () => Promise.reject(Object.assign(
      new Error(`password authentication failed for user "${DB_USER}" at ${DB_PUBLIC_HOST}:${DB_PORT} (${DB_PASSWORD})`),
      { code: '28P01' }
    ));
    handlers = [[/^SELECT 1$/, authFailed], ...hubHandlers()];
    const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
    assert.strictEqual(r.status, 200, r.text);
    assert.ok(r.body.ownerActions && r.body.ownerActions.items.length === OWNER_STEP_IDS.length, name);
    for (const value of values) {
      assert.ok(!r.text.includes(value), `${name}: a configured value reached the payload`);
      assert.ok(!lines.includes(value), `${name}: a configured value reached the log`);
    }
    // Only the verdict and the variable's name describe the database.
    const db = ownerStep(r.body, 'database_private_network');
    assert.deepStrictEqual(Object.keys(db).sort(), ['checkedBy', 'fix', 'id', 'label', 'link', 'network', 'optional', 'roundTrip', 'state', 'via', 'words']);
    assert.ok(['private', 'public'].includes(db.network), name);
  }
});

// ===========================================================================
// 11. PEOPLE: signups, first-week activation, weekly active, plans
// ===========================================================================

// 10:05 in the morning in New York, a Sunday. The fortnight of bars runs from
// Monday the 14th to today, and the 14th began at 04:00 UTC (EDT).
const PEOPLE_NOW = new Date('2026-09-27T14:05:00Z');
const peopleQueries = () => ({
  byDay: log.filter((q) => /AS day, COUNT\(\*\)::int AS n FROM users u/.test(q.sql)),
  weeks: log.filter((q) => /AS prior_7 FROM users u WHERE/.test(q.sql)),
  activation: log.filter((q) => /AS cohort/.test(q.sql)),
  active: log.filter((q) => /^WITH acts AS/.test(q.sql)),
  plans: log.filter((q) => /^WITH plans AS/.test(q.sql)),
});

test('people: every day of the fortnight by New York date, rolling weeks, and each figure from its own statement', async () => {
  handlers = peopleHandlers({
    byDay: [{ day: '2026-09-14', n: 3 }, { day: '2026-09-20', n: 5 }, { day: '2026-09-27', n: 2 }],
    weeks: { last_7: 9, prior_7: 4 },
    activation: { cohort: 40, activated: 17 },
    active: { last_7: 61, prior_7: 55 },
    plans: { made_last_7: 12, made_prior_7: 8, passed_last_7: 10, confirmed_last_7: 7, guests_last_7: 23, guests_prior_7: 15 },
  });
  const p = await moneyHub.readPeople(pool, PEOPLE_NOW);
  assert.strictEqual(p.status, 'ok');
  assert.strictEqual(p.asOf, PEOPLE_NOW.toISOString());
  // Fourteen days, oldest first, today last, and a day with nobody new is a
  // real zero rather than a missing bar.
  assert.strictEqual(p.signups.days.length, 14);
  assert.deepStrictEqual(p.signups.days[0], { day: '2026-09-14', n: 3 });
  assert.deepStrictEqual(p.signups.days[6], { day: '2026-09-20', n: 5 });
  assert.deepStrictEqual(p.signups.days[13], { day: '2026-09-27', n: 2 });
  assert.strictEqual(p.signups.days.filter((d) => d.n === 0).length, 11);
  assert.strictEqual(p.signups.todayYmd, '2026-09-27');
  assert.strictEqual(p.signups.last7, 9);
  assert.strictEqual(p.signups.prior7, 4);
  assert.deepStrictEqual(p.activation, { cohort: 40, activated: 17, percent: 42.5, fromDays: 8, toDays: 37, windowDays: 7, minForShare: 10 });
  assert.deepStrictEqual(p.active, { last7: 61, prior7: 55 });
  assert.deepStrictEqual(p.plans, {
    madeLast7: 12, madePrior7: 8, passedLast7: 10, confirmedLast7: 7, confirmedPercent: 70,
    guestAnswersLast7: 23, guestAnswersPrior7: 15, minForShare: 10,
  });
  // Each statement once, asked about the hub's own clock: the zone and the
  // instant the first New York day began for the bars, `now` for the rest.
  const q = peopleQueries();
  for (const [name, list] of Object.entries(q)) assert.strictEqual(list.length, 1, `${name} ran ${list.length} times`);
  assert.strictEqual(q.byDay[0].params[0], 'America/New_York');
  assert.strictEqual(q.byDay[0].params[1].toISOString(), '2026-09-14T04:00:00.000Z');
  assert.deepStrictEqual(q.weeks[0].params, [PEOPLE_NOW]);
  assert.deepStrictEqual(q.activation[0].params, [PEOPLE_NOW, 8, 37, 7]);
  assert.deepStrictEqual(q.active[0].params, [PEOPLE_NOW]);
  assert.deepStrictEqual(q.plans[0].params, [PEOPLE_NOW]);
});

test('people: in winter the first day begins at 05:00 UTC, and a New York evening is still that New York day', async () => {
  handlers = peopleHandlers();
  // 23:30 on 5 January in New York is 04:30 on the 6th in UTC.
  const p = await moneyHub.readPeople(pool, new Date('2027-01-06T04:30:00Z'));
  assert.strictEqual(p.signups.todayYmd, '2027-01-05');
  assert.strictEqual(p.signups.days[13].day, '2027-01-05');
  assert.strictEqual(p.signups.days[0].day, '2026-12-23');
  assert.strictEqual(peopleQueries().byDay[0].params[1].toISOString(), '2026-12-23T05:00:00.000Z');
});

test('people: under ten a share is withheld and the counts stand alone, and a count never exceeds its whole', async () => {
  handlers = peopleHandlers({
    ...QUIET_PEOPLE,
    activation: { cohort: 9, activated: 12 },
    plans: { ...QUIET_PEOPLE.plans, passed_last_7: 3, confirmed_last_7: 2 },
  });
  const p = await moneyHub.readPeople(pool, PEOPLE_NOW);
  assert.strictEqual(p.activation.percent, null, 'nine accounts is under the floor');
  assert.strictEqual(p.activation.activated, 9, 'more activated than the cohort holds is clamped to the cohort');
  assert.strictEqual(p.plans.confirmedPercent, null);
  assert.strictEqual(p.plans.confirmedLast7, 2);
  assert.strictEqual(p.plans.passedLast7, 3);

  handlers = peopleHandlers({ ...QUIET_PEOPLE, activation: { cohort: 10, activated: 3 } });
  assert.strictEqual((await moneyHub.readPeople(pool, PEOPLE_NOW)).activation.percent, 30, 'exactly at the floor, the share shows');
});

test('people: every statement counts people accounts only, reads the naive columns as UTC, and is static', () => {
  const flat = (sql) => sql.replace(/\s+/g, ' ');
  const all = {
    byDay: moneyHub.PEOPLE_SIGNUPS_BY_DAY_SQL,
    weeks: moneyHub.PEOPLE_SIGNUPS_WEEKS_SQL,
    activation: moneyHub.PEOPLE_ACTIVATION_SQL,
    active: moneyHub.PEOPLE_ACTIVE_SQL,
    plans: moneyHub.PEOPLE_PLANS_SQL,
  };
  for (const [name, sql] of Object.entries(all)) {
    const s = flat(sql);
    assert.match(s, /u\.role = 'user'/, `${name} counts venue owners or admins`);
    assert.match(s, /u\.is_banned IS NOT TRUE/, `${name} counts banned accounts`);
    assert.ok(!sql.includes('${'), `${name} is not static, so the sqlParameterTypes suite cannot prepare it`);
    assert.ok(!/\bNOW\(\)/.test(sql), `${name} reads the database's clock instead of the hub's`);
    assert.ok(!/email|\bname\b/i.test(sql), `${name} reads something personal`);
  }
  // The bars bucket a naive UTC time into its New York day.
  assert.match(flat(all.byDay), /\(\(u\.created_at AT TIME ZONE 'UTC'\) AT TIME ZONE \$1::text\)::date/);
  // A first week is a week after this account's own signup, by making a plan
  // or accepting one.
  const act = flat(all.activation);
  assert.match(act, /f\.creator_id = u\.id AND f\.created_at >= u\.created_at AND f\.created_at < u\.created_at \+ make_interval\(days => \$4::int\)/);
  assert.match(act, /fm\.status = 'accepted' AND fm\.joined_at >= u\.created_at AND fm\.joined_at < u\.created_at \+ make_interval\(days => \$4::int\)/);
  // Active means one of these, each within the fortnight, counted once a person.
  const active = flat(all.active);
  for (const source of ['FROM messages m', 'FROM direct_messages d', 'FROM venue_votes v', 'FROM dm_venue_votes dv', 'FROM flocks f', 'FROM flock_members fm', 'FROM served_predictions sv']) {
    assert.ok(active.includes(source), `weekly active does not read ${source}`);
  }
  assert.match(active, /COUNT\(DISTINCT a\.user_id\)/);
  assert.match(active, /sv\.served_at AT TIME ZONE 'UTC'/, 'the one TIMESTAMPTZ source is turned to UTC wall time with the rest');
  // A plan reached confirmed if it was confirmed, or completed from confirmed,
  // or carries the moment it was confirmed, which a plan called off after
  // confirming keeps.
  assert.match(flat(all.plans), /SELECT f\.id, f\.created_at, f\.event_time, f\.status, f\.confirmed_at FROM flocks f/);
  assert.match(flat(all.plans), /AND \(p\.status IN \('confirmed', 'completed'\) OR p\.confirmed_at IS NOT NULL\)\)::int AS confirmed_last_7/);
  // Both guest counts leave out an answer a moderator took down.
  const guestCounts = flat(all.plans).match(/FROM guest_rsvps g JOIN plans gp ON gp\.id = g\.flock_id WHERE .*?AS guests_(?:last|prior)_7/g) || [];
  assert.strictEqual(guestCounts.length, 2, 'the week and the week before');
  for (const g of guestCounts) {
    assert.match(g, /WHERE COALESCE\(g\.is_hidden, false\) = false AND /, 'a guest answer taken down by a moderator still counts');
  }
});

test('people: on the hub, counts only, and a failed read is an error with no numbers while the rest stands', async () => {
  handlers = hubHandlers({ people: { ...QUIET_PEOPLE, weeks: { last_7: 4, prior_7: 1 } } });
  let r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.body.people.status, 'ok');
  assert.strictEqual(r.body.people.signups.last7, 4);
  assert.strictEqual(r.body.people.signups.days.length, 14);
  assert.strictEqual(r.body.people.signups.todayYmd, r.body.month.todayYmd, 'the bars end on the hub\'s own today');
  // Nothing in the block but numbers, dates and the rules they were read by.
  const walk = (v, where) => {
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return;
    if (typeof v === 'string') {
      assert.ok(/^(ok|\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?)$/.test(v), `${where} carries the text "${v}"`);
      return;
    }
    for (const [k, x] of Object.entries(v)) walk(x, `${where}.${k}`);
  };
  walk(r.body.people, 'people');

  handlers = hubHandlers({ people: new Error('relation "flock_members" does not exist') });
  const { result } = await capturingLogs(() => req('GET', '/api/admin/money'));
  r = result;
  assert.strictEqual(r.status, 200, r.text);
  assert.deepStrictEqual(r.body.people, { status: 'error', reason: 'The account and plan tables could not be read, so there are no people figures to show.' });
  assert.strictEqual(r.body.health.collector.status, 'ok');
  assert.strictEqual(r.body.costs.status, 'ok');
  assert.ok(!r.text.includes('does not exist'), 'the database\'s own words stay in the log');
});

// ===========================================================================
// A review of the hub's arithmetic, 2026-09-29: each of these showed a wrong
// figure before its fix.
// ===========================================================================

test('a bill stopped this month still counts what it cost this month, and nothing after', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const today = MONTH.todayYmd;
  const stopped = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Law firm', cadence: 'one_time', amountCents: 50000, active: false, lastChargedOn: today }),
      expense({ id: 2, vendor: 'Some tool', kind: 'tooling', cadence: 'monthly', amountCents: 2000, active: false, lastChargedOn: today }),
    ],
    month: MONTH,
  });
  assert.strictEqual(stopped.totals.thisMonthCents, base.totals.thisMonthCents + 52000, 'a $500 bill paid and then marked stopped vanished from this month');
  assert.strictEqual(stopped.totals.perMonthCents, base.totals.perMonthCents, 'a stopped bill adds nothing to the run rate');
  // Last charged before this month: not counted.
  const notThisMonth = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 3, vendor: 'Old tool', cadence: 'monthly', amountCents: 2000, active: false, lastChargedOn: '2000-01-15' }),
    ],
    month: MONTH,
  });
  assert.strictEqual(notThisMonth.totals.thisMonthCents, base.totals.thisMonthCents);
  assert.strictEqual(notThisMonth.totals.perMonthCents, base.totals.perMonthCents);
  // Standing in for a code line, paid this month and then stopped: this month
  // is what the row paid, in place of the code line's figure, and the code
  // line is back for the run rate (review 2026-10-03; it used to read the
  // code's figure this month instead of the bill actually paid).
  const railwayLine = base.lines.find((l) => l.id === 'railway');
  const replacedThenStopped = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 4, vendor: 'Railway', kind: 'infrastructure', cadence: 'monthly', amountCents: 2500, active: false, lastChargedOn: today, replacesLine: 'railway' }),
    ],
    month: MONTH,
  });
  assert.strictEqual(replacedThenStopped.totals.thisMonthCents, base.totals.thisMonthCents - railwayLine.thisMonthCents + 2500);
  assert.strictEqual(replacedThenStopped.totals.perMonthCents, base.totals.perMonthCents, 'the code line is back for the run rate');
});

// Review 2026-10-03, each with the numbers the review gave.
test('twelve $100 yearly bills total $100.00 a month, not twelve roundings', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const pic = moneyHub.buildCostPicture({
    expenses: Array.from({ length: 12 }, (_, i) => expense({ id: 100 + i, vendor: `Tool ${i}`, kind: 'tooling', cadence: 'yearly', amountCents: 10000 })),
    month: MONTH,
  });
  assert.strictEqual(pic.totals.perMonthCents - base.totals.perMonthCents, 10000);
});

test('stacked discounts apply in order: $20 off then 50% off a $100 plan is $40', () => {
  const sub = {
    items: { data: [{ price: { unit_amount: 10000, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }, quantity: 1 }] },
    discounts: [
      { coupon: { duration: 'forever', amount_off: 2000 } },
      { coupon: { duration: 'forever', percent_off: 50 } },
    ],
  };
  const m = moneyHub.__test.subscriptionMonthly(sub, new Map(), Math.floor(Date.now() / 1000));
  assert.strictEqual(Math.round(m.cents), 4000);
  // A discount on one item is not modelled, so the plan reads as unpriced.
  const itemDiscount = { ...sub, discounts: [], items: { data: [{ ...sub.items.data[0], discounts: ['di_1'] }] } };
  assert.strictEqual(moneyHub.__test.subscriptionMonthly(itemDiscount, new Map(), 0).unreadableDiscount, true);
});

test('a row linked to the wrong code line is still flagged beside the line it doubles', () => {
  // A vendor's bill tied to the wrong code line leaves that vendor's own line
  // counted beside it, the same money twice, and that has to warn. The case
  // that found it was a $119 BestTime bill tied to the corpus line; the
  // BestTime line is $0 since the subscription was cancelled on 2026-11-25,
  // so nothing would double there now, and the example is TheSportsDB's line,
  // which bills something.
  const cm = require('../services/costModel');
  const code = Math.round(cm.FIXED_MONTHLY.find((e) => e.id === 'sportsdb').usd * 100);
  assert.ok(code > 0, 'the example needs a code line with a figure');
  const pic = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'TheSportsDB', product: 'Single Developer', kind: 'infrastructure', amountCents: code, replacesLine: 'besttime-corpus' })],
    month: MONTH,
  });
  assert.ok(pic.lines.find((l) => l.id === 'sportsdb').counted, 'the line it doubles is still counted');
  assert.ok(pic.possibleDoubles.some((d) => d.codeLineId === 'sportsdb' && d.expenseId === 1), JSON.stringify(pic.possibleDoubles));
});

test('a Railway plan that runs the BestTime cron service is Railway\'s bill, never the BestTime.app subscription', () => {
  // The row on the live list, word for word (2026-11-05). Its product names
  // the BESTTIME collector service, which runs on Railway and is billed by
  // Railway; the BestTime.app subscription is another vendor's bill. Read as
  // vendor and product together, the hub listed this pair as possibly
  // counted twice.
  const railwayPlan = {
    vendor: 'Railway', product: 'Pro plan (API, Postgres, BestTime cron)', category: 'hosting', kind: 'infrastructure',
    cadence: 'monthly', amountCents: 2452, lastChargedOn: '2026-09-15', renewsOn: '2026-10-15', verified: true,
  };
  // The BestTime line is $0 since the 2026-11-25 cancellation, and a $0 line is
  // never checked for doubles, so this test gives it a running plan's $119
  // for its length: otherwise it would pass without the vendor-first matching
  // it is about ever running (review 2026-11-25).
  const line = require('../services/costModel').FIXED_MONTHLY.find((e) => e.id === 'besttime-subscription');
  const savedUsd = line.usd;
  line.usd = 119;
  try {
    const linked = moneyHub.buildCostPicture({ expenses: [expense({ id: 1, ...railwayPlan, replacesLine: 'railway' })], month: MONTH });
    const besttime = linked.lines.find((l) => l.id === 'besttime-subscription');
    assert.strictEqual(besttime.label, 'BestTime.app Pro, Package 100');
    assert.strictEqual(besttime.amountCents, 11900, 'the BestTime line bills something, so the double check reaches it');
    assert.strictEqual(besttime.counted, true, 'the BestTime line is counted, so the check had the pair to look at');
    assert.ok(linked.lines.some((l) => l.expenseId === 1 && l.counted), 'and so is the Railway row');
    assert.deepStrictEqual(linked.possibleDoubles, [], JSON.stringify(linked.possibleDoubles));

    // Not linked to the Railway line, it is still flagged, and only beside it.
    const unlinked = moneyHub.buildCostPicture({ expenses: [expense({ id: 2, ...railwayPlan })], month: MONTH });
    assert.deepStrictEqual(unlinked.possibleDoubles.map((d) => [d.codeLineId, d.expenseId]), [['railway', 2]]);
  } finally {
    line.usd = savedUsd;
  }
});

test('a bill beside a $0 code line is counted once and not flagged as a double', () => {
  // The BestTime line is $0 since the subscription was cancelled on
  // 2026-11-25. A $119 BestTime row beside it adds the only $119 there is, so
  // "Possibly counted twice" would be wrong (review 2026-11-25).
  const cm = require('../services/costModel');
  assert.strictEqual(cm.FIXED_MONTHLY.find((e) => e.id === 'besttime-subscription').usd, 0);
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const pic = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'BestTime.app', product: 'Package Pro 3', kind: 'infrastructure', amountCents: 11900 })],
    month: MONTH,
  });
  assert.ok(pic.lines.find((l) => l.id === 'besttime-subscription').counted, 'the $0 line is still on the list');
  assert.deepStrictEqual(pic.possibleDoubles.filter((d) => d.codeLineId === 'besttime-subscription'), [], JSON.stringify(pic.possibleDoubles));
  assert.strictEqual(pic.totals.perMonthCents, base.totals.perMonthCents + 11900, 'the row adds its $119 once');
});

test('a real double still flags: the vendor\'s own bill beside its code line, and a product that names a line when the vendor names none', () => {
  // The vendor's example is TheSportsDB, a code line that bills something: the
  // BestTime line it used to be is $0 since the 2026-11-25 cancellation, so a
  // BestTime bill beside it is not the same money twice.
  const cm = require('../services/costModel');
  const sportsdb = cm.FIXED_MONTHLY.find((e) => e.id === 'sportsdb');
  const code = Math.round(sportsdb.usd * 100);
  assert.ok(code > 0, 'the example needs a code line with a figure');
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'TheSportsDB', product: 'Single Developer (game schedules)', kind: 'infrastructure', amountCents: code }),
      expense({ id: 2, vendor: 'Apple', product: 'Apple Developer Program', kind: 'infrastructure', cadence: 'yearly', amountCents: 9900, lastChargedOn: '2026-06-15', renewsOn: '2027-06-15' }),
    ],
    month: MONTH,
  });
  assert.deepStrictEqual(
    pic.possibleDoubles.map((d) => [d.codeLineId, d.expenseId]).sort(),
    [['apple-developer', 2], ['sportsdb', 1]],
    JSON.stringify(pic.possibleDoubles),
  );
  const double = pic.possibleDoubles.find((d) => d.expenseId === 1);
  assert.strictEqual(double.codeLabel, sportsdb.label);
  assert.strictEqual(double.expenseLabel, 'TheSportsDB, Single Developer (game schedules)');
});

test('a yearly price behind the monthly variable is not used as a monthly price for break-even', async () => {
  seedStripe();
  const pm = stripeState.prices.find((p) => p.id === 'price_pro_m');
  Object.assign(pm, { unit_amount: 2999, recurring: { interval: 'year', interval_count: 1 }, active: true });
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  const pro = r.body.net.breakEven.proWeb;
  assert.strictEqual(pro.source, 'stated', 'a $29.99 yearly price was read as $29.99 a month');
  assert.strictEqual(pro.priceCents, 399);
});

test('sales tax inside this month\'s charges is taken out of revenue, and unknown tax is a gap', async () => {
  const taxed = moneyHub.__test.summarizeInvoices([
    { status: 'paid', currency: 'usd', amount_paid: 10692, status_transitions: { paid_at: MONTH.startUnix + 60 }, total_taxes: [{ amount: 792 }] },
    { status: 'paid', currency: 'usd', amount_paid: 431, status_transitions: { paid_at: MONTH.startUnix + 60 }, total_tax_amounts: [{ amount: 32 }] },
    { status: 'paid', currency: 'usd', amount_paid: 500, status_transitions: { paid_at: MONTH.startUnix + 60 }, tax: 40 },
  ], { roles: new Map(), month: MONTH });
  assert.strictEqual(taxed.taxCents, 792 + 32 + 40);

  // A month with no refunds: the refund case has its own test below.
  const noRefunds = () => { stripeState.balance = stripeState.balance.filter((bt) => !/refund/.test(bt.reporting_category)); };
  seedStripe();
  noRefunds();
  handlers = hubHandlers();
  const before = (await req('GET', '/api/admin/money')).body.net.revenueThisMonthCents;
  moneyHub.__test.resetCache();
  seedStripe();
  noRefunds();
  stripeState.invoices[0].total_taxes = [{ amount: 792 }];
  handlers = hubHandlers();
  const after = (await req('GET', '/api/admin/money')).body.net.revenueThisMonthCents;
  assert.strictEqual(after, before - 792, 'the $7.92 owed to the state was counted as revenue');

  moneyHub.__test.resetCache();
  seedStripe();
  const saved = process.env.STRIPE_AUTOMATIC_TAX;
  process.env.STRIPE_AUTOMATIC_TAX = 'true';
  stripeState.invoicesFail = true;
  try {
    handlers = hubHandlers();
    const n = (await req('GET', '/api/admin/money')).body.net;
    assert.strictEqual(n.revenueThisMonthCents, null, 'automatic tax on and the invoices unread: the tax is unknown, so the revenue is');
    assert.ok(n.revenueMissing.includes('stripe_tax'), JSON.stringify(n.revenueMissing));
  } finally {
    if (saved === undefined) delete process.env.STRIPE_AUTOMATIC_TAX; else process.env.STRIPE_AUTOMATIC_TAX = saved;
    delete stripeState.invoicesFail;
  }
});

test('the second pass: a stopped row covering a one-time line counts, and a stopped double is flagged', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const today = MONTH.todayYmd;
  // A one-time code line has no charge date and adds nothing this month, so a
  // stopped row that replaced it is this month's only record of the charge.
  const oneTime = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'BestTime', cadence: 'one_time', amountCents: 150000, active: false, lastChargedOn: today, replacesLine: 'besttime-corpus' })],
    month: MONTH,
  });
  assert.strictEqual(oneTime.totals.thisMonthCents, base.totals.thisMonthCents + 150000);
  // A stopped, unlinked Railway row paid this month is counted beside the
  // reconciled Railway line, and so it has to be flagged too.
  const stoppedDouble = moneyHub.buildCostPicture({
    expenses: [expense({ id: 2, vendor: 'Railway', kind: 'infrastructure', amountCents: 3296, active: false, lastChargedOn: today })],
    month: MONTH,
  });
  assert.ok(stoppedDouble.possibleDoubles.some((d) => d.codeLineId === 'railway' && d.expenseId === 2), JSON.stringify(stoppedDouble.possibleDoubles));
});

test('tax and a refund in the same month make revenue after tax unknown, not tax taken out twice', async () => {
  seedStripe();
  stripeState.invoices[0].total_taxes = [{ amount: 792 }];
  stripeState.balance.push({ id: 'txn_refund_tax', amount: -10692, fee: 0, net: -10692, currency: 'usd', reporting_category: 'refund', created: IN_MONTH_SEC });
  handlers = hubHandlers();
  const n = (await req('GET', '/api/admin/money')).body.net;
  assert.strictEqual(n.revenueThisMonthCents, null);
  assert.ok(n.revenueMissing.includes('stripe_tax_refunded'), JSON.stringify(n.revenueMissing));
});

test('the third pass: a refund with tax on is a gap even untaxed this month, and the reason is the right one', async () => {
  // A September refund of an August taxed charge: this month's invoices carry
  // no tax, but the refund returned some.
  seedStripe();
  const saved = process.env.STRIPE_AUTOMATIC_TAX;
  process.env.STRIPE_AUTOMATIC_TAX = 'true';
  try {
    handlers = hubHandlers();
    let n = (await req('GET', '/api/admin/money')).body.net;
    assert.ok(stripeState.balance.some((bt) => /refund/.test(bt.reporting_category)), 'the seed has a refund this month');
    assert.strictEqual(n.revenueThisMonthCents, null);
    assert.ok(n.revenueMissing.includes('stripe_tax_refunded'), JSON.stringify(n.revenueMissing));
    // Stripe not read at all: that is the reason, not the tax.
    moneyHub.__test.resetCache();
    resetStripeState();
    handlers = hubHandlers();
    n = (await req('GET', '/api/admin/money')).body.net;
    assert.ok(!n.revenueMissing.includes('stripe_tax') && !n.revenueMissing.includes('stripe_tax_refunded'), JSON.stringify(n.revenueMissing));
  } finally {
    if (saved === undefined) delete process.env.STRIPE_AUTOMATIC_TAX; else process.env.STRIPE_AUTOMATIC_TAX = saved;
  }
});

test('a stated break-even price says why: Stripe unread, or no monthly dollar price in it', async () => {
  seedStripe();
  const pm = stripeState.prices.find((p) => p.id === 'price_pro_m');
  Object.assign(pm, { unit_amount: 2999, recurring: { interval: 'year', interval_count: 1 }, active: true });
  handlers = hubHandlers();
  let be = (await req('GET', '/api/admin/money')).body.net.breakEven;
  assert.strictEqual(be.proWeb.source, 'stated');
  assert.strictEqual(be.proWeb.statedBecause, 'no_monthly_price');
  // Stripe answered, but its price list did not.
  moneyHub.__test.resetCache();
  seedStripe();
  stripeState.pricesFail = true;
  try {
    handlers = hubHandlers();
    be = (await req('GET', '/api/admin/money')).body.net.breakEven;
    assert.strictEqual(be.proWeb.source, 'stated');
    assert.strictEqual(be.proWeb.statedBecause, 'stripe_prices_unread');
  } finally {
    delete stripeState.pricesFail;
  }
});

test('the sales tax step reads the checkouts\' own switch, and says what a buyer is charged either way', async () => {
  const saved = process.env.STRIPE_AUTOMATIC_TAX;
  try {
    delete process.env.STRIPE_AUTOMATIC_TAX;
    handlers = hubHandlers();
    let r = await req('GET', '/api/admin/money');
    let s = ownerStep(r.body, 'sales_tax');
    assert.strictEqual(s.checkedBy, 'server');
    assert.strictEqual(s.state, 'todo');
    assert.strictEqual(s.optional, true);
    assert.match(s.words, /^STRIPE_AUTOMATIC_TAX is off, so web checkouts for Flock Pro and Roost charge the list price and add no sales tax\./);
    assert.deepStrictEqual(s.link, { href: 'https://dashboard.stripe.com/tax', text: 'Stripe Tax' });

    process.env.STRIPE_AUTOMATIC_TAX = 'true';
    moneyHub.__test.resetCache();
    handlers = hubHandlers();
    r = await req('GET', '/api/admin/money');
    s = ownerStep(r.body, 'sales_tax');
    assert.strictEqual(s.state, 'done');
    assert.match(s.words, /^STRIPE_AUTOMATIC_TAX is on, so Stripe Tax works out sales tax at each web checkout/);
  } finally {
    if (saved === undefined) delete process.env.STRIPE_AUTOMATIC_TAX; else process.env.STRIPE_AUTOMATIC_TAX = saved;
  }
});

// "Paying venues" on the Overview draws the line break-even's "Paying now"
// draws: a venue on a Roost trial is not paying yet (money hub audit
// 2026-10-03; it was counted, so the two figures disagreed during a trial).
test('the paying-venues count leaves trials out, as break-even does', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'services', 'moneyHub.js'), 'utf8');
  const start = src.indexOf("FROM venue_subscriptions\n          WHERE granted_reason = 'paid'");
  const at = start > -1 ? start : src.indexOf("FROM venue_subscriptions\r\n          WHERE granted_reason = 'paid'");
  assert.ok(at > -1, 'the paying-venues read moved');
  const sql = src.slice(at, at + 220);
  assert.match(sql, /status IN \('active', 'past_due'\)/);
  assert.doesNotMatch(sql, /trialing/);
});

test('an invoice marked paid outside Stripe takes no tax out of Stripe revenue', () => {
  const out = moneyHub.__test.summarizeInvoices([
    { status: 'paid', paid_out_of_band: true, currency: 'usd', amount_paid: 10800, status_transitions: { paid_at: MONTH.startUnix + 60 }, tax: 800 },
  ], { roles: new Map(), month: MONTH });
  assert.strictEqual(out.taxCents, 0, 'tax on money that never entered the balance was subtracted from it');
  assert.strictEqual(out.outOfBand, 1);
});

test('an expense list longer than the limit is flagged, so the totals are not read as whole', async () => {
  const row = (id) => ({ id, vendor: `V${id}`, product: null, category: null, kind: 'tooling', amount_cents: 1000, currency: 'USD', cadence: 'monthly', last_charged_on: null, renews_on: null, active: true, verified: true, note: null, replaces_line: null, is_credit: false, updated_at: null });
  const n = moneyHub.EXPENSE_LIST_LIMIT;
  const long = await moneyHub.readExpenses({ query: async () => ({ rows: Array.from({ length: n + 1 }, (_, i) => row(i + 1)) }) });
  assert.strictEqual(long.length, n);
  assert.strictEqual(long.truncated, true);
  const short = await moneyHub.readExpenses({ query: async () => ({ rows: [row(1)] }) });
  assert.strictEqual(short.truncated, false);
});

test('the App Store break-even uses the App Store price, with the 15% case beside the 30% one', () => {
  const net = moneyHub.buildNet({
    stripe: null,
    revenuecat: null,
    costs: { totals: { thisMonthCents: 10000, perMonthCents: 10000 } },
    pricing: { stated: [], appStore: [{ plan: 'monthly', listCents: 399 }] },
  });
  const app = net.breakEven.proAppStore;
  assert.strictEqual(app.priceCents, 399);
  assert.strictEqual(app.source, 'app_store');
  // $100 of burn at $3.99 less 30% ($2.793) is 36; at 15% ($3.3915) is 30.
  assert.strictEqual(app.needed, 36);
  assert.strictEqual(app.smallBusiness.commissionPct, 15);
  assert.strictEqual(app.smallBusiness.needed, 30);
  assert.strictEqual(net.appleSmallBusinessPct, 15);
  // An App Store price that differs from the web one is the one used.
  const dearer = moneyHub.buildNet({
    stripe: null, revenuecat: null,
    costs: { totals: { thisMonthCents: 10000, perMonthCents: 10000 } },
    pricing: { stated: [], appStore: [{ plan: 'monthly', listCents: 999 }] },
  });
  assert.strictEqual(dearer.breakEven.proAppStore.priceCents, 999);
  assert.ok(Number.isFinite(dearer.breakEven.proAppStore.netPerUnitExactCents));
});

// Licence exposures as data (2026-10-03): what licensing every plan for
// commercial use adds, and a recorded fix clearing its line.
test('plans outside their terms are listed with what licensing them adds, and a recorded fix clears them', () => {
  const pic = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const ids = pic.licence.items.map((i) => i.id);
  assert.ok(ids.includes('maptiler'), 'maptiler is missing');
  // Fixed in code (avatars drawn on our own server), so it left the list.
  assert.ok(!ids.includes('dicebear'));
  // Nothing Flock serves runs on Vercel since the move to Cloudflare Pages
  // (2026-11-05), so Hobby's terms are no exposure and Vercel Pro no fix.
  assert.ok(!ids.includes('vercel'));
  // Fixed in code too (2026-11-05): a release never requests CARTO's keyless
  // tiles (frontend/src/components/map/keylessBasemap.js).
  assert.ok(!ids.includes('carto'));
  assert.strictEqual(pic.licence.toComplyPerMonthCents, 3000, 'MapTiler Flex $30');
  assert.strictEqual(pic.licence.licensedPerMonthCents, pic.totals.perMonthCents + 3000);
  for (const i of pic.licence.items) assert.match(i.checked, /^\d{4}-\d{2}-\d{2}$/);
  const fixed = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Vercel', product: 'Pro', kind: 'infrastructure', amountCents: 2000, replacesLine: 'vercel' }),
      expense({ id: 2, vendor: 'MapTiler', product: 'Flex', kind: 'infrastructure', amountCents: 3000 }),
    ],
    month: MONTH,
  });
  assert.deepStrictEqual(fixed.licence.items.map((i) => i.id).sort(), []);
  assert.strictEqual(fixed.licence.toComplyPerMonthCents, 0);
  // A stopped or free row fixes nothing.
  const stopped = moneyHub.buildCostPicture({
    expenses: [expense({ id: 3, vendor: 'MapTiler', product: 'Flex', kind: 'infrastructure', amountCents: 3000, active: false })],
    month: MONTH,
  });
  assert.ok(stopped.licence.items.some((i) => i.id === 'maptiler'));
  // The row on the live list, tax included, clears it, and no code line
  // carries MapTiler, so the same $30 is never counted twice beside it.
  const live = moneyHub.buildCostPicture({
    expenses: [expense({ id: 4, vendor: 'MapTiler', product: 'Cloud Flex', kind: 'infrastructure', amountCents: 3180, renewsOn: '2026-11-07' })],
    month: MONTH,
  });
  assert.ok(!live.licence.items.some((i) => i.id === 'maptiler'));
  // With that row, as on the live list since 2026-10-07, no plan is outside
  // its terms, so the Overview has no "Plans outside their terms" row.
  assert.deepStrictEqual(live.licence.items, []);
  assert.strictEqual(live.licence.toComplyPerMonthCents, 0);
  assert.ok(!live.lines.some((l) => l.origin !== 'expense' && /maptiler/i.test(`${l.id} ${l.label}`)), 'a MapTiler code line would count the bill twice');
  assert.ok(live.lines.some((l) => l.origin === 'expense' && l.counted !== false && /MapTiler/.test(l.label)), 'the row itself counts');
  assert.deepStrictEqual(live.possibleDoubles, []);
});

// ===========================================================================
// MAPTILER USAGE ON THE HUB (2026-10-07): the meter's reading beside the
// allowances and the spending limit, and the two warnings the Overview raises.
// ===========================================================================

// A timeline as MapTiler answers it: the period's first day and one dataset
// per service and group.
function mtTimeline({ since = '2026-09-07', sessions = 0, requests = 0, search = 0 } = {}) {
  const day = (value) => [{ date: since, value }];
  return {
    since,
    until: '2026-10-06',
    datasets: [
      { group_id: 'session', item_id: 'maps', data: day(sessions) },
      { group_id: 'session', item_id: 'geocoding', data: day(search) },
      { group_id: 'request', item_id: 'tiles', data: day(requests) },
    ],
    legend: [
      { item_id: 'maps', label: 'Map sessions', description: null },
      { item_id: 'geocoding', label: 'Search sessions', description: null },
      { item_id: 'tiles', label: 'Tiles', description: null },
    ],
  };
}

test('MapTiler usage: read with the token, carried as counts beside the allowances, and the token goes nowhere', async () => {
  process.env.MAPTILER_SERVICE_TOKEN = MT_TOKEN;
  // 2026-10-07 is day 31 of the period that began 2026-09-07.
  mt.body = mtTimeline({ sessions: 1240, requests: 18300, search: 12 });
  handlers = hubHandlers();
  const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  const u = r.body.costs.maptilerUsage;
  assert.strictEqual(u.status, 'read');
  assert.strictEqual(u.sessions, 1240);
  assert.strictEqual(u.requests, 18300);
  assert.strictEqual(u.searchSessions, 12);
  assert.deepStrictEqual(u.included, { sessions: 25000, searchSessions: 3000, sessions3d: 10000, requests: 500000 });
  assert.strictEqual(u.period.since, '2026-09-07');
  assert.strictEqual(u.period.renewsOn, '2026-10-07');
  assert.strictEqual(u.overProjectedCents, 0);
  assert.deepStrictEqual(u.cap, { usd: 20, cents: 2000, checked: '2026-10-07' });
  assert.deepStrictEqual(u.near, []);
  assert.strictEqual(u.reachesCap, false);
  assert.strictEqual(u.headroomCents, 2000);
  // One call, with the token in the header MapTiler reads, and nowhere else.
  assert.strictEqual(mtCalls.length, 1);
  assert.strictEqual(mtCalls[0].auth, `Token ${MT_TOKEN}`);
  assert.ok(!mtCalls[0].url.includes(MT_TOKEN));
  assert.ok(!r.text.includes(MT_TOKEN), 'the token reached the payload');
  assert.ok(!lines.includes(MT_TOKEN), 'the token reached a log line');
  // Held: a reload does not ask MapTiler again.
  await req('GET', '/api/admin/money');
  assert.strictEqual(mtCalls.length, 1);
});

test('MapTiler usage: a refused token is a failed read with no numbers, said on the meter step', async () => {
  process.env.MAPTILER_SERVICE_TOKEN = MT_TOKEN;
  mt.status = 401;
  handlers = hubHandlers();
  const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  const u = r.body.costs.maptilerUsage;
  assert.strictEqual(u.status, 'failed');
  assert.match(u.reason, /refused the service token \(401\)/);
  assert.strictEqual(u.sessions, undefined, 'a failure is never a zero');
  assert.strictEqual(u.reachesCap, false);
  const step = ownerStep(r.body, 'maptiler_service_token');
  assert.strictEqual(step.state, 'done', 'the variable is set');
  assert.strictEqual(step.lastRead, 'failed');
  assert.match(step.words, /^MAPTILER_SERVICE_TOKEN is set, and the last read did not work: MapTiler refused the service token \(401\)/);
  assert.match(lines, /\[maptiler\] usage read refused: 401/);
  assert.ok(!lines.includes(MT_TOKEN) && !r.text.includes(MT_TOKEN));
});

test('MapTiler usage: 80% of either allowance is near, and an overage at the spending limit reaches it', () => {
  const mtu = require('../services/maptilerUsage');
  const judge = (counts, now = new Date(Date.UTC(2026, 9, 22, 12))) => moneyHub.judgeMaptilerUsage(
    mtu.summarize(mtu.parseTimeline(mtTimeline({ since: '2026-10-07', ...counts })), now)
  );
  // Day 16 of 31: 12,500 sessions is on pace for 24,219, which is 96%.
  let j = judge({ sessions: 12500, requests: 1000 });
  assert.deepStrictEqual(j.near.map((n) => [n.pool, n.pct]), [['sessions', 96]]);
  assert.strictEqual(j.reachesCap, false);
  // 80% already used counts even with no pace yet (day 1 withholds it).
  j = judge({ requests: 400000 }, new Date(Date.UTC(2026, 9, 7, 12)));
  assert.strictEqual(j.projected, null);
  assert.deepStrictEqual(j.near.map((n) => [n.pool, n.used, n.pct]), [['requests', 400000, 80]]);
  // Under 80% on both is quiet.
  j = judge({ sessions: 10000, requests: 100000 });
  assert.deepStrictEqual(j.near, []);
  // 18,000 sessions by day 16 is on pace for 34,875: 9,875 over at $2.50 per
  // 1,000 is $24.69, past the $20 limit.
  j = judge({ sessions: 18000 });
  assert.strictEqual(j.overProjectedCents, 2469);
  assert.strictEqual(j.reachesCap, true);
  assert.strictEqual(j.capReached, false, 'on pace for it, not there yet');
  assert.strictEqual(j.headroomCents, -469);
  // Already past it: 34,000 sessions used is $22.50 over.
  j = judge({ sessions: 34000 });
  assert.strictEqual(j.overSoFarCents, 2250);
  assert.strictEqual(j.capReached, true);
  // An unread meter judges nothing and keeps its reason.
  const unread = moneyHub.judgeMaptilerUsage({ status: 'unset', reason: 'MAPTILER_SERVICE_TOKEN is not set, so MapTiler was not asked.' });
  assert.deepStrictEqual([unread.status, unread.near, unread.reachesCap, unread.headroomCents], ['unset', [], false, null]);
  assert.strictEqual(unread.cap.usd, 20);
});

// ===========================================================================
// RESEND USAGE ON THE HUB (2026-10-08): today's and this month's emails
// against the free plan's caps, and the alerts the Overview turns into rows.
// ===========================================================================

test('Resend usage: read with the key, carried as counts beside the caps, and the key goes nowhere', async () => {
  process.env.RESEND_API_KEY = RS_KEY;
  rs.body = rsUsage({ daily: 12, monthly: 340 });
  handlers = hubHandlers();
  const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  const u = r.body.costs.resendUsage;
  assert.strictEqual(u.status, 'read');
  assert.deepStrictEqual(
    [u.daily.used, u.daily.limit, u.daily.resetsAt, u.daily.share],
    [12, 100, '2026-10-08T23:59:59.999Z', 0.12]
  );
  assert.deepStrictEqual(
    [u.monthly.used, u.monthly.limit, u.monthly.resetsAt],
    [340, 3000, '2026-10-28T08:20:02.910Z']
  );
  assert.match(u.daily.resetsWords, /^\d{1,2}:\d{2} [AP]M (today|tomorrow|on [A-Z][a-z]{2} \d{1,2}(, \d{4})?), New York time$/);
  assert.deepStrictEqual(u.included, { daily: 100, monthly: 3000 });
  assert.deepStrictEqual(u.alerts, []);
  // One call, with the key in the header Resend reads, and nowhere else.
  assert.strictEqual(rsCalls.length, 1);
  assert.strictEqual(rsCalls[0].url, 'https://api.resend.com/usage');
  assert.strictEqual(rsCalls[0].auth, `Bearer ${RS_KEY}`);
  assert.ok(!r.text.includes(RS_KEY), 'the key reached the payload');
  assert.ok(!lines.includes(RS_KEY), 'the key reached a log line');
  // Held: a reload does not ask Resend again.
  await req('GET', '/api/admin/money');
  assert.strictEqual(rsCalls.length, 1);
});

test('Resend usage: with no key Resend is not asked, and the reading says so with no numbers', async () => {
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const u = r.body.costs.resendUsage;
  assert.strictEqual(u.status, 'unset');
  assert.strictEqual(u.reason, 'RESEND_API_KEY is not set, so Resend was not asked.');
  assert.strictEqual(u.daily, undefined);
  assert.deepStrictEqual(u.alerts, []);
  assert.strictEqual(rsCalls.length, 0);
});

test('Resend usage: a refused key is a failed read with no numbers and no alert', async () => {
  process.env.RESEND_API_KEY = RS_KEY;
  rs.status = 401;
  handlers = hubHandlers();
  const { result: r, lines } = await capturingLogs(() => req('GET', '/api/admin/money'));
  assert.strictEqual(r.status, 200, r.text);
  const u = r.body.costs.resendUsage;
  assert.strictEqual(u.status, 'failed');
  assert.match(u.reason, /^Resend refused RESEND_API_KEY \(401\)/);
  assert.strictEqual(u.daily, undefined, 'a failure is never a zero');
  assert.strictEqual(u.monthly, undefined, 'a failure is never a zero');
  assert.deepStrictEqual(u.alerts, []);
  assert.match(lines, /\[resend\] usage read refused: 401/);
  assert.ok(!lines.includes(RS_KEY) && !r.text.includes(RS_KEY));
});

test('Resend usage: 80% of a cap is near, the cap itself is at it, and the reset is said in New York time', () => {
  const ru = require('../services/resendUsage');
  // 11:00 AM in New York on Oct 8.
  const noon = new Date(Date.UTC(2026, 9, 8, 15));
  const judge = (daily, monthly, now = noon) => moneyHub.judgeResendUsage(
    { status: 'read', reason: null, ...ru.parseUsage(rsUsage({ daily, monthly })), included: { daily: 100, monthly: 3000 } },
    now
  );
  // Under 80% of both is quiet.
  let j = judge(79, 2399);
  assert.deepStrictEqual(j.alerts, []);
  // Resend's day ends 23:59:59.999 UTC, so mail comes back at 8:00 PM, and
  // the month at 08:20:02.910 UTC on Oct 28, so 4:21 AM.
  assert.strictEqual(j.daily.resetsWords, '8:00 PM today, New York time');
  assert.strictEqual(j.monthly.resetsWords, '4:21 AM on Oct 28, New York time');
  // 80 of 100 is near; 2,400 of 3,000 is near.
  j = judge(80, 2400);
  assert.deepStrictEqual(j.alerts.map((a) => [a.window, a.level, a.used, a.limit, a.pct]), [
    ['daily', 'near', 80, 100, 80],
    ['monthly', 'near', 2400, 3000, 80],
  ]);
  // The cap itself, and past it, is at the cap, with the words for the reset.
  j = judge(100, 3120);
  assert.deepStrictEqual(j.alerts.map((a) => [a.window, a.level, a.pct]), [['daily', 'at', 100], ['monthly', 'at', 104]]);
  assert.strictEqual(j.alerts[0].resetsWords, '8:00 PM today, New York time');
  assert.strictEqual(j.alerts[0].resetsAt, '2026-10-08T23:59:59.999Z');
  // Late in the evening in New York the UTC day has already turned, so the
  // daily reset is tomorrow's.
  j = judge(99, 0, new Date(Date.UTC(2026, 9, 8, 1)));
  assert.strictEqual(j.daily.resetsWords, '8:00 PM tomorrow, New York time');
  assert.deepStrictEqual(j.alerts.map((a) => [a.window, a.level]), [['daily', 'near']]);
  // A window with no cap raises nothing.
  const uncapped = moneyHub.judgeResendUsage({ status: 'read', daily: { used: 500, limit: null, resetsAt: null, share: null }, monthly: { used: 0, limit: 3000, resetsAt: null, share: 0 } }, noon);
  assert.deepStrictEqual(uncapped.alerts, []);
  assert.strictEqual(uncapped.daily.resetsWords, null);
  // An unread meter judges nothing and keeps its reason.
  const unread = moneyHub.judgeResendUsage({ status: 'failed', reason: 'Resend answered 502, so there is no reading.' });
  assert.deepStrictEqual([unread.status, unread.reason, unread.alerts], ['failed', 'Resend answered 502, so there is no reading.', []]);
  assert.deepStrictEqual(moneyHub.judgeResendUsage(null).alerts, []);
  assert.strictEqual(moneyHub.judgeResendUsage(null).status, 'failed');
});

test('category and kind rows add up to the total they sit under', () => {
  const pic = moneyHub.buildCostPicture({
    expenses: Array.from({ length: 12 }, (_, i) => expense({ id: 200 + i, vendor: `Tool ${i}`, kind: 'tooling', category: `Cat ${i}`, cadence: 'yearly', amountCents: 10000 })),
    month: MONTH,
  });
  const sum = (rows, f) => rows.reduce((a, r) => a + r[f], 0);
  assert.strictEqual(sum(pic.byCategory, 'perMonthCents'), pic.totals.perMonthCents);
  assert.strictEqual(sum(pic.byKind, 'perMonthCents'), pic.totals.perMonthCents);
  assert.strictEqual(sum(pic.byCategory, 'thisMonthCents'), pic.totals.thisMonthCents);
  assert.strictEqual(sum(pic.byKind, 'thisMonthCents'), pic.totals.thisMonthCents);
});

test('the Costs tab ledger withholds a list past the limit, as the Overview does', () => {
  const rows = [];
  Object.defineProperty(rows, 'truncated', { value: true, enumerable: false });
  const ledger = moneyHub.costsLedger({ expenses: rows, reconciled: null, month: MONTH });
  assert.strictEqual(ledger.status, 'error');
  assert.match(ledger.readError, /more than \d+ rows/);
});

test('what each plan leaves, after Stripe fees and both of Apple\'s rates', () => {
  const nets = moneyHub.buildPlanNets();
  const of = (product, plan) => nets.find((n) => n.product === product && n.plan === plan);
  assert.strictEqual(of('pro', 'monthly').web.netPerMonthCents, 355);
  assert.strictEqual(of('pro', 'monthly').appStore.netPerMonthCents, 279);
  assert.strictEqual(of('pro', 'monthly').appStore.netPerMonthSmallBusinessCents, 339);
  assert.strictEqual(of('pro', 'yearly').web.netPerMonthCents, 238);
  assert.strictEqual(of('roost', 'monthly').web.netPerMonthCents, 9514);
  assert.strictEqual(of('roost', 'yearly').web.netPerMonthCents, 7951);
  assert.strictEqual(of('roost', 'founding').web.netPerMonthCents, 5658);
  assert.strictEqual(of('roost', 'monthly').appStore, null, 'Roost is never sold in the App Store');
  for (const n of nets) assert.strictEqual(n.web.netPerMonthCents + n.web.feesPerMonthCents, n.grossPerMonthCents);
});

test('cost per active person and per plan, withheld below the floor and without a burn', () => {
  const ok = moneyHub.buildUnitCosts({ burnCents: 44581, people: { status: 'ok', active: { last7: 25 }, plans: { madeLast7: 12 } } });
  assert.strictEqual(ok.perActivePersonCents, 1783);
  assert.strictEqual(ok.perPlanCents, Math.round(44581 / (12 * 30.4375 / 7)));
  const few = moneyHub.buildUnitCosts({ burnCents: 44581, people: { status: 'ok', active: { last7: 9 }, plans: { madeLast7: 3 } } });
  assert.strictEqual(few.perActivePersonCents, null);
  assert.strictEqual(few.perPlanCents, null);
  assert.strictEqual(moneyHub.buildUnitCosts({ burnCents: null, people: { status: 'ok' } }).status, 'unavailable');
});

// Second review of the hub overhaul (2026-10-03), each with its numbers.
test('only a dollar, recurring, paid bill clears a licence exposure', () => {
  const ids = (expenses) => moneyHub.buildCostPicture({ expenses, month: MONTH }).licence.items.map((i) => i.id);
  // A euro MapTiler bill is not in the dollar burn, so it fixes nothing.
  assert.ok(ids([expense({ id: 1, vendor: 'MapTiler', amountCents: 3000, currency: 'EUR' })]).includes('maptiler'));
  // Nor does a one-time charge.
  assert.ok(ids([expense({ id: 2, vendor: 'MapTiler', amountCents: 3000, cadence: 'one_time', lastChargedOn: MONTH.todayYmd })]).includes('maptiler'));
  // A paying MapTiler bill clears MapTiler by its vendor's name, so its $30
  // is not added again on top of the burn it is already in.
  const pic = moneyHub.buildCostPicture({ expenses: [expense({ id: 3, vendor: 'MapTiler', product: 'Cloud Flex', amountCents: 3180 })], month: MONTH });
  assert.ok(!pic.licence.items.some((i) => i.id === 'maptiler'));
  assert.strictEqual(pic.licence.toComplyPerMonthCents, 0);
});

test('a $0 stopped row does not take a code line out of this month', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const pic = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'Railway', amountCents: 0, active: false, lastChargedOn: MONTH.todayYmd, replacesLine: 'railway' })],
    month: MONTH,
  });
  assert.strictEqual(pic.totals.thisMonthCents, base.totals.thisMonthCents);
});

test('a stopped row and the active row that replaced it do not both count this month', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const railway = base.lines.find((l) => l.id === 'railway');
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Railway', amountCents: 4497, active: false, lastChargedOn: MONTH.todayYmd, replacesLine: 'railway' }),
      expense({ id: 2, vendor: 'Railway', product: 'Pro', amountCents: 5000, replacesLine: 'railway' }),
    ],
    month: MONTH,
  });
  assert.strictEqual(pic.totals.thisMonthCents, base.totals.thisMonthCents - railway.thisMonthCents + 5000);
  assert.strictEqual(pic.totals.perMonthCents, base.totals.perMonthCents - railway.perMonthCents + 5000);
});

test('an App Store price of $0 falls through to the stated price', () => {
  for (const row of [{ plan: 'monthly', listCents: 0 }, { plan: 'monthly', lastChargedCents: 0 }]) {
    const net = moneyHub.buildNet({ stripe: null, revenuecat: null, costs: { totals: { thisMonthCents: 10000, perMonthCents: 10000 } }, pricing: { stated: [], appStore: [row] } });
    assert.strictEqual(net.breakEven.proAppStore.source, 'stated');
    assert.strictEqual(net.breakEven.proAppStore.needed, 36);
    assert.strictEqual(net.breakEven.proAppStore.smallBusiness.needed, 30);
  }
});

// Third review of the hub overhaul (2026-10-03).
test('a $0 or one-time active replacement does not swallow a stopped bill paid this month', () => {
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const railway = base.lines.find((l) => l.id === 'railway');
  const stopped = expense({ id: 1, vendor: 'Railway', amountCents: 4497, active: false, lastChargedOn: MONTH.todayYmd, replacesLine: 'railway' });
  for (const active of [
    expense({ id: 2, vendor: 'Railway', amountCents: 0, replacesLine: 'railway' }),
    expense({ id: 3, vendor: 'Railway', amountCents: 10000, cadence: 'one_time', lastChargedOn: '2026-01-15', replacesLine: 'railway' }),
  ]) {
    const pic = moneyHub.buildCostPicture({ expenses: [stopped, active], month: MONTH });
    // The $44.97 actually paid this month is in this month.
    assert.strictEqual(pic.totals.thisMonthCents, base.totals.thisMonthCents - railway.thisMonthCents + 4497);
  }
});

test('a code line a non-paying row stands in for does not clear its licence exposure', () => {
  // No exposure on the list clears through a code line since Vercel's left it
  // (2026-11-05), so the rule is checked on one added for this test: the case
  // is a code line at $20 and a $0 row that still names it. That line is out
  // of the burn, so the exposure stays.
  const cm = require('../services/costModel');
  const line = cm.FIXED_MONTHLY.find((e) => e.id === 'vercel');
  const was = line.usd;
  line.usd = 20;
  const exposure = {
    id: 'code-line-fix', vendor: 'Vercel', plan: 'Hobby (free)', why: 'Set up for this test.', fix: 'Vercel Pro',
    fixUsdPerMonth: 20, resolvedBy: { codeLine: 'vercel' }, source: 'https://vercel.com/pricing', checked: '2026-11-05',
  };
  cm.LICENCE_EXPOSURES.push(exposure);
  try {
    const pic = moneyHub.buildCostPicture({ expenses: [expense({ id: 1, vendor: 'Vercel', amountCents: 0, replacesLine: 'vercel' })], month: MONTH });
    assert.ok(pic.licence.items.some((i) => i.id === 'code-line-fix'), 'a $0 stand-in cleared it');
    const counted = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
    assert.ok(!counted.licence.items.some((i) => i.id === 'code-line-fix'), 'a $20 code line that counts is the fix');
  } finally {
    line.usd = was;
    cm.LICENCE_EXPOSURES.splice(cm.LICENCE_EXPOSURES.indexOf(exposure), 1);
  }
});

// The expense list as a CSV (2026-10-03).
test('the CSV quotes every cell, keeps a typed formula as text, and keeps a credit a number', () => {
  const csv = moneyHub.expensesCsv([
    { vendor: '=HYPERLINK("http://x")', product: 'Pro "plan"', kind: 'tooling', cadence: 'monthly', amountCents: 2000, currency: 'USD', lastChargedOn: '2026-10-01', active: true, verified: true, note: '+1 seat', isCredit: false },
    { vendor: 'Refund', kind: 'other', cadence: 'one_time', amountCents: 500, currency: 'USD', active: false, verified: false, note: '@sum', isCredit: true },
  ]);
  const [head, a, b] = csv.split('\r\n');
  assert.match(head, /^"Vendor","Product","Kind"/);
  assert.ok(a.startsWith('"\'=HYPERLINK(""http://x"")","Pro ""plan""",'), a);
  assert.match(a, /"20\.00","USD","2026-10-01"/);
  assert.ok(a.endsWith('"\'+1 seat"'), a);
  assert.match(b, /"-5\.00"/, 'a credit is a negative number, not text');
  assert.ok(b.endsWith('"\'@sum"'), b);
  assert.ok(csv.endsWith('\r\n'));
});

test('the export route sends the list as CSV text with a dated file name, and refuses a partial list', async () => {
  handlers = [[/FROM business_expenses/, () => ({ rows: [dbRow({ id: 1, vendor: 'Vercel', kind: 'infrastructure', amount_cents: 2000, cadence: 'monthly' })] })]];
  let r = await req('GET', '/api/admin/expenses/export');
  assert.strictEqual(r.status, 200, r.text);
  assert.match(r.body.filename, /^flock-expenses-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.strictEqual(r.body.rows, 1);
  assert.match(r.body.csv, /"Vercel"/);
  const many = Array.from({ length: moneyHub.EXPENSE_LIST_LIMIT + 1 }, (_, i) => dbRow({ id: i + 1, vendor: `V${i}`, kind: 'tooling', amount_cents: 100, cadence: 'monthly' }));
  handlers = [[/FROM business_expenses/, () => ({ rows: many })]];
  r = await req('GET', '/api/admin/expenses/export');
  assert.strictEqual(r.status, 409);
  assert.match(r.body.error, /would leave some out/);
});

// Renewal totals for the next week, month and quarter (2026-10-03).
test('a monthly bill is every charge inside the window, so three in the next 90 days', () => {
  const today = MONTH.todayYmd;
  const in10 = moneyHub.__test.addMonthsYmd(today, 0);
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Design suite', product: 'Team', kind: 'tooling', cadence: 'monthly', amountCents: 20000, renewsOn: in10 }),
      expense({ id: 2, vendor: 'Euro tool', kind: 'tooling', cadence: 'monthly', amountCents: 1000, currency: 'EUR', renewsOn: in10 }),
    ],
    month: MONTH,
  });
  const by = Object.fromEntries(pic.upcomingTotals.map((t) => [t.days, t]));
  assert.strictEqual(pic.upcomingWindowDays, 90);
  assert.strictEqual(by[7].cents, 20000);
  assert.strictEqual(by[90].charges, 3, 'a monthly bill renews three times in 90 days');
  assert.strictEqual(by[90].cents, 60000);
  assert.strictEqual(by[90].bills, 1, 'the euro bill has no dollar figure to add');
});

// The price sheet (2026-10-03).
test('the price sheet lists every bill and rate card once, never checked and oldest first', () => {
  const cm = require('../services/costModel');
  const ps = moneyHub.buildPriceSheet({
    expenses: [
      expense({ id: 1, vendor: 'Design suite', product: 'Team', kind: 'tooling', amountCents: 20000, verified: true, lastChargedOn: '2026-09-13' }),
      expense({ id: 2, vendor: 'Mystery', kind: 'tooling', amountCents: 500, verified: false }),
      expense({ id: 3, vendor: 'Old', kind: 'tooling', amountCents: 500, verified: true, lastChargedOn: '2026-06-01', active: false }),
    ],
    todayYmd: '2026-10-03',
  });
  const ids = ps.rows.map((r) => r.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'a line appears twice');
  for (const e of [...cm.FIXED_MONTHLY, ...cm.FIXED_ANNUAL, ...cm.ONE_TIME]) {
    // An ended subscription (endedOn) is not a price paid now, like a stopped bill.
    if (e.endedOn) assert.ok(!ids.includes(`code-${e.id}`), `${e.id} ended on ${e.endedOn} and is still on the sheet`);
    else assert.ok(ids.includes(`code-${e.id}`), e.id);
  }
  assert.ok(cm.FIXED_MONTHLY.some((e) => e.id === 'besttime-subscription' && e.endedOn), 'the cancelled BestTime line is the ended case this checks');
  for (const l of cm.RECONCILED.lines) assert.ok(ids.includes(`rec-${l.id}`), l.id);
  for (const k of Object.keys(cm.RATES)) assert.ok(ids.includes(`rate-${k}`), k);
  assert.ok(!ids.includes('expense-3'), 'a stopped bill is not a price paid now');
  assert.strictEqual(ps.rows[0].id, 'expense-2', 'never checked comes first');
  assert.strictEqual(ps.rows[0].stale, true);
  const paid = ps.rows.find((r) => r.id === 'expense-1');
  assert.strictEqual(paid.ageDays, 20);
  assert.strictEqual(paid.stale, false);
  const dated = ps.rows.filter((r) => r.checkedOn);
  for (let i = 1; i < dated.length; i += 1) assert.ok(dated[i - 1].checkedOn <= dated[i].checkedOn, 'oldest check first');
});

// Bills that jumped on the last one (2026-10-03).
test('a reconciled bill more than a quarter above the last one is flagged, a smaller one is not', () => {
  const railway = (usdPerMonth, previous) => ({ lines: [{ id: 'railway', label: 'Railway (backend and Postgres)', usdPerMonth, asOf: '2026-10-07', previous }] });
  // The reading of 2026-10-07 against the receipt before it: $45.73
  // estimated after a $24.52 bill.
  const up = moneyHub.billJumps(railway(45.73, { usdPerMonth: 24.52, period: 'Aug 15 to Sep 15, 2026', paidOn: '2026-09-15' }));
  assert.strictEqual(up.length, 1);
  assert.strictEqual(up[0].fromCents, 2452);
  assert.strictEqual(up[0].fromPeriod, 'Aug 15 to Sep 15, 2026');
  assert.strictEqual(up[0].toCents, 4573);
  assert.strictEqual(up[0].pct, 87);
  // A dashboard figure is compared with the same previous bill.
  assert.deepStrictEqual(moneyHub.billJumps(railway(26, { usdPerMonth: 24.52, period: 'Aug 15 to Sep 15, 2026' })), [], 'a 6% rise is not a jump');
  // The reading of 2026-11-05 against the $42.99 receipt of 2026-10-15.
  assert.deepStrictEqual(moneyHub.billJumps(railway(33.40, { usdPerMonth: 42.99, period: 'Sep 15 to Oct 15, 2026', paidOn: '2026-10-15' })), [], 'a bill that went down is not a jump');

  // The code's own lines go through the same rule, each against its own last
  // bill. Worked out from the seed rather than pinned, so a new reading needs
  // no edit here.
  const seed = require('../services/costModel').RECONCILED.lines;
  const expected = seed.filter((l) => l.previous && ((l.usdPerMonth - l.previous.usdPerMonth) / l.previous.usdPerMonth) * 100 > 25).map((l) => l.id);
  assert.deepStrictEqual(moneyHub.billJumps(null).map((j) => j.id), expected);
  const pic = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  assert.deepStrictEqual(pic.jumps.map((j) => j.id), expected);
});

// Review of the new hub features (2026-10-03).
test('renewal totals step from the bill\'s own date, so the 31st is not pulled to the 30th', () => {
  const totals = (today, x) => Object.fromEntries(moneyHub.buildCostPicture({ expenses: [x], month: moneyHub.monthOf(today) }).upcomingTotals.map((t) => [t.days, t]));
  const m = totals('2026-04-30', expense({ id: 1, vendor: 'A', kind: 'tooling', cadence: 'monthly', amountCents: 10000, renewsOn: '2026-03-31' }));
  assert.strictEqual(m[30].charges, 1, 'Apr 30 then May 31: one charge in the 30 days to May 30');
  assert.strictEqual(m[30].cents, 10000);
  const q = totals('2026-02-28', expense({ id: 2, vendor: 'B', kind: 'tooling', cadence: 'quarterly', amountCents: 30000, renewsOn: '2025-11-30' }));
  assert.strictEqual(q[90].charges, 1);
});

test('a figure saved from the dashboard is compared with the one it replaced', () => {
  const saved = (now, prev) => ({ lines: [{ id: 'railway', label: 'Railway', usdPerMonth: now, asOf: '2026-10-16', previous: prev }] });
  assert.deepStrictEqual(moneyHub.billJumps(saved(50, { usdPerMonth: 44.97, period: null, paidOn: '2026-10-03' })), [], 'an 11% rise on the figure it replaced is not a jump');
  assert.strictEqual(moneyHub.billJumps(saved(24, { usdPerMonth: 18.63, period: null, paidOn: '2026-10-01' }))[0].pct, 29);
  assert.deepStrictEqual(moneyHub.billJumps(saved(50, null)), [], 'a row saved before migration 115 sits out');
});

test('the price sheet keeps a euro amount and leaves out a line an expense stands in for', () => {
  const ps = moneyHub.buildPriceSheet({
    expenses: [
      expense({ id: 1, vendor: 'Euro tool', kind: 'tooling', amountCents: 2000, currency: 'EUR', verified: true, lastChargedOn: '2026-09-20' }),
      expense({ id: 2, vendor: 'Railway', kind: 'infrastructure', amountCents: 2500, replacesLine: 'railway', verified: true, lastChargedOn: '2026-09-15' }),
    ],
    todayYmd: '2026-10-03',
  });
  const euro = ps.rows.find((r) => r.id === 'expense-1');
  assert.strictEqual(euro.priceCents, null);
  assert.strictEqual(euro.amountCents, 2000);
  assert.strictEqual(euro.currency, 'EUR');
  assert.ok(!ps.rows.some((r) => r.id === 'rec-railway'), 'the replaced Railway line still showed beside its replacement');
  assert.ok(ps.rows.some((r) => r.id === 'expense-2'));
});

// Hardening review of the afternoon's money work (2026-10-03, an earlier change).
test('a bill charged today is not due again this week', () => {
  const pic = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'Tool', kind: 'tooling', cadence: 'monthly', amountCents: 10000, lastChargedOn: MONTH.todayYmd })],
    month: MONTH,
  });
  const by = Object.fromEntries(pic.upcomingTotals.map((t) => [t.days, t]));
  assert.strictEqual(by[7].cents, 0, 'a bill paid today read as due this week');
  assert.strictEqual(by[90].charges, 2, 'next month and the month after');
});

test('a rise of 25.49% is a jump, though it rounds to 25', () => {
  const jumps = moneyHub.billJumps({ lines: [{ id: 'x', label: 'X', usdPerMonth: 125.49, asOf: '2026-10-03', previous: { usdPerMonth: 100 } }] });
  assert.strictEqual(jumps.length, 1);
  assert.strictEqual(jumps[0].pct, 25);
});

test('what each plan leaves is worked from the live Stripe and App Store prices when they were read', () => {
  const nets = moneyHub.buildPlanNets({
    stated: [{ product: 'pro', plan: 'monthly', liveCents: 599, liveUsable: true }],
    appStore: [{ plan: 'monthly', listCents: 999 }],
  });
  const pro = nets.find((n) => n.product === 'pro' && n.plan === 'monthly');
  assert.strictEqual(pro.priceCents, 599);
  assert.strictEqual(pro.source, 'stripe');
  assert.strictEqual(pro.appStore.priceCents, 999);
  assert.strictEqual(pro.appStore.source, 'app_store');
  assert.strictEqual(pro.appStore.netPerMonthCents, Math.round(999 * 0.7));
  // A plan Stripe did not answer for stays at the stated price, and says so.
  const yearly = nets.find((n) => n.product === 'pro' && n.plan === 'yearly');
  assert.strictEqual(yearly.source, 'stated');
  assert.strictEqual(yearly.priceCents, 2999);
});

test('the Costs tab ledger names a partial list as partial', () => {
  const rows = [];
  Object.defineProperty(rows, 'truncated', { value: true, enumerable: false });
  assert.strictEqual(moneyHub.costsLedger({ expenses: rows, reconciled: null, month: MONTH }).truncated, true);
  assert.strictEqual(moneyHub.costsLedger({ expenses: [], reconciled: null, month: MONTH }).truncated, false);
});

test('a live Stripe price of $0 is the price, not a reason to fall back', () => {
  const pro = moneyHub.buildPlanNets({ stated: [{ product: 'pro', plan: 'monthly', liveCents: 0, liveUsable: true }] })
    .find((n) => n.product === 'pro' && n.plan === 'monthly');
  assert.strictEqual(pro.priceCents, 0);
  assert.strictEqual(pro.source, 'stripe');
  assert.strictEqual(pro.web.netPerMonthCents, 0);
});

test('a check falls due by what was checked: a yearly bill after a year, a one-time charge never', () => {
  // 2026-10-04: the Apple Developer Program, charged in June, sat in the
  // attention list as a price to re-check, and every past one-time payment
  // would have joined it 60 days after it was made.
  const ps = moneyHub.buildPriceSheet({
    expenses: [
      expense({ id: 1, vendor: 'Apple', product: 'Developer Program', kind: 'infrastructure', cadence: 'yearly', amountCents: 9900, verified: true, lastChargedOn: '2026-06-15' }),
      expense({ id: 2, vendor: 'Filing', kind: 'company', cadence: 'one_time', amountCents: 12500, verified: true, lastChargedOn: '2026-01-10' }),
      expense({ id: 3, vendor: 'Monthly tool', kind: 'tooling', cadence: 'monthly', amountCents: 2000, verified: true, lastChargedOn: '2026-07-20' }),
      expense({ id: 4, vendor: 'Old yearly', kind: 'tooling', cadence: 'yearly', amountCents: 5000, verified: true, lastChargedOn: '2025-09-01' }),
      expense({ id: 5, vendor: 'Unread receipt', kind: 'tooling', cadence: 'one_time', amountCents: 700, verified: false, lastChargedOn: '2026-09-30' }),
    ],
    todayYmd: '2026-10-04',
  });
  const row = (id) => ps.rows.find((r) => r.id === id);
  assert.strictEqual(row('expense-1').stale, false, 'a yearly bill 111 days after its charge is not due');
  assert.strictEqual(row('expense-2').stale, false, 'a one-time charge is never due');
  assert.strictEqual(row('expense-3').stale, true, 'a monthly bill with no charge for 76 days is due');
  assert.strictEqual(row('expense-4').stale, true, 'a yearly bill past its renewal with no new charge is due');
  assert.strictEqual(row('expense-5').stale, true, 'a bill never checked against a receipt is due');
  const cm = require('../services/costModel');
  for (const e of cm.ONE_TIME) assert.strictEqual(row(`code-${e.id}`).dueAfterDays, null, e.id);
  for (const e of cm.FIXED_ANNUAL) assert.strictEqual(row(`code-${e.id}`).dueAfterDays, 60, e.id);
});

// ===========================================================================
// A BILL THAT ENDS RATHER THAN RENEWS (migration 117, 2026-10-06). An App
// Store subscription with its renewal turned off showed as a renewal on the
// day it ended, counted in the next 30 days of charges, and stayed in the
// burn for good; marked stopped early, it left a month it was still running
// in. Each test runs on fixed dates, so none depends on the day it runs.
// ===========================================================================

// Charged Sep 20 for a month, renewal turned off, so it ends Oct 20: the
// renewal date it carried.
const ENDING = {
  id: 1, vendor: 'Store tool', product: 'Plus', kind: 'tooling', category: 'Tools', cadence: 'monthly',
  amountCents: 3180, lastChargedOn: '2026-09-20', renewsOn: '2026-10-20', endsOn: '2026-10-20',
};
const pictureOn = (today, expenses) => moneyHub.buildCostPicture({ expenses, month: moneyHub.monthOf(today) });

test('a bill set to end counts until its end date, renews only before it, and counts nowhere after', () => {
  const sub = expense(ENDING);
  const base = (today) => pictureOn(today, []);

  // Before the end: in the burn and in this month, and no renewal on the day
  // it ends, in the list or in any of the totals.
  let pic = pictureOn('2026-10-06', [sub]);
  assert.strictEqual(pic.totals.perMonthCents - base('2026-10-06').totals.perMonthCents, 3180);
  assert.strictEqual(pic.totals.thisMonthCents - base('2026-10-06').totals.thisMonthCents, 3180);
  assert.deepStrictEqual(pic.upcoming, [], 'the renewal on the day it ends was listed');
  for (const t of pic.upcomingTotals) assert.strictEqual(t.cents, 0, `the next ${t.days} days counted a charge that never comes`);
  // burnChangeCents is what the burn does the day it ends, which for a bill
  // standing in for no code line is its own share taken off (review
  // 2026-10-06 added it, with the code lines a bill gives back).
  assert.deepStrictEqual(pic.ending, [{
    expenseId: 1, label: 'Store tool, Plus', endsOn: '2026-10-20', amountCents: 3180, currency: 'USD', cadence: 'monthly', isCredit: false, perMonthCents: 3180,
    burnChangeCents: -3180, restores: [],
  }]);
  assert.deepStrictEqual(pic.afterEnding, {
    burnCents: base('2026-10-06').totals.perMonthCents, changeCents: -3180, by: '2026-10-20', bills: 1, label: 'Store tool, Plus',
  });
  const line = pic.lines.find((l) => l.expenseId === 1);
  assert.strictEqual(line.endsOn, '2026-10-20');
  assert.strictEqual(line.ended, false);

  // From the day it ends: out of the burn, and still in the month it ran in.
  pic = pictureOn('2026-10-20', [sub]);
  assert.strictEqual(pic.totals.perMonthCents, base('2026-10-20').totals.perMonthCents);
  assert.strictEqual(pic.totals.thisMonthCents - base('2026-10-20').totals.thisMonthCents, 3180, 'October still carries a bill that ran into it');
  assert.deepStrictEqual(pic.ending, []);
  assert.strictEqual(pic.afterEnding, null);
  assert.strictEqual(pic.lines.find((l) => l.expenseId === 1).ended, true);

  // The month after: nowhere, and still no renewal worked out past the end.
  pic = pictureOn('2026-11-05', [sub]);
  assert.strictEqual(pic.totals.thisMonthCents, base('2026-11-05').totals.thisMonthCents);
  assert.strictEqual(pic.totals.perMonthCents, base('2026-11-05').totals.perMonthCents);
  assert.deepStrictEqual(pic.upcoming, []);
  assert.strictEqual(moneyHub.__test.nextChargeOn(sub, '2026-11-05'), null);
});

test('marking a bill stopped as well keeps the month it ran in, and a stopped bill with no end date keeps the old rule', () => {
  const base = pictureOn('2026-10-25', []);
  // Ended on Oct 20 and then marked stopped: October ran it, so October keeps it.
  const both = pictureOn('2026-10-25', [expense({ ...ENDING, active: false })]);
  assert.strictEqual(both.totals.thisMonthCents - base.totals.thisMonthCents, 3180);
  assert.strictEqual(both.totals.perMonthCents, base.totals.perMonthCents);
  // The same bill stopped with no end date counts in the month it was last
  // charged, which was September.
  const plain = pictureOn('2026-10-25', [expense({ ...ENDING, active: false, endsOn: null })]);
  assert.strictEqual(plain.totals.thisMonthCents, base.totals.thisMonthCents);
});

test('a bill charged on or after its end date renewed after all: it runs, and is named so the date is cleared', () => {
  // One App Store "expiring" notice was followed by a renewal and a receipt.
  const renewed = expense({ ...ENDING, lastChargedOn: '2026-10-20', renewsOn: '2026-11-20' });
  assert.strictEqual(moneyHub.__test.endOf(renewed, '2026-10-25'), 'renewed');
  const base = pictureOn('2026-10-25', []);
  const pic = pictureOn('2026-10-25', [renewed]);
  assert.strictEqual(pic.totals.perMonthCents - base.totals.perMonthCents, 3180, 'a bill still being paid left the burn');
  assert.deepStrictEqual(pic.upcoming.map((u) => u.on), ['2026-11-20']);
  assert.deepStrictEqual(pic.ending, []);
  // A bill paid ahead has no last bill after its end date to wait for.
  assert.deepStrictEqual(pic.chargedPastEnd, [{ expenseId: 1, label: 'Store tool, Plus', endsOn: '2026-10-20', lastChargedOn: '2026-10-20', cadence: 'monthly', lastBillBy: null }]);
  // A stopped row is out either way, so there is nothing to clear.
  assert.deepStrictEqual(pictureOn('2026-10-25', [expense({ ...ENDING, lastChargedOn: '2026-10-20', active: false })]).chargedPastEnd, []);
});

test('a usage bill is billed after the use, so its last bill after the end date is not a renewal', () => {
  // Build minutes stopped on Oct 1 and their invoice was paid on Oct 2.
  const metered = expense({ id: 7, vendor: 'Build service', kind: 'tooling', cadence: 'usage', amountCents: 13015, lastChargedOn: '2026-10-02', endsOn: '2026-10-01' });
  assert.strictEqual(moneyHub.__test.endOf(metered, '2026-10-06'), 'ended');
  const base = pictureOn('2026-10-06', []);
  const pic = pictureOn('2026-10-06', [metered]);
  assert.deepStrictEqual(pic.chargedPastEnd, []);
  assert.strictEqual(pic.totals.perMonthCents, base.totals.perMonthCents, 'out of the burn from the day it ended');
  assert.strictEqual(pic.totals.thisMonthCents - base.totals.thisMonthCents, 13015, 'its last bill was paid this month');
  // A subscription paid ahead with the same dates did renew.
  assert.strictEqual(moneyHub.__test.endOf({ ...metered, cadence: 'monthly' }, '2026-10-06'), 'renewed');
});

test('a usage bill still charged long after its end date outran it: it runs, and is named so the charge is checked against its invoice', () => {
  // Review 2026-10-06: set to end Sep 30 and still paid on Dec 2, it had left
  // the burn, the price sheet and the CSV, its licence came back as unpaid,
  // and nothing named the date.
  const flex = expense({ id: 4, vendor: 'MapTiler', product: 'Flex', kind: 'infrastructure', cadence: 'usage', amountCents: 3000, lastChargedOn: '2026-12-02', endsOn: '2026-09-30' });
  assert.strictEqual(moneyHub.__test.endOf(flex, '2026-12-10'), 'renewed');
  const base = pictureOn('2026-12-10', []);
  const pic = pictureOn('2026-12-10', [flex]);
  assert.strictEqual(pic.totals.perMonthCents - base.totals.perMonthCents, 3000, 'a bill still being paid left the burn');
  // Named as a usage bill, with the day its last bill was expected by, so
  // the screen does not say any charge after the end date is a renewal
  // (second review 2026-10-06), and says what the dates show: a charge later
  // than that day, to check against the invoice. The dates alone do not show
  // that it paid for use after the end date (review 2026-10-06).
  assert.deepStrictEqual(pic.chargedPastEnd, [{ expenseId: 4, label: 'MapTiler, Flex', endsOn: '2026-09-30', lastChargedOn: '2026-12-02', cadence: 'usage', lastBillBy: '2026-10-29' }]);
  assert.ok(!pic.licence.items.some((i) => i.id === 'maptiler'), 'a plan being paid for read as unlicensed');
  assert.ok(moneyHub.buildPriceSheet({ expenses: [flex], todayYmd: '2026-12-10' }).rows.some((r) => r.id === 'expense-4'));
  assert.match(moneyHub.expensesCsv([flex], '2026-12-10').split('\r\n')[1], /"2026-09-30","yes"/);
  assert.strictEqual(moneyHub.costsLedger({ expenses: [flex], month: moneyHub.monthOf('2026-12-10') }).activeRows, 1);
  // Two months on, from the first of the month.
  assert.strictEqual(moneyHub.__test.endOf({ ...flex, endsOn: '2026-10-01', lastChargedOn: '2026-12-01' }, '2026-12-10'), 'renewed');
  // A stopped row is out either way, so there is nothing to clear.
  assert.deepStrictEqual(pictureOn('2026-12-10', [{ ...flex, active: false }]).chargedPastEnd, []);
});

test('a usage charge later than its last bill was expected is listed with its dates alone, which do not say what it paid for', () => {
  // Review 2026-10-06: set to end Sep 1, its August invoice paid on Oct 2 is
  // later than the Sep 30 its last bill was expected by, with no use in
  // September. It runs and is listed with the dates, for the screen to send
  // the owner to the invoice; nothing in the entry says what it paid for.
  const metered = expense({ id: 9, vendor: 'Build service', kind: 'tooling', cadence: 'usage', amountCents: 13015, lastChargedOn: '2026-10-02', endsOn: '2026-09-01' });
  assert.strictEqual(moneyHub.__test.endOf(metered, '2026-10-06'), 'renewed');
  assert.deepStrictEqual(pictureOn('2026-10-06', [metered]).chargedPastEnd, [{ expenseId: 9, label: 'Build service', endsOn: '2026-09-01', lastChargedOn: '2026-10-02', cadence: 'usage', lastBillBy: '2026-09-30' }]);
});

test('a usage bill\'s last bill has only until its vendor could send it, so the first charge for use after the end date outruns it', () => {
  // Second review 2026-10-06: the last bill had a month and a week, which
  // read the first charge for use after the end date as the last bill
  // whenever the date fell on the 1st or in a month's last week. Set to end
  // Sep 30 by a vendor that bills the calendar month on the 2nd, the Nov 2
  // charge for October left the burn for all of November.
  const flex = expense({ id: 4, vendor: 'MapTiler', product: 'Flex', kind: 'infrastructure', cadence: 'usage', amountCents: 3000, lastChargedOn: '2026-11-02', endsOn: '2026-09-30' });
  assert.strictEqual(moneyHub.__test.endOf(flex, '2026-11-10'), 'renewed');
  const pic = pictureOn('2026-11-10', [flex]);
  assert.strictEqual(pic.totals.perMonthCents - pictureOn('2026-11-10', []).totals.perMonthCents, 3000, 'a bill still being paid left the burn');
  assert.deepStrictEqual(pic.chargedPastEnd.map((x) => x.expenseId), [4]);
  assert.ok(!pic.licence.items.some((i) => i.id === 'maptiler'), 'a plan being paid for read as unlicensed');

  const endOn = (endsOn, lastChargedOn) => moneyHub.__test.endOf({ ...flex, endsOn, lastChargedOn }, '2026-12-10');
  // The calendar month billed on the 2nd: Oct 2 is September's last bill.
  assert.strictEqual(endOn('2026-09-30', '2026-10-02'), 'ended');
  // The calendar month billed on the 1st: set to end Oct 1, Oct 1 is
  // September's bill and Nov 1 is October's.
  assert.strictEqual(endOn('2026-10-01', '2026-10-01'), 'ended');
  assert.strictEqual(endOn('2026-10-01', '2026-11-01'), 'renewed');
  // The build service bills its cycle on the 2nd: set to end Oct 1, its last
  // bill came Oct 2 (the test above), and kept on, the next comes Nov 2.
  assert.strictEqual(endOn('2026-10-01', '2026-11-02'), 'renewed');
  // A plan set to end on its own billing day: that day bills its last cycle,
  // and a month on bills a cycle that began on the end date.
  assert.strictEqual(endOn('2026-10-15', '2026-11-14'), 'ended');
  assert.strictEqual(endOn('2026-10-15', '2026-11-15'), 'renewed');
  // A cycle billed on the 29th that holds Sep 29 is billed Oct 29.
  assert.strictEqual(endOn('2026-09-30', '2026-10-29'), 'ended');
  assert.strictEqual(endOn('2026-09-30', '2026-10-30'), 'renewed');
  // Set to end early in a month, the calendar month holding its last days is
  // billed in the first week of the next one.
  assert.strictEqual(endOn('2026-10-03', '2026-11-05'), 'ended');
  assert.strictEqual(endOn('2026-10-03', '2026-11-07'), 'ended');
  assert.strictEqual(endOn('2026-10-03', '2026-11-08'), 'renewed');
});

// Review 2026-10-06, the short months: the cycle rule counted a month on from
// the end date and then took a day off, and a month on from the 29th, 30th or
// 31st is clamped to a short month's last day before the day comes off. Set
// to end Jan 31, 2027, the last bill had until Feb 27, while the cycle billed
// on the 30th holds Jan 30, the last day of use, and closes on Feb 28, the
// 30th clamped into February. That last bill read as a renewal and put a $30
// bill back into March and into the burn.
//
// [end date, last bill expected by, the last day of use and the cycle that
// closes last on it]
const USAGE_LAST_BILL_BY = [
  // A month on from the last day of use, on the same date clamped to a short
  // month's last day.
  ['2027-01-29', '2027-02-28', 'Jan 28, billed on the 28th'],
  ['2027-01-30', '2027-02-28', 'Jan 29, billed on the 29th, clamped to Feb 28'],
  ['2027-01-31', '2027-02-28', 'Jan 30, billed on the 30th, clamped to Feb 28'],
  ['2028-01-29', '2028-02-28', 'Jan 28, billed on the 28th; on Feb 29 the 29th bills a cycle that began on the end date'],
  ['2028-01-30', '2028-02-29', 'Jan 29, billed on the 29th, in a leap year'],
  ['2028-01-31', '2028-02-29', 'Jan 30, billed on the 30th, clamped to Feb 29'],
  ['2026-03-31', '2026-04-30', 'Mar 30, billed on the 30th'],
  ['2026-05-31', '2026-06-30', 'May 30, billed on the 30th'],
  ['2026-08-31', '2026-09-30', 'Aug 30, billed on the 30th'],
  ['2026-10-31', '2026-11-30', 'Oct 30, billed on the 30th'],
  ['2026-12-31', '2027-01-30', 'Dec 30, billed on the 30th; on Jan 31 the 31st bills a cycle that began on the end date'],
  // A last day of use that ends its month is the billing date of every cycle
  // billed on that day or later, and the one billed on the 31st closes last.
  ['2027-02-01', '2027-02-28', 'Jan 31, billed on the 31st, clamped to Feb 28'],
  ['2028-02-01', '2028-02-29', 'Jan 31, billed on the 31st, clamped to Feb 29'],
  ['2027-03-01', '2027-03-31', 'Feb 28, the billing date of the 28th to the 31st, and the 31st bills next on Mar 31'],
  ['2028-03-01', '2028-03-31', 'Feb 29, the billing date of the 29th to the 31st, and the 31st bills next on Mar 31'],
  ['2026-04-01', '2026-04-30', 'Mar 31, billed on the 31st, clamped to Apr 30'],
  ['2026-09-01', '2026-09-30', 'Aug 31, billed on the 31st, clamped to Sep 30'],
  ['2027-01-01', '2027-01-31', 'Dec 31, billed on the 31st'],
  // Nothing clamped.
  ['2026-07-31', '2026-08-30', 'Jul 30, billed on the 30th'],
  ['2026-09-30', '2026-10-29', 'Sep 29, billed on the 29th'],
  ['2028-02-29', '2028-03-28', 'Feb 28, billed on the 28th'],
  // The calendar month, billed in the first week of the next one, is later.
  ['2026-10-03', '2026-11-07', 'Oct 2, in October, billed by Nov 7'],
];

const dayAfter = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

test('a usage bill\'s last bill has until a month on from its last day of use, on that date clamped to a short month\'s last day', () => {
  const flex = expense({ id: 4, vendor: 'MapTiler', product: 'Flex', kind: 'infrastructure', cadence: 'usage', amountCents: 3000 });
  for (const [endsOn, by, why] of USAGE_LAST_BILL_BY) {
    assert.strictEqual(moneyHub.__test.usageLastBillBy(endsOn), by, `set to end ${endsOn}: ${why}`);
    // A charge on that day is the last bill; one the day after is later than it.
    assert.strictEqual(moneyHub.__test.endOf({ ...flex, endsOn, lastChargedOn: by }, '2029-01-01'), 'ended', `set to end ${endsOn}, charged ${by}`);
    assert.strictEqual(moneyHub.__test.endOf({ ...flex, endsOn, lastChargedOn: dayAfter(by) }, '2029-01-01'), 'renewed', `set to end ${endsOn}, charged ${dayAfter(by)}`);
  }
});

test('the last bill is expected by the latest day any monthly billing day, or the calendar month, could send it, for every end date from 2024 to 2032', () => {
  // Worked out from the calendar itself, apart from the hub's date helpers:
  // for each billing day from the 1st to the 31st, clamped to each month's
  // last day, the first billing date after the last day of use closes the
  // cycle that holds it. A vendor that bills the calendar month sends the
  // month holding that day by the 7th of the next one. Dates are whole
  // numbers (yyyymmdd), so the sweep takes milliseconds: built from Date
  // objects and strings it took 430ms of a loaded run's CPU, beside suites
  // that time themselves.
  const daysIn = (y, m) => (m === 2 ? (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
  const key = (y, m, d) => y * 10000 + m * 100 + d;
  const text = (k) => `${Math.floor(k / 10000)}-${String(Math.floor(k / 100) % 100).padStart(2, '0')}-${String(k % 100).padStart(2, '0')}`;
  const wrong = [];
  for (let y = 2024; y <= 2032; y += 1) {
    for (let m = 1; m <= 12; m += 1) {
      for (let d = 1; d <= daysIn(y, m); d += 1) {
        // The last day of use, and the month after the one it is in.
        const [uy, um] = d > 1 ? [y, m] : (m > 1 ? [y, m - 1] : [y - 1, 12]);
        const ud = d > 1 ? d - 1 : daysIn(uy, um);
        const [ny, nm] = um < 12 ? [uy, um + 1] : [uy + 1, 1];
        let latest = key(ny, nm, 7);
        for (let day = 1; day <= 31; day += 1) {
          const sameMonth = Math.min(day, daysIn(uy, um));
          const closes = sameMonth > ud ? key(uy, um, sameMonth) : key(ny, nm, Math.min(day, daysIn(ny, nm)));
          if (closes > latest) latest = closes;
        }
        const endsOn = text(key(y, m, d));
        const got = moneyHub.__test.usageLastBillBy(endsOn);
        if (got !== text(latest)) wrong.push(`set to end ${endsOn}: ${got}, the latest is ${text(latest)}`);
      }
    }
  }
  assert.deepStrictEqual(wrong, []);
});

test('set to end Jan 31, a usage bill\'s last bill on Feb 28 ends it: February carries it, and March and the burn do not', () => {
  const flex = expense({ id: 4, vendor: 'MapTiler', product: 'Flex', kind: 'infrastructure', cadence: 'usage', amountCents: 3000, lastChargedOn: '2027-02-28', endsOn: '2027-01-31' });
  const march = pictureOn('2027-03-05', [flex]);
  const marchBase = pictureOn('2027-03-05', []);
  assert.strictEqual(march.totals.perMonthCents, marchBase.totals.perMonthCents, 'a bill that ended came back into the burn');
  assert.strictEqual(march.totals.thisMonthCents, marchBase.totals.thisMonthCents, 'March carried a bill that ended in January');
  assert.deepStrictEqual(march.chargedPastEnd, []);
  // February, the month its last bill was paid in, carries it; the burn does not.
  const feb = pictureOn('2027-02-28', [flex]);
  const febBase = pictureOn('2027-02-28', []);
  assert.strictEqual(feb.totals.thisMonthCents - febBase.totals.thisMonthCents, 3000);
  assert.strictEqual(feb.totals.perMonthCents, febBase.totals.perMonthCents);
  assert.deepStrictEqual(feb.chargedPastEnd, []);
  // Set to end Mar 31, a last bill on Apr 30 the same way. A charge on May 1
  // is later than it, and is listed with the day the last bill was expected by.
  const april = pictureOn('2026-05-05', [{ ...flex, endsOn: '2026-03-31', lastChargedOn: '2026-04-30' }]);
  assert.strictEqual(april.totals.perMonthCents, pictureOn('2026-05-05', []).totals.perMonthCents);
  assert.deepStrictEqual(april.chargedPastEnd, []);
  assert.deepStrictEqual(pictureOn('2026-05-05', [{ ...flex, endsOn: '2026-03-31', lastChargedOn: '2026-05-01' }]).chargedPastEnd.map((x) => x.lastBillBy), ['2026-04-30']);
});

// Review of the forecast (2026-10-06): the burn after a bill ends is worked
// out by the burn's own rules on that day, not as the burn less the bill.
test('a bill that stood in for a code line gives it back the day it ends, and the forecast counts it', () => {
  const cm = require('../services/costModel');
  // A code line that bills something, so the burn falls by the difference and
  // not by the whole bill. The BestTime line stood here until its subscription
  // was cancelled on 2026-11-25 and its figure went to $0.
  const line = cm.FIXED_MONTHLY.find((e) => e.id === 'sportsdb');
  const code = Math.round(line.usd * 100);
  assert.ok(code > 0, 'the example needs a code line with a figure');
  // $14 a month in place of the code's TheSportsDB line, ending Oct 20.
  const stand = expense({
    id: 1, vendor: 'TheSportsDB', product: 'Single Developer', kind: 'infrastructure', amountCents: 1400,
    lastChargedOn: '2026-09-20', renewsOn: '2026-10-20', endsOn: '2026-10-20', replacesLine: 'sportsdb',
  });
  const now = pictureOn('2026-10-06', [stand]);
  // The forecast is the burn the hub shows on the day it ends.
  assert.strictEqual(now.afterEnding.burnCents, pictureOn('2026-10-20', [stand]).totals.perMonthCents);
  assert.strictEqual(now.afterEnding.changeCents, code - 1400, 'the burn falls by the difference, not by the whole $14');
  assert.strictEqual(now.ending[0].burnChangeCents, code - 1400);
  assert.strictEqual(now.ending[0].perMonthCents, 1400, 'the bill\'s own share is still its own');
  assert.deepStrictEqual(now.ending[0].restores, [line.label]);
});

test('a bill standing in for an ended code line never says the cancelled bill counts again', () => {
  // The BestTime line ended on 2026-11-25 ($0, endedOn). A bill linked to it
  // that ends gives nothing back, and the forecast must not name BestTime as a
  // bill that returns (review 2026-11-25).
  const cm = require('../services/costModel');
  assert.ok(cm.FIXED_MONTHLY.find((e) => e.id === 'besttime-subscription').endedOn);
  const stand = expense({
    id: 1, vendor: 'BestTime.app', product: 'Package Pro 3', kind: 'infrastructure', amountCents: 11900,
    lastChargedOn: '2026-09-20', renewsOn: '2026-10-20', endsOn: '2026-10-20', replacesLine: 'besttime-subscription',
  });
  const now = pictureOn('2026-10-06', [stand]);
  assert.deepStrictEqual(now.ending[0].restores, [], JSON.stringify(now.ending[0]));
  assert.strictEqual(now.ending[0].burnChangeCents, -11900, 'the burn falls by the whole bill, since the line it stood in for is $0');
});

test('a code line comes back only when the last bill standing in for it ends, and the changes add up', () => {
  const cm = require('../services/costModel');
  const railway = Math.round(cm.RECONCILED.lines.find((l) => l.id === 'railway').usdPerMonth * 100);
  const a = expense({ id: 2, vendor: 'Host', product: 'A', kind: 'infrastructure', amountCents: 5000, replacesLine: 'railway', endsOn: '2026-10-15' });
  const b = expense({ id: 3, vendor: 'Host', product: 'B', kind: 'infrastructure', amountCents: 3000, replacesLine: 'railway', endsOn: '2026-11-15' });
  const pic = pictureOn('2026-10-06', [a, b]);
  const step = Object.fromEntries(pic.ending.map((e) => [e.expenseId, e]));
  assert.strictEqual(step[2].burnChangeCents, -5000, 'the other bill still stands in for Railway');
  assert.deepStrictEqual(step[2].restores, []);
  assert.strictEqual(step[3].burnChangeCents, railway - 3000, 'the last one gives Railway back');
  assert.deepStrictEqual(step[3].restores, ['Railway (backend and Postgres)']);
  assert.strictEqual(pic.afterEnding.burnCents, pictureOn('2026-11-15', [a, b]).totals.perMonthCents);
  assert.strictEqual(step[2].burnChangeCents + step[3].burnChangeCents, pic.afterEnding.changeCents, 'to the cent');
  assert.strictEqual(pic.afterEnding.by, '2026-11-15');
  assert.strictEqual(pic.afterEnding.bills, 2);
  // On the same day, in label order: the second of the two gives the line back.
  const sameDay = pictureOn('2026-10-06', [a, { ...b, endsOn: '2026-10-15' }]);
  assert.deepStrictEqual(sameDay.ending.map((e) => [e.label, e.burnChangeCents]), [['Host, A', -5000], ['Host, B', railway - 3000]]);
  // A free stand-in that ends raises the burn by the line it gives back. The
  // line has to bill something for that to show, so it is TheSportsDB's: the
  // BestTime line is $0 since the subscription was cancelled on 2026-11-25.
  const code = Math.round(cm.FIXED_MONTHLY.find((e) => e.id === 'sportsdb').usd * 100);
  assert.ok(code > 0, 'the example needs a code line with a figure');
  const trial = expense({ id: 4, vendor: 'TheSportsDB', product: 'Trial', kind: 'infrastructure', amountCents: 0, replacesLine: 'sportsdb', endsOn: '2026-10-20' });
  const free = pictureOn('2026-10-06', [trial]);
  assert.strictEqual(free.ending[0].burnChangeCents, code);
  assert.strictEqual(free.afterEnding.changeCents, code);
  assert.strictEqual(free.afterEnding.burnCents, pictureOn('2026-10-20', [trial]).totals.perMonthCents);
});

test('the renewal totals count a bill set to end up to the day before it, and a credit set to end raises the burn', () => {
  const totals = (x) => Object.fromEntries(pictureOn('2026-10-06', [x]).upcomingTotals.map((t) => [t.days, t]));
  const monthly = { id: 2, vendor: 'Host', kind: 'infrastructure', cadence: 'monthly', amountCents: 10000, renewsOn: '2026-10-15' };
  assert.strictEqual(totals(expense(monthly))[90].charges, 3, 'Oct 15, Nov 15 and Dec 15 with no end');
  const ends = totals(expense({ ...monthly, endsOn: '2026-12-15' }));
  assert.strictEqual(ends[90].charges, 2, 'nothing is charged on the day it ends');
  assert.strictEqual(ends[90].cents, 20000);
  // A credit set to end: the burn rises by it on its end date.
  const credit = expense({ id: 3, vendor: 'Host', product: 'Startup credit', kind: 'infrastructure', cadence: 'monthly', amountCents: 1500, isCredit: true, endsOn: '2026-11-01' });
  const pic = pictureOn('2026-10-06', [credit]);
  assert.deepStrictEqual(pic.ending.map((e) => [e.expenseId, e.isCredit, e.perMonthCents]), [[3, true, -1500]]);
  assert.strictEqual(pic.afterEnding.changeCents, 1500);
  assert.strictEqual(pic.afterEnding.burnCents, pic.totals.perMonthCents + 1500);
  // A euro bill set to end is listed, and leaves nothing in a dollar burn.
  const euro = pictureOn('2026-10-06', [expense({ ...ENDING, currency: 'EUR' })]);
  assert.strictEqual(euro.ending[0].perMonthCents, null);
  assert.strictEqual(euro.afterEnding, null);
});

test('a bill past its end date clears no licence, stands in for no code line, and is off the price sheet and the running count', () => {
  const maptiler = { id: 4, vendor: 'MapTiler', product: 'Flex', kind: 'infrastructure', cadence: 'monthly', amountCents: 3000, verified: true, lastChargedOn: '2026-09-01' };
  const lic = (today, x) => pictureOn(today, [expense(x)]).licence.items.map((i) => i.id);
  assert.ok(!lic('2026-10-06', { ...maptiler, endsOn: '2026-11-01' }).includes('maptiler'), 'a plan paid until November is licensed now');
  assert.ok(lic('2026-11-02', { ...maptiler, endsOn: '2026-11-01' }).includes('maptiler'), 'the plan lapsed with the bill');

  const railway = { id: 5, vendor: 'Railway', product: 'Pro', kind: 'infrastructure', cadence: 'monthly', amountCents: 4500, lastChargedOn: '2026-09-15', replacesLine: 'railway', endsOn: '2026-10-15' };
  assert.deepStrictEqual(pictureOn('2026-10-06', [expense(railway)]).replaced.map((r) => r.id), ['railway']);
  const after = pictureOn('2026-10-16', [expense(railway)]);
  assert.deepStrictEqual(after.replaced, [], 'a bill that ended stood in for the code line');
  assert.strictEqual(after.lines.find((l) => l.id === 'railway').counted, true);

  const sheet = (today) => moneyHub.buildPriceSheet({ expenses: [expense({ ...maptiler, endsOn: '2026-11-01' })], todayYmd: today }).rows.map((r) => r.id);
  assert.ok(sheet('2026-10-06').includes('expense-4'));
  assert.ok(!sheet('2026-11-02').includes('expense-4'), 'a bill no longer paid has no price to check');

  const running = (today) => moneyHub.costsLedger({ expenses: [expense({ ...maptiler, endsOn: '2026-11-01' })], month: moneyHub.monthOf(today) }).activeRows;
  assert.strictEqual(running('2026-10-06'), 1);
  assert.strictEqual(running('2026-11-02'), 0);
});

test('the add form takes the day a bill ends, refuses one on a one-time charge, and the import keeps a stored one', async () => {
  const w = writeHandlers();
  handlers = w.handlers;
  const bill = { vendor: 'Store tool', product: 'Plus', kind: 'tooling', cadence: 'monthly', amount: '31.80', lastChargedOn: '2026-09-20', renewsOn: '2026-10-20' };
  for (const [body, re] of [
    [{ ...bill, endsOn: '2026-02-30' }, /endsOn must be a date, YYYY-MM-DD/],
    [{ ...bill, cadence: 'one_time', endsOn: '2026-10-20' }, /a one-time charge has nothing to end; leave endsOn empty/],
    // The everyday word is folded first, so it is refused the same way.
    [{ ...bill, cadence: 'once', ends_on: '2026-10-20' }, /a one-time charge has nothing to end/],
  ]) {
    const r = await req('POST', '/api/admin/expenses', body);
    assert.strictEqual(r.status, 400, `expected 400 for ${JSON.stringify(body)}: ${r.text}`);
    assert.match(r.body.error, re);
  }
  assert.strictEqual(w.inserted.length, 0);

  let r = await req('POST', '/api/admin/expenses', { ...bill, ends_on: '2026-10-20' });
  assert.strictEqual(r.status, 201, r.text);
  assert.strictEqual(w.inserted[0].params[14], '2026-10-20', 'ends_on is stored from its snake_case spelling');
  assert.strictEqual(r.body.expense.endsOn, '2026-10-20');
  r = await req('POST', '/api/admin/expenses', { ...bill, product: 'Pro', endsOn: '' });
  assert.strictEqual(r.status, 201, r.text);
  assert.strictEqual(w.inserted[1].params[14], null, 'an empty date is no date');

  // A paste that leaves the date out keeps the stored one; one that names
  // null clears it.
  const updates = [];
  handlers = [
    [/^SELECT .* FROM business_expenses WHERE lower\(vendor\)/, () => ({
      rows: [dbRow({ id: 21, vendor: 'Store tool', product: 'Plus', kind: 'tooling', amount_cents: 3180, cadence: 'monthly', renews_on: '2026-10-20', ends_on: '2026-10-20' })], rowCount: 1,
    })],
    [/^UPDATE business_expenses SET vendor/, (p) => {
      updates.push(p);
      return { rows: [dbRow({ id: p[0], vendor: p[1], product: p[2], kind: p[4], amount_cents: p[5], cadence: p[7], ends_on: p[15] })], rowCount: 1 };
    }],
  ];
  r = await req('POST', '/api/admin/expenses/import', [{ vendor: 'store tool', product: 'plus', kind: 'tooling', cadence: 'monthly', amount: 31.8 }]);
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(updates[0][15], '2026-10-20', 'a re-paste without the date erased it');
  assert.strictEqual(r.body.expenses[0].endsOn, '2026-10-20');
  r = await req('POST', '/api/admin/expenses/import', [{ vendor: 'store tool', product: 'plus', kind: 'tooling', cadence: 'monthly', amount: 31.8, endsOn: null }]);
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(updates[1][15], null, 'a paste that names no end date clears it');
});

test('migration 117 adds the end date and refuses one on a one-time charge', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '117_business_expense_ends_on.sql'), 'utf8');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS ends_on DATE;/);
  assert.match(sql, /business_expenses_ends_on_check\s+CHECK \(ends_on IS NULL OR cadence <> 'one_time'\)/);
  assert.match(sql, /^-- @requires column business_expenses\.ends_on\r?$/m);
  assert.ok(/^[\x00-\x7F]*$/.test(sql), 'the embedded server the boot suite runs is WIN1252, so the file is ASCII');
  // Every read and write of the table carries the column.
  for (const s of [moneyHub.EXPENSE_INSERT_SQL, moneyHub.EXPENSE_UPDATE_SQL, moneyHub.EXPENSE_IMPORT_INSERT_SQL]) {
    assert.match(s, /ends_on/);
  }
});

test('the CSV carries the end date, and a bill past it reads as no longer charged', () => {
  const rows = [expense(ENDING)];
  const [head, before] = moneyHub.expensesCsv(rows, '2026-10-06').split('\r\n');
  assert.match(head, /"Renews","Ends","Still charged"/);
  assert.match(before, /"2026-10-20","2026-10-20","yes"/);
  const [, after] = moneyHub.expensesCsv(rows, '2026-10-21').split('\r\n');
  assert.match(after, /"2026-10-20","2026-10-20","no"/);
});

test('the hub says where each row stands against its end date, and carries the bills ending and the burn after them', async () => {
  const today = MONTH.todayYmd;
  const later = moneyHub.__test.addMonthsYmd(today, 1);
  const earlier = moneyHub.__test.addMonthsYmd(today, -1);
  expenseRows = [
    { id: 1, vendor: 'Ending', kind: 'tooling', amount_cents: 3000, cadence: 'monthly', ends_on: later },
    { id: 2, vendor: 'Ended', kind: 'tooling', amount_cents: 2000, cadence: 'monthly', ends_on: earlier },
    { id: 3, vendor: 'Renewed', kind: 'tooling', amount_cents: 1000, cadence: 'monthly', last_charged_on: today, ends_on: earlier },
    { id: 4, vendor: 'Renews', kind: 'tooling', amount_cents: 500, cadence: 'monthly' },
    // Charged today, two months past its end date: later than its last bill.
    { id: 5, vendor: 'Metered', kind: 'tooling', amount_cents: 700, cadence: 'usage', last_charged_on: today, ends_on: moneyHub.__test.addMonthsYmd(today, -2) },
  ];
  handlers = hubHandlers();
  const r = await req('GET', '/api/admin/money');
  assert.strictEqual(r.status, 200, r.text);
  const state = Object.fromEntries(r.body.expenses.rows.map((x) => [x.vendor, x.endState]));
  assert.deepStrictEqual(state, { Ending: 'ending', Ended: 'ended', Renewed: 'renewed', Renews: null, Metered: 'renewed' });
  assert.deepStrictEqual(r.body.costs.ending.map((e) => e.label), ['Ending']);
  assert.strictEqual(r.body.costs.afterEnding.changeCents, -3000);
  assert.strictEqual(r.body.costs.afterEnding.burnCents, r.body.net.burnCents - 3000);
  assert.deepStrictEqual(r.body.costs.chargedPastEnd.map((x) => x.label), ['Renewed', 'Metered']);
  // A usage row with an end date carries the day its last bill was expected
  // by, the one the screen quotes; a bill paid ahead carries none.
  const lastBillBy = moneyHub.__test.usageLastBillBy(moneyHub.__test.addMonthsYmd(today, -2));
  assert.deepStrictEqual(Object.fromEntries(r.body.expenses.rows.map((x) => [x.vendor, x.lastBillBy])),
    { Ending: null, Ended: null, Renewed: null, Renews: null, Metered: lastBillBy });
  assert.deepStrictEqual(r.body.costs.chargedPastEnd.map((x) => [x.cadence, x.lastBillBy]), [['monthly', null], ['usage', lastBillBy]]);
});

// The renewal totals count only the bills the hub can date (2026-10-06).
test('the renewal totals name the monthly bills they cannot date, with what they come to', () => {
  const cm = require('../services/costModel');
  const base = moneyHub.buildCostPicture({ expenses: [], month: MONTH });
  const ids = base.undatedMonthly.lines.map((l) => l.id);
  for (const e of cm.FIXED_MONTHLY) assert.strictEqual(ids.includes(e.id), e.usd > 0, `${e.id}: a monthly line is named when it is a charge, and a $0 line is not`);
  for (const l of cm.RECONCILED.lines) assert.ok(ids.includes(l.id), `${l.id} is billed monthly on a day nothing records`);
  for (const e of [...cm.FIXED_ANNUAL, ...cm.ONE_TIME]) assert.ok(!ids.includes(e.id), `${e.id} is not a monthly bill`);
  const codeMonthly = cm.FIXED_MONTHLY.reduce((s, e) => s + Math.round(e.usd * 100), 0)
    + cm.RECONCILED.lines.reduce((s, l) => s + Math.round(l.usdPerMonth * 100), 0);
  assert.strictEqual(base.undatedMonthly.perMonthCents, codeMonthly);
  const amounts = base.undatedMonthly.lines.map((l) => l.perMonthCents);
  assert.deepStrictEqual(amounts, [...amounts].sort((a, b) => b - a), 'largest first');

  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Dated', kind: 'tooling', amountCents: 2000, renewsOn: '2026-10-13' }),
      expense({ id: 2, vendor: 'Undated', kind: 'tooling', amountCents: 1500 }),
      expense({ id: 3, vendor: 'Metered', kind: 'tooling', cadence: 'usage', amountCents: 700, lastChargedOn: '2026-10-01' }),
      expense({ id: 4, vendor: 'Credit', kind: 'tooling', amountCents: 500, isCredit: true }),
      expense({ id: 5, vendor: 'Abroad', kind: 'tooling', amountCents: 900, currency: 'EUR' }),
      // A dated bill standing in for the reconciled Railway line takes it off
      // the undated list along with its figure.
      expense({ id: 6, vendor: 'Railway', product: 'Pro', kind: 'infrastructure', amountCents: 4500, lastChargedOn: '2026-09-15', replacesLine: 'railway' }),
    ],
    month: MONTH,
  });
  const named = pic.undatedMonthly.lines.map((l) => l.id);
  assert.ok(named.includes('expense-2') && named.includes('expense-3'), JSON.stringify(named));
  for (const id of ['expense-1', 'expense-4', 'expense-5', 'expense-6', 'railway']) assert.ok(!named.includes(id), id);
  const railwayCents = Math.round(cm.RECONCILED.lines.find((l) => l.id === 'railway').usdPerMonth * 100);
  assert.strictEqual(pic.undatedMonthly.perMonthCents, codeMonthly - railwayCents + 1500 + 700);
});

// Where the money goes, largest first (2026-10-06).
test('the biggest bills are every dollar charge in the burn, largest first, with its share', () => {
  // Both rows are larger than any code line, so they rank first whatever the
  // code's own figures are re-read as.
  const pic = moneyHub.buildCostPicture({
    expenses: [
      expense({ id: 1, vendor: 'Big tool', kind: 'tooling', amountCents: 30000 }),
      expense({ id: 2, vendor: 'Filing service', kind: 'legal', cadence: 'yearly', amountCents: 240000 }),
      expense({ id: 3, vendor: 'Stopped', kind: 'tooling', amountCents: 90000, active: false }),
      expense({ id: 4, vendor: 'Abroad', kind: 'tooling', amountCents: 90000, currency: 'EUR' }),
      expense({ id: 5, vendor: 'One-off', kind: 'other', cadence: 'one_time', amountCents: 90000, lastChargedOn: MONTH.startYmd }),
    ],
    month: MONTH,
  });
  const b = pic.biggest;
  const n = moneyHub.__test.BIGGEST_BILLS_SHOWN;
  const charges = pic.lines.filter((l) => l.perMonthCents > 0 && !l.isCredit);
  assert.strictEqual(b.lines.length, Math.min(n, charges.length));
  assert.strictEqual(b.restBills, charges.length - b.lines.length);
  assert.deepStrictEqual(b.lines.slice(0, 2).map((l) => [l.label, l.perMonthCents]), [['Big tool', 30000], ['Filing service', 20000]], 'a yearly bill ranks at its twelfth');
  for (const label of ['Stopped', 'Abroad', 'One-off']) assert.ok(!b.lines.some((l) => l.label === label), `${label} is not in the burn`);
  for (let i = 1; i < b.lines.length; i += 1) assert.ok(b.lines[i - 1].perMonthCents >= b.lines[i].perMonthCents, 'largest first');
  // With no credit the shares are of the burn itself.
  assert.strictEqual(b.beforeCredits, false);
  assert.strictEqual(b.chargesPerMonthCents, pic.totals.perMonthCents);
  assert.strictEqual(b.lines[0].pct, Math.round((30000 / pic.totals.perMonthCents) * 100));
  const listed = b.lines.reduce((s, l) => s + l.perMonthCents, 0) + b.restPerMonthCents;
  assert.strictEqual(listed, b.chargesPerMonthCents, 'the shown bills and the rest add up to the charges to the cent');
  // A credit is never ranked, and the shares are then of the charges before it.
  const withCredit = moneyHub.buildCostPicture({
    expenses: [expense({ id: 1, vendor: 'Big tool', kind: 'tooling', amountCents: 20000 }), expense({ id: 6, vendor: 'Big tool', product: 'Credit', kind: 'tooling', amountCents: 5000, isCredit: true })],
    month: MONTH,
  }).biggest;
  assert.strictEqual(withCredit.beforeCredits, true);
  assert.ok(!withCredit.lines.some((l) => l.label === 'Big tool, Credit'));
  assert.strictEqual(withCredit.chargesPerMonthCents, moneyHub.buildCostPicture({ expenses: [expense({ id: 1, vendor: 'Big tool', kind: 'tooling', amountCents: 20000 })], month: MONTH }).totals.perMonthCents);
});

// Review of the ranking (2026-10-06): each figure rounded on its own drifted
// from the burn the summary shows.
test('the biggest bills and the rest add up to the burn to the cent', () => {
  // Five yearly bills of $2,400.04 are $200.0033 a month each: rounded one by
  // one they and the rest read $1,201.28 under a $1,201.30 burn.
  const pic = moneyHub.buildCostPicture({
    expenses: Array.from({ length: 5 }, (_, i) => expense({ id: 300 + i, vendor: `Yearly ${i}`, kind: 'tooling', cadence: 'yearly', amountCents: 240004 })),
    month: MONTH,
  });
  const b = pic.biggest;
  assert.strictEqual(b.chargesPerMonthCents, pic.totals.perMonthCents);
  assert.strictEqual(b.lines.reduce((s, l) => s + l.perMonthCents, 0) + b.restPerMonthCents, pic.totals.perMonthCents);
  // Each shown figure is its own share rounded one way or the other.
  for (const l of b.lines) assert.ok(l.perMonthCents === 20000 || l.perMonthCents === 20001, `${l.label} reads ${l.perMonthCents}`);
  for (let i = 1; i < b.lines.length; i += 1) assert.ok(b.lines[i - 1].perMonthCents >= b.lines[i].perMonthCents, 'still largest first');
});
