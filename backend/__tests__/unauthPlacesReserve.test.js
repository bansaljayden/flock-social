// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.GOOGLE_PLACES_API_KEY = process.env.GOOGLE_PLACES_API_KEY || 'test-places-key';

// The clock is pinned to the middle of a UTC day (helpers/pinnedClock.js) before the
// ledger is loaded.
const { pinClock } = require('./helpers/pinnedClock');
const pinnedClock = pinClock(Date.UTC(2026, 6, 15, 12, 0, 0));
test.after(() => pinnedClock.restore());

const {
  allowPlacesSearch,
  allowGlobalPlacesCall,
  placesBudgetStatus,
  __resetPlacesBudget,
  PER_USER_HOURLY,
  GLOBAL_DAILY,
  UNAUTH_DAILY,
} = require('../utils/placesBudget');

const BACKEND = path.join(__dirname, '..');
const readSrc = (...p) => fs.readFileSync(path.join(BACKEND, ...p), 'utf8');


test('an unauthenticated flood cannot take the day down to 300 calls', () => {
  __resetPlacesBudget();

  let spent = 0;
  while (allowGlobalPlacesCall(1)) spent += 1;

  assert.strictEqual(spent, UNAUTH_DAILY,
    `the unauthenticated doors spent ${spent} of the day; the aggregate ceiling is ${UNAUTH_DAILY}`);

  const left = placesBudgetStatus(1).globalRemaining;
  assert.strictEqual(left, GLOBAL_DAILY - UNAUTH_DAILY,
    `the signed-in product was left ${left} paid Places calls, not the reserved `
    + `${GLOBAL_DAILY - UNAUTH_DAILY}`);
  assert.ok(left >= 1000,
    `a reserve of ${left} is not a defensible share of a ${GLOBAL_DAILY}-call day`);

  // And the reserve is genuinely spendable, not merely counted: real accounts
  // can still buy every call of it after the flood.
  let reserveSpent = 0;
  for (let id = 1; id <= Math.ceil(left / PER_USER_HOURLY) + 2; id++) {
    while (allowPlacesSearch(id, 1)) reserveSpent += 1;
  }
  assert.strictEqual(reserveSpent, left,
    'the reserve was counted but not reachable by authenticated callers');
  assert.strictEqual(placesBudgetStatus(1).globalRemaining, 0);
});

test('the reserve is a floor, not a quota: the product may still spend the whole day', () => {
  // The ceiling runs one way on purpose.
  __resetPlacesBudget();
  let spent = 0;
  for (let id = 1; id <= GLOBAL_DAILY / PER_USER_HOURLY; id++) {
    while (allowPlacesSearch(id, 1)) spent += 1;
  }
  assert.strictEqual(spent, GLOBAL_DAILY,
    'authenticated callers must be able to reach the whole invoice ceiling');
  assert.strictEqual(allowGlobalPlacesCall(1), false,
    'and an unauthenticated door must then be refused, because the ledger is shared');
});

test('a refused unauthenticated call is charged nothing on either counter', () => {
  __resetPlacesBudget();
  while (allowGlobalPlacesCall(1));
  const before = placesBudgetStatus(1);
  assert.strictEqual(allowGlobalPlacesCall(1), false);
  assert.strictEqual(allowGlobalPlacesCall(5), false);
  const after = placesBudgetStatus(1);
  assert.strictEqual(after.globalUsed, before.globalUsed, 'a refused call moved the invoice counter');
  assert.strictEqual(after.unauthUsed, before.unauthUsed, 'a refused call moved the unauthenticated counter');
});

test('a multi-unit charge is all-or-nothing against the unauthenticated ceiling too', () => {
  __resetPlacesBudget();
  // Walk to one unit short of the ceiling, then ask for two.
  while (placesBudgetStatus(1).unauthRemaining > 1) allowGlobalPlacesCall(1);
  assert.strictEqual(placesBudgetStatus(1).unauthRemaining, 1);
  assert.strictEqual(allowGlobalPlacesCall(2), false, 'a charge that does not fit must be refused whole');
  assert.strictEqual(placesBudgetStatus(1).unauthRemaining, 1, 'a refused charge partially charged');
  assert.strictEqual(allowGlobalPlacesCall(1), true, 'the last unit is still spendable');
  assert.strictEqual(placesBudgetStatus(1).unauthRemaining, 0);
});

test('an unauthenticated call charges BOTH counters, so the invoice ceiling still covers it', () => {
  __resetPlacesBudget();
  assert.strictEqual(allowGlobalPlacesCall(3), true);
  const s = placesBudgetStatus(1);
  assert.strictEqual(s.globalUsed, 3, 'an unauthenticated call must still count against the invoice');
  assert.strictEqual(s.unauthUsed, 3);
  assert.strictEqual(allowPlacesSearch(1, 1), true);
  assert.strictEqual(placesBudgetStatus(1).globalUsed, 4, 'both doors count into one ledger');
  assert.strictEqual(placesBudgetStatus(1).unauthUsed, 3,
    'an AUTHENTICATED call must not consume the unauthenticated share');
});

test('the UTC day rolls both counters, not one', () => {
  // A reserve that resets on a different schedule than the ceiling it sits
  // inside is a reserve that disappears for part of every day.
  __resetPlacesBudget();
  while (allowGlobalPlacesCall(1));
  assert.strictEqual(placesBudgetStatus(1).unauthRemaining, 0);
  __resetPlacesBudget({ keepUsers: true }); // what a real 00:00 UTC does
  const s = placesBudgetStatus(1);
  assert.strictEqual(s.unauthRemaining, UNAUTH_DAILY);
  assert.strictEqual(s.globalRemaining, GLOBAL_DAILY);
});


test('every per-door sub-ceiling still binds strictly under the aggregate', () => {
  // This is the constraint that chose 1800.
  const badge = require('../routes/badge').__test;
  const vs = require('../routes/venueSearch').__test;

  const demoSrc = readSrc('routes', 'publicCrowd.js');
  const demoLeg = demoSrc.match(/dayCount\s*>=\s*(\d+)/);
  assert.ok(demoLeg, 'routes/publicCrowd.js no longer declares a daily demo leg');
  const DEMO_DAILY = Number(demoLeg[1]);

  for (const [name, value] of [
    ['BADGE_DAILY', badge.BADGE_DAILY],
    ['the photo proxy daily brake', require('../services/photoStore').PHOTO_FETCH_BURST_PER_DAY],
    ['DEMO_DAILY', DEMO_DAILY],
  ]) {
    assert.ok(value < UNAUTH_DAILY,
      `${name} (${value}) is not under UNAUTH_DAILY (${UNAUTH_DAILY}); a sub-ceiling above the `
      + 'ceiling it sits under never binds, so its per-address gate stops being reachable');
  }

  assert.ok(UNAUTH_DAILY < GLOBAL_DAILY,
    'the unauthenticated share must be a share');
  assert.strictEqual(GLOBAL_DAILY - UNAUTH_DAILY, 1200);
});

test('the photo proxy\'s share is counted in the same window as the ledger, and gates nothing', () => {
  __resetPlacesBudget();
  assert.strictEqual(allowGlobalPlacesCall(1, { photo: true }), true);
  assert.strictEqual(allowGlobalPlacesCall(1, { photo: true }), true);
  assert.strictEqual(allowGlobalPlacesCall(1), true); // the badge or the demo
  assert.strictEqual(allowPlacesSearch(7, 2), true); // a signed-in search
  let s = placesBudgetStatus(null);
  assert.strictEqual(s.globalUsed, 5);
  assert.strictEqual(s.photoUsed, 2, 'only the units the photo proxy marked');
  assert.strictEqual(s.globalUsed - s.photoUsed, 3, 'the remainder the panel prices');

  // A refused photo charge counts nothing, so the share can never exceed the
  // ledger it is a share of.
  while (allowGlobalPlacesCall(1, { photo: true }));
  s = placesBudgetStatus(null);
  assert.ok(s.photoUsed <= s.globalUsed);
  assert.strictEqual(s.unauthUsed, UNAUTH_DAILY);
  assert.strictEqual(s.photoUsed, UNAUTH_DAILY - 1, 'every unauthenticated unit but the badge one');

  // And it starts again with the ledger.
  __resetPlacesBudget();
  assert.strictEqual(placesBudgetStatus(null).photoUsed, 0);
});

test('the claim in the source says what the code does', () => {
  const src = readSrc('utils', 'placesBudget.js');
  assert.match(src, /M5-1/, 'placesBudget.js does not name the finding it answers');
  assert.match(src, new RegExp(`UNAUTH_DAILY\\s*=\\s*${UNAUTH_DAILY}`),
    'the header block does not state UNAUTH_DAILY as the code sets it');

  // The falsified sentence, or any restatement of it that leans on the sum of
  // the three per-door numbers rather than on the aggregate ceiling.
  const asserted = src
    .split(/(?<=\.)\s+/)
    .filter((sentence) => !/M5-1|was not|used to be wrong|an earlier change/i.test(sentence))
    .join(' ');
  assert.doesNotMatch(asserted, /2700\s*<\s*3000/,
    'placesBudget.js still argues the reserve from 600 + 1500 + 600 rather than from UNAUTH_DAILY');

  const inventory = readSrc('utils', 'cacheKeyInventory.js');
  assert.match(inventory, /unauthDayCount/,
    'the inventory has no row for the counter that enforces the reserve');
});
