// Run: node --test (from backend/)
const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.JWT_SECRET = 'push-454-test-secret';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.PAYWALL_ENABLED;

const pool = require('../config/database');

let handlers = [];
let log = [];

function dispatch(sql, params) {
  log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
  for (const [re, fn] of handlers) {
    if (re.test(sql)) {
      const out = fn(params || [], String(sql));
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${String(sql).replace(/\s+/g, ' ').slice(0, 120)}`));
}

pool.query = (sql, params) => dispatch(sql, params);

const firebaseService = require('../services/firebaseService');
const pushHelper = require('../services/pushHelper');
const crowdAlerts = require('../services/crowdAlerts');

let pushEnabled = true;
let sends = [];
firebaseService.isEnabled = () => pushEnabled;
firebaseService.sendPushToUser = async (userId, title, body, data) => {
  sends.push({ userId, title, body, data });
  return { sent: 1, failed: 0 };
};

function reset() {
  handlers = [];
  log = [];
  sends = [];
  pushEnabled = true;
  pushHelper._resetDebounce();
}

function on(re, fn) { handlers.push([re, fn]); }

const io = { sockets: { adapter: { rooms: new Map() } } };
const offline = io;

test('the delivery chokepoint refuses a crowd alert the recipient switched off', async () => {
  reset();
  on(/FROM user_settings/i, () => ({ rows: [{ settings: { crowdAlerts: false } }] }));
  // Called DIRECTLY, not through the sweep: this models a future producer that
  // never heard of the recipient filter in services/crowdAlerts.js.
  const res = await pushHelper.pushAlways(1, 'The Pearl is filling up', 'Busy soon', {
    type: 'crowd_alert', flockId: 7,
  });
  assert.strictEqual(res.skipped, true);
  assert.strictEqual(res.reason, 'opted-out');
  assert.strictEqual(sends.length, 0, 'an opted-out user received a crowd alert anyway');
  assert.ok(!log.some((q) => /FROM users u/i.test(q.sql)), 'refused before any further lookup');
});

test('the string form the client round-trip produces switches it off at the chokepoint too', async () => {
  // frontend userSettings.js stringifies through localStorage, so a switched-off
  // account can carry the JSON string "false" rather than a boolean.
  reset();
  on(/FROM user_settings/i, () => ({ rows: [{ settings: { crowdAlerts: 'false' } }] }));
  const res = await pushHelper.pushAlways(1, 'T', 'B', { type: 'crowd_alert', flockId: 7 });
  assert.strictEqual(res.reason, 'opted-out');
  assert.strictEqual(sends.length, 0);
});

test('an account that never touched the setting still gets the alert delivered', async () => {
  reset();
  on(/FROM user_settings/i, () => ({ rows: [] })); // no settings row at all
  on(/FROM users u/i, () => ({ rows: [{ is_banned: false, can_see: true }] }));
  const res = await pushHelper.pushAlways(1, 'T', 'B', { type: 'crowd_alert', flockId: 7 });
  assert.strictEqual(res.sent, 1);
  assert.strictEqual(sends.length, 1);
});

test('a preference read that fails does not silently mute a user who never opted out', async () => {
  // Fail OPEN, unlike the safety gate: the switch's doctrine is "unreadable
  // means unset, unset means on". The fail-closed canNotify still runs next.
  reset();
  on(/FROM user_settings/i, () => Promise.reject(new Error('connection terminated')));
  on(/FROM users u/i, () => ({ rows: [{ is_banned: false, can_see: true }] }));
  const res = await pushHelper.pushAlways(1, 'T', 'B', { type: 'crowd_alert', flockId: 7 });
  assert.strictEqual(res.sent, 1, 'a database blip must not turn the default off');
});

test('the safety gate still fails closed even when the preference read failed open', async () => {
  reset();
  on(/FROM user_settings/i, () => Promise.reject(new Error('connection terminated')));
  on(/FROM users u/i, () => Promise.reject(new Error('connection terminated')));
  const res = await pushHelper.pushAlways(1, 'T', 'B', { type: 'crowd_alert', flockId: 7 });
  // Suppressed, which is the rule this test is about and it has not moved.
  assert.strictEqual(sends.length, 0, 'block/ban enforcement keeps its own rules');
  assert.strictEqual(res.reason, 'visibility-uncheckable');
});

test('two crowd alerts for one recipient in flight together each keep their own answer', async () => {
  // The sweep fans out with Promise.allSettled, and a person with two plans the same
  // night sits in two of those fan-outs at once.
  reset();
  on(/FROM user_settings/i, () => ({ rows: [] }));
  const parked = [];
  on(/FROM users u/i, () => new Promise((resolve, reject) => { parked.push({ resolve, reject }); }));
  const a = pushHelper.pushAlways(1, 'T', 'A', { type: 'crowd_alert', flockId: 7 });
  const b = pushHelper.pushAlways(1, 'T', 'B', { type: 'crowd_alert', flockId: 8 });
  while (parked.length < 2) await new Promise((r) => setImmediate(r));
  parked[1].resolve({ rows: [{ is_banned: false, can_see: true }] });
  parked[0].reject(new Error('connection terminated'));
  const [ra, rb] = await Promise.all([a, b]);
  assert.strictEqual(ra.reason, 'visibility-uncheckable',
    'the failed gate was filed as a permanent refusal because its sibling cleared the mark');
  assert.strictEqual(rb.sent, 1);
  assert.strictEqual(sends.length, 1, 'block/ban enforcement keeps its own rules for the one that failed');
});

test('transactional types do not pay the preference read', async () => {
  // The switch governs crowd alerts. A DM about a message someone just sent
  // needs no opt-out check and must not grow one silently.
  reset();
  on(/FROM user_blocks/i, () => ({ rows: [] }));
  on(/FROM users u/i, () => ({ rows: [{ is_banned: false, can_see: true }] }));
  const res = await pushHelper.pushIfOffline(offline, 1, 'Ava', 'hey', {
    type: 'dm_message', senderId: 2,
  });
  assert.strictEqual(res.sent, 1);
  assert.ok(!log.some((q) => /user_settings/i.test(q.sql)), 'dm_message consulted the crowd switch');
});

test('with push unconfigured the crowd-alert path does no database work at all', async () => {
  reset();
  pushEnabled = false;
  // No handlers registered: any query (including the new preference read)
  // would reject as unscripted.
  const res = await pushHelper.pushAlways(1, 'T', 'B', { type: 'crowd_alert', flockId: 7 });
  assert.strictEqual(res.reason, 'disabled');
  assert.strictEqual(log.length, 0, 'the opt-out check must sit BEHIND the disabled check');
  assert.strictEqual(sends.length, 0);
});

const { buildAlertMessage } = crowdAlerts.__testables;

// The lexicon that turns a forecast into a promotion.
const MARKETING = /\b(pro|premium|upgrade|subscribe|subscription|offer|deal|discount|sale|trial|unlock|paywall|buy|redeem|promo|exclusive|limited time|free)\b|[%$]/i;

test('no branch of the crowd-alert copy promotes anything', () => {
  const score = (n, label) => ({ score: n, label });
  const branches = [
    // eventScore >= 85: "packed"
    buildAlertMessage({ venueName: 'The Pearl', currentScore: score(30, 'Not Busy'), eventScore: score(90, 'Very Busy'), peak: null }),
    // gettingBusier, labels differ
    buildAlertMessage({ venueName: 'The Pearl', currentScore: score(30, 'Not Busy'), eventScore: score(60, 'Moderate'), peak: null }),
    // gettingBusier, labels identical (the repaired sentence)
    buildAlertMessage({ venueName: 'The Pearl', currentScore: score(41, 'Moderate'), eventScore: score(57, 'Moderate'), peak: null }),
    // peakSoon
    buildAlertMessage({ venueName: 'The Pearl', currentScore: score(70, 'Busy'), eventScore: score(72, 'Busy'), peak: { hour: '11 PM', score: 80 } }),
    // default
    buildAlertMessage({ venueName: 'The Pearl', currentScore: score(70, 'Busy'), eventScore: score(72, 'Busy'), peak: null }),
    // and the nameless-venue fallback string
    buildAlertMessage({ venueName: null, currentScore: score(30, 'Not Busy'), eventScore: score(90, 'Very Busy'), peak: null }),
  ];
  for (const b of branches) {
    assert.ok(b && b.title && b.body, 'every branch produces copy');
    const text = `${b.title} ${b.body}`;
    const hit = text.match(MARKETING);
    assert.strictEqual(hit, null, `marketing lexicon in crowd-alert copy: "${hit && hit[0]}" in "${text}"`);
  }
});

function scriptBusyFlock(memberRows) {
  on(/DELETE FROM crowd_alert_sends WHERE sent_at/i, () => ({ rowCount: 0 }));
  on(/FROM flocks f\s+WHERE f\.status/i, () => ({
    rows: [{
      id: 7, name: 'Fri', venue_id: 'p1', venue_name: 'The Pearl',
      venue_latitude: 40, venue_longitude: -74,
      event_time: new Date(Date.now() + 90 * 60 * 1000),
    }],
  }));
  on(/SELECT 1 FROM crowd_alert_sends/i, () => ({ rows: [], rowCount: 0 }));
  on(/FROM ml_venues/i, () => ({
    rows: [{ google_types: ['bar', 'night_club'], review_count: 4000, rating: 4.5, price_level: 2, timezone: 'America/New_York' }],
  }));
  // Registered BEFORE the canNotify handler: the paywalled variant of this
  // query contains "JOIN users u", which a looser users-u regex would swallow.
  on(/FROM flock_members fm/i, () => ({ rows: memberRows }));
  on(/INSERT INTO crowd_alert_sends/i, () => ({ rowCount: 1 }));
  on(/DELETE FROM crowd_alert_sends WHERE flock_id/i, () => ({ rowCount: 1 }));
  on(/FROM user_settings/i, () => ({ rows: [] }));
  on(/FROM users u\s+WHERE/i, () => ({ rows: [{ is_banned: false, actor_banned: false, can_see: true }] }));
}

async function runSweep(memberRows) {
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-08-15T00:00:00Z') }); // Fri 8pm ET
  reset();
  scriptBusyFlock(memberRows);
  try {
    await crowdAlerts.checkCrowdAlerts();
  } finally {
    mock.timers.reset();
  }
  const memberQuery = log.find((q) => /FROM flock_members fm/i.test(q.sql));
  return { memberQuery };
}

test('with the paywall live, only premium members are even considered', async () => {
  process.env.PAYWALL_ENABLED = 'true';
  try {
    const { memberQuery } = await runSweep([{ user_id: 1, user_settings: null }]);
    assert.ok(memberQuery, 'the sweep read flock_members');
    assert.match(memberQuery.sql, /is_premium\s*=\s*true/i,
      'a Pro perk sent to non-subscribers is either a billing bug or an upsell push; both are wrong');
    // The perk is DELIVERED to the subscriber, with the transactional copy.
    assert.strictEqual(sends.length, 1);
    assert.strictEqual(sends[0].data.type, 'crowd_alert');
    assert.strictEqual(MARKETING.test(`${sends[0].title} ${sends[0].body}`), false);
  } finally {
    delete process.env.PAYWALL_ENABLED;
  }
});

test('with the paywall dormant, everyone gets the alert and nobody is upsold', async () => {
  delete process.env.PAYWALL_ENABLED;
  const { memberQuery } = await runSweep([{ user_id: 9, user_settings: null }]);
  assert.ok(memberQuery);
  assert.doesNotMatch(memberQuery.sql, /is_premium/i, 'the dormant paywall must not gate anyone out');
  assert.strictEqual(sends.length, 1);
  assert.strictEqual(sends[0].userId, 9);
});

test('with the paywall dormant, a review-list account gets the alert only as a subscriber', async () => {
  // A listed account sees crowd alerts as a Pro perk with no switch, so a free
  // one must not be sent them while everyone else still is.
  delete process.env.PAYWALL_ENABLED;
  process.env.PAYWALL_PREVIEW_USER_IDS = '9, 10';
  const premium = { 9: false, 10: true };
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-08-15T00:00:00Z') });
  reset();
  on(/SELECT is_premium/i, (params) => ({ rows: [{ is_premium: premium[params[0]] === true, grace_ends_at: null }] }));
  scriptBusyFlock([
    { user_id: 9, user_settings: null },
    { user_id: 10, user_settings: null },
    { user_id: 11, user_settings: null },
  ]);
  try {
    await crowdAlerts.checkCrowdAlerts();
  } finally {
    mock.timers.reset();
    delete process.env.PAYWALL_PREVIEW_USER_IDS;
  }
  const memberQuery = log.find((q) => /FROM flock_members fm/i.test(q.sql));
  assert.doesNotMatch(memberQuery.sql, /is_premium/i, 'the dormant paywall must not gate anyone out in SQL');
  assert.deepStrictEqual(sends.map((s) => s.userId).sort((a, b) => a - b), [10, 11],
    'a free review-list account was sent the Pro perk, or someone else lost it');
  assert.strictEqual(log.filter((q) => /SELECT is_premium/i.test(q.sql)).length, 2,
    'the premium lookup ran for accounts that are not on the list');
});

test('the sweep only ever addresses members who accepted the flock', async () => {
  const { memberQuery } = await runSweep([{ user_id: 1, user_settings: null }]);
  assert.match(memberQuery.sql, /status\s*=\s*'accepted'/i,
    'an alert to someone who declined or was merely invited is unsolicited in the 4.5.4 sense');
});

function codeOnly(line) {
  let s = line;
  const slash = s.indexOf('//');
  if (slash !== -1) s = s.slice(0, slash);
  const dash = s.indexOf('--');
  if (dash !== -1) s = s.slice(0, dash);
  return s;
}

test('no second producer of crowd_alert pushes exists', () => {
  // pushHelper.js (the chokepoint) and firebaseService.js (the type registry and
  // deep-link table) reference the type without producing it.
  const allowed = new Set([
    'services/crowdAlerts.js',
    'services/pushHelper.js',
    'services/firebaseService.js',
  ]);
  const roots = ['routes', 'services', 'sockets'];
  const offenders = [];
  for (const root of roots) {
    const dir = path.join(__dirname, '..', root);
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.js')) continue;
      const rel = `${root}/${file}`;
      if (allowed.has(rel)) continue;
      const code = fs.readFileSync(path.join(dir, file), 'utf8')
        .split('\n').map(codeOnly).join('\n');
      if (/crowd_alert(?!_sends)/.test(code)) offenders.push(rel);
    }
  }
  assert.deepStrictEqual(offenders, [],
    'A new crowd_alert producer must route through the recipient opt-out filter and the 4.5.4 '
    + 'classification in services/pushHelper.js. If it promotes a venue or Flock Pro, it is not a '
    + 'crowd_alert at all: it is marketing, and it needs explicit opt-in consent UI first.');
});
