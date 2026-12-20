// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests';

const {
  recordUnderageAttempt,
  underageBlocked,
  underageKey,
  evictUnderageAttempts,
  seedUnderageAttempt,
  underageAttemptHas,
  clearUnderageAttempts,
  underageAttemptCount,
  UNDERAGE_EMAIL_TTL_MS,
  UNDERAGE_IP_TTL_MS,
  UNDERAGE_MAX_KEYS,
  UNDERAGE_LOW_WATER,
  UNDERAGE_EMAIL_MAX_KEYS,
  UNDERAGE_EMAIL_LOW_WATER,
  UNDERAGE_IP_MAX_KEYS,
  UNDERAGE_IP_LOW_WATER,
} = require('../routes/auth').__testing;

const T0 = 1700000000000;

function rotatingAddress(i) {
  return `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}#${i}`;
}


test('the round-23 eviction really does lose a victim email block at 18,009 rotating refusals', () => {
  const MAX = 20000;
  const LOW = Math.floor(MAX * 0.9);
  const map = new Map();

  function evictOldWay(now) {
    for (const [k, v] of map) if (now >= v) map.delete(k);
    if (map.size <= MAX) return;
    for (const [k] of [...map.entries()].sort((a, b) => b[1] - a[1])) {
      if (map.size <= LOW) break;
      map.delete(k);
    }
  }
  function recordOldWay(email, ip, now) {
    if (map.size > MAX) evictOldWay(now);
    if (email) map.set(`email:${email}`, now + UNDERAGE_EMAIL_TTL_MS);
    if (ip) map.set(`ip:${ip}`, now + UNDERAGE_IP_TTL_MS);
  }

  recordOldWay('victim@example.com', '203.0.113.1', T0);

  let sent = 0;
  for (let i = 0; i < 600000; i++) {
    recordOldWay(`flood-${i}@example.com`, rotatingAddress(i), T0 + 1000 + i);
    sent += 1;
    if (!map.has('email:victim@example.com')) break;
  }

  assert.strictEqual(sent, 18009,
    `the pre-fix eviction lost the victim's email block after ${sent} refusals; the audit `
    + 'measured 18,009. If this number moved, the re-implementation has drifted from what '
    + 'the commit shipped and §2 is no longer testing the same attack.');
  assert.strictEqual(map.has('ip:203.0.113.1'), true,
    "the audit's other half: the IP block was never the reachable one");
});


test('18,009 rotating-address refusals do not evict the victim email block', () => {
  clearUnderageAttempts();
  recordUnderageAttempt('victim@example.com', '203.0.113.1', T0, { addressProved: true });
  const victimEmail = underageKey('email', 'victim@example.com');
  const victimIp = underageKey('ip', '203.0.113.1');
  assert.strictEqual(underageAttemptHas(victimEmail), true, 'sanity: the block was recorded');

  for (let i = 0; i < 18009; i++) {
    recordUnderageAttempt(`flood-${i}@example.com`, rotatingAddress(i), T0 + 1000 + i);
  }

  const now = T0 + 1000 + 18009;
  assert.strictEqual(underageAttemptHas(victimEmail), true,
    'the flood evicted the victim email block at exactly the scale the audit reported. '
    + 'The two classes are competing for one budget again.');
  assert.strictEqual(underageBlocked('victim@example.com', null, now), true,
    'the block is present but no longer blocking, which is worse than being gone');
  assert.strictEqual(underageAttemptHas(victimIp), true,
    'the IP half was un-floodable before this fix and must not have regressed');
  clearUnderageAttempts();
});

test('the flood does not win by being ten times longer either', () => {
  clearUnderageAttempts();
  recordUnderageAttempt('victim@example.com', '203.0.113.1', T0, { addressProved: true });
  const victimEmail = underageKey('email', 'victim@example.com');
  const victimIp = underageKey('ip', '203.0.113.1');

  const FLOOD = 200000;
  for (let i = 0; i < FLOOD; i++) {
    recordUnderageAttempt(`flood-${i}@example.com`, rotatingAddress(i), T0 + 1000 + i);
  }

  assert.strictEqual(underageAttemptHas(victimEmail), true,
    `${FLOOD} rotating-address refusals evicted the victim's email block`);
  assert.strictEqual(underageAttemptHas(victimIp), true,
    `${FLOOD} rotating-address refusals evicted the victim's IP block`);

  // Still bounded, and still not emptied. A control that survives the flood by
  // growing without limit has traded one denial of service for another.
  assert.ok(underageAttemptCount() <= UNDERAGE_MAX_KEYS + 2,
    `the map holds ${underageAttemptCount()} against a ceiling of ${UNDERAGE_MAX_KEYS}`);
  assert.ok(underageAttemptCount() >= UNDERAGE_LOW_WATER,
    `the flood emptied the lockout map (${underageAttemptCount()} entries left)`);
  clearUnderageAttempts();
});

test('an IP flood cannot reach an email block, and an email flood cannot reach an IP block', () => {
  // The two directions of the property the segmentation buys, driven one class
  // at a time so neither result can be explained by the other class filling up.
  clearUnderageAttempts();
  recordUnderageAttempt('victim@example.com', '203.0.113.1', T0, { addressProved: true });
  const victimEmail = underageKey('email', 'victim@example.com');
  const victimIp = underageKey('ip', '203.0.113.1');

  // Addresses only. Twenty times the IP class ceiling.
  for (let i = 0; i < UNDERAGE_IP_MAX_KEYS * 20; i++) {
    recordUnderageAttempt(null, rotatingAddress(i), T0 + 1000 + i);
  }
  assert.strictEqual(underageAttemptHas(victimEmail), true,
    'an address-only flood reached across into the email class');
  assert.strictEqual(underageAttemptHas(victimIp), true,
    "an address-only flood evicted an older address's block");

  clearUnderageAttempts();
  recordUnderageAttempt('victim@example.com', '203.0.113.1', T0, { addressProved: true });
  // Mailboxes only. Twice the email class ceiling.
  for (let i = 0; i < UNDERAGE_EMAIL_MAX_KEYS * 2; i++) {
    recordUnderageAttempt(`only-${i}@example.com`, null, T0 + 1000 + i, { addressProved: true });
  }
  assert.strictEqual(underageAttemptHas(victimIp), true,
    'a mailbox-only flood reached across into the IP class — this is the A5-2 shape, inverted');
  assert.strictEqual(underageAttemptHas(victimEmail), true,
    'a mailbox-only flood evicted an older mailbox block');
  clearUnderageAttempts();
});


test('each class is bounded by its own budget and the two sum to the map ceiling', () => {
  // The equality is load-bearing rather than tidy: it is what guarantees an eviction pass
  // always finds work.
  assert.strictEqual(UNDERAGE_EMAIL_MAX_KEYS + UNDERAGE_IP_MAX_KEYS, UNDERAGE_MAX_KEYS,
    'the class ceilings must sum to the map ceiling, or an eviction pass can run and do nothing');
  assert.ok(UNDERAGE_EMAIL_LOW_WATER < UNDERAGE_EMAIL_MAX_KEYS);
  assert.ok(UNDERAGE_IP_LOW_WATER < UNDERAGE_IP_MAX_KEYS);
  assert.strictEqual(UNDERAGE_LOW_WATER, UNDERAGE_EMAIL_LOW_WATER,
    'the exported low water is the floor a flood cannot push the map below');

  // Headroom in BOTH classes, or the map re-sorts itself every few requests.
  const worstCase = UNDERAGE_EMAIL_MAX_KEYS + UNDERAGE_IP_LOW_WATER;
  assert.ok(UNDERAGE_MAX_KEYS - worstCase >= 1000,
    `only ${UNDERAGE_MAX_KEYS - worstCase} writes between full eviction passes in the worst case`);
});

test('the eviction never spends a deletion on the other class', () => {
  clearUnderageAttempts();
  // Fill the email class past its ceiling with nothing else in the map, then add one IP
  // entry and force a pass.
  for (let i = 0; i < UNDERAGE_EMAIL_MAX_KEYS + 2500; i++) {
    seedUnderageAttempt(underageKey('email', `seed-${i}@example.com`), T0 + UNDERAGE_EMAIL_TTL_MS + i);
  }
  const lone = underageKey('ip', '198.51.100.9');
  seedUnderageAttempt(lone, T0 + UNDERAGE_IP_TTL_MS);
  evictUnderageAttempts(T0);

  assert.strictEqual(underageAttemptHas(lone), true,
    'the pass deleted an IP entry while the email class was the one over budget');
  assert.ok(underageAttemptCount() <= UNDERAGE_EMAIL_LOW_WATER + 1,
    `the email class was not brought down to its low water (map holds ${underageAttemptCount()})`);
  clearUnderageAttempts();
});

test('the TTLs still expire, and expiry still runs before eviction', () => {
  clearUnderageAttempts();
  recordUnderageAttempt('kid@example.com', '203.0.113.9', T0, { addressProved: true });
  assert.strictEqual(underageBlocked('kid@example.com', null, T0 + 1), true);
  assert.strictEqual(underageBlocked(null, '203.0.113.9', T0 + 1), true);

  // The IP window is deliberately short: signups come off shared school and
  // campus NATs and a long block refuses real 13+ users.
  assert.strictEqual(underageBlocked(null, '203.0.113.9', T0 + UNDERAGE_IP_TTL_MS), false);
  assert.strictEqual(underageBlocked('kid@example.com', null, T0 + UNDERAGE_IP_TTL_MS), true,
    'the mailbox carries the strong signal and must outlive the address');
  assert.strictEqual(underageBlocked('kid@example.com', null, T0 + UNDERAGE_EMAIL_TTL_MS), false);
  clearUnderageAttempts();
});

test('the comment and the inventory row no longer claim the falsified property', () => {
  const authSrc = fs.readFileSync(path.join(__dirname, '..', 'routes', 'auth.js'), 'utf8');
  const inventory = fs.readFileSync(
    path.join(__dirname, '..', 'utils', 'cacheKeyInventory.js'), 'utf8');

  const FALSIFIED = /every write a flooder makes (carries a LATER expiry|expires LATER)/i;
  for (const [name, src] of [['routes/auth.js', authSrc], ['utils/cacheKeyInventory.js', inventory]]) {
    const asserted = src
      // The corrected text QUOTES the old claim in order to say it was false.
      // Strip anything within a sentence of "FALSE", "falsified" or "claimed".
      .split(/(?<=\.)\s+/)
      .filter((sentence) => !/fals|claim|an earlier change |a5-2/i.test(sentence))
      .join(' ');
    assert.doesNotMatch(asserted, FALSIFIED,
      `${name} still asserts the property the audit falsified at 18,009 requests, outside a `
      + 'sentence that marks it as the old claim');
  }

  // And both must name what replaced it, so the row is checkable rather than
  // merely no longer wrong.
  assert.match(authSrc, /independent|separately|SEPARATE/,
    'routes/auth.js does not say what the new eviction rule is');
  assert.match(inventory, /independent(ly)?-?budget/i,
    'the inventory row does not describe the two-class budget');
});
