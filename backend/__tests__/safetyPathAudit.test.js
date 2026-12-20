// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests';

const pool = require('../config/database');

const ME = { id: 7, email: 'me@example.com', name: 'Me', role: 'user', is_banned: false, token_version: 0 };

async function call(router, method, urlPath, body) {
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const token = jwt.sign({ userId: ME.id, tv: 0 }, process.env.JWT_SECRET);
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function stubPool(handler) {
  const realQuery = pool.query;
  const realConnect = pool.connect;
  const calls = [];
  pool.query = async (text, params) => {
    const sql = String(text);
    calls.push({ text: sql, params });
    if (sql.includes('FROM users WHERE id = $1') && sql.includes('token_version')) return { rows: [ME] };
    return (await handler(sql, params)) || { rows: [], rowCount: 0 };
  };
  pool.connect = async () => ({
    query: async (text, params) => {
      const sql = String(text);
      calls.push({ text: sql, params });
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql) || sql.includes('pg_advisory_xact_lock')) {
        return { rows: [], rowCount: 0 };
      }
      return (await handler(sql, params)) || { rows: [], rowCount: 0 };
    },
    release: () => {},
  });
  return { calls, restore: () => { pool.query = realQuery; pool.connect = realConnect; } };
}

// Replace the `resend` package itself.
const RESEND_PATH = require.resolve('resend');
function stubResend({ error = null, throws = null } = {}) {
  const realEntry = require.cache[RESEND_PATH];
  const sends = [];
  class FakeResend {
    constructor(key) {
      this.key = key;
      this.emails = {
        send: async (payload, options) => {
          sends.push({ payload, options, key });
          if (throws) throw new Error(throws);
          if (error) return { data: null, error };
          return { data: { id: `msg_${sends.length}` }, error: null };
        },
      };
    }
  }
  require.cache[RESEND_PATH] = {
    id: RESEND_PATH, filename: RESEND_PATH, loaded: true, exports: { Resend: FakeResend },
  };
  return {
    sends,
    restore() {
      if (realEntry) require.cache[RESEND_PATH] = realEntry;
      else delete require.cache[RESEND_PATH];
    },
  };
}

// Everything written to the console during a block of work, as one string.
function captureConsole() {
  const real = { log: console.log, warn: console.warn, error: console.error };
  const lines = [];
  const push = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  console.log = push; console.warn = push; console.error = push;
  return {
    text: () => lines.join('\n'),
    restore() { console.log = real.log; console.warn = real.warn; console.error = real.error; },
  };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  const out = fn();
  if (out && typeof out.then === 'function') return out.finally(restore);
  restore();
  return out;
}

const safetyRoutes = require('../routes/safety');
const S = safetyRoutes.__test;
const emailService = require('../services/emailService');
const blocks = require('../utils/blocks');
const moderationAlerts = require('../services/moderationAlerts');


test('blocks: an id that cannot be parsed is never answered "not blocked"', async () => {
  // routes/messages.js calls `isBlockedBetween(req.user.id,
  // parseInt(req.params.userId))`, and `parseInt` answers NaN for anything non-numeric.
  await assert.rejects(() => blocks.isBlockedBetween(7, NaN), /id/i,
    'NaN must not be reported as "not blocked"');
  await assert.rejects(() => blocks.isBlockedBetween(7, 'abc'), /id/i);
  await assert.rejects(() => blocks.isBlockedBetween('not-a-user', 7), /id/i);
  await assert.rejects(() => blocks.isBlockedBetween(7, 1.5), /id/i, 'a user id is an integer');
  await assert.rejects(() => blocks.isBlockedBetween(7, -3), /id/i);
  await assert.rejects(() => blocks.isBlockedBetween(7, Infinity), /id/i);
});

test('blocks: an ABSENT counterparty is still simply "not blocked"', async () => {
  // The control in the other direction, and the reason the fix above is not just "throw
  // on anything odd".
  assert.strictEqual(await blocks.isBlockedBetween(null, 7), false);
  assert.strictEqual(await blocks.isBlockedBetween(7, undefined), false);
  assert.strictEqual(await blocks.isBlockedBetween('', 7), false);
  assert.strictEqual(await blocks.isBlockedBetween(7, 7), false, 'nobody blocks themselves');
  assert.strictEqual(await blocks.isBlockedBetween('7', 7), false, 'string and number are one user');
});

// A block is MUTUAL, and the pair check is the one place that has to say so.
function orTerms(sql) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  const at = flat.toUpperCase().indexOf(' WHERE ');
  assert.ok(at > 0, 'the block probe must have a WHERE clause');
  return new Set(
    flat.slice(at + ' WHERE '.length)
      .replace(/\s*LIMIT\s+\d+\s*$/i, '')
      .split(/\s+OR\s+/i)
      .map((t) => t.trim())
      .filter(Boolean)
  );
}
const swapBinds = (s) => String(s).replace(/\$1|\$2/g, (m) => (m === '$1' ? '$2' : '$1'));

test('blocks: the pair probe is symmetric, so a block bites in both directions', async () => {
  const asked = [];
  const db = { query: async (text, params) => { asked.push({ sql: String(text), params }); return { rows: [] }; } };

  assert.strictEqual(await blocks.isBlockedBetween(7, 9, db), false);
  assert.strictEqual(asked.length, 1);
  const { sql, params } = asked[0];

  assert.match(sql, /FROM user_blocks/, 'the answer must come from user_blocks');
  assert.deepStrictEqual(params, [7, 9]);

  const terms = orTerms(sql);
  assert.ok(terms.size >= 2,
    'one term cannot name both directions of a mutual block');
  assert.deepStrictEqual(terms, orTerms(swapBinds(sql)),
    'the probe must ask the same question with the two ids swapped. As written, one of the two '
    + 'people can still reach the other after the block');
});

test('blocks: the cached check refuses an unreadable id rather than caching "allowed"', async () => {
  const B = blocks.__test;
  B.blockCache.clear();
  await assert.rejects(() => blocks.isBlockedBetweenCached(7, NaN), /id/i);
  assert.strictEqual(B.blockCache.size, 0, 'nothing may be cached from an unreadable pair');
});

test('blocks: the cache key is the same string whatever the ids look like', async () => {
  // safetyFlow.test.js pins the string-vs-number half of this.
  const { pairKey } = blocks.__test;
  assert.strictEqual(pairKey(NaN, 5), pairKey(5, NaN), 'a key must not depend on argument order');
  assert.strictEqual(pairKey('x', 5), pairKey(5, 'x'));
  assert.strictEqual(pairKey(9, 10), pairKey('10', '9'), 'the case safetyFlow pins, kept');
});


test('contacts: an address that can never receive mail is refused when it is saved', async () => {
  // It enforced that with `EMAIL_RE`, which is a shape test and nothing more.
  for (const bad of [
    'mum@apple-signin.invalid',
    'mum@unclaimed.invalid',
    'MUM@EXAMPLE.INVALID',
  ]) {
    const r = S.readContactFields({ name: 'Mum', phone: '5550100', email: bad });
    assert.ok(r.error, `${bad} must be refused: an alert sent there reaches nobody`);
  }
});

test('contacts: one contact is one recipient, not a list and not a display name', async () => {
  for (const bad of ['a@b.co,x.co', 'a@b.co;x.co', 'Mum<a@b.co>', 'a@b.co>', 'a@b.co"', 'a@b']) {
    const r = S.readContactFields({ name: 'Mum', phone: '5550100', email: bad });
    assert.ok(r.error, `${JSON.stringify(bad)} must not be accepted as one deliverable address`);
  }
});

test('contacts: ordinary addresses still save unchanged', () => {
  // The control. A rule that refuses real addresses on a safety screen is worse
  // than the hole it closes.
  for (const good of [
    'mum@example.com',
    'first.last+flock@sub.example.co.uk',
    "o'brien@example.org",
    'MUM@Example.COM',
  ]) {
    const r = S.readContactFields({ name: 'Mum', phone: '5550100', email: good });
    assert.strictEqual(r.error, undefined, `${good} is a real address`);
    assert.strictEqual(r.email, good, 'and it is stored exactly as typed');
  }
});

test('sos: an existing contact row that cannot be mailed counts as unreachable', async () => {
  const { calls, restore } = stubPool(async (sql) => {
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) {
      return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'mum@apple-signin.invalid' }] };
    }
    return null;
  });
  try {
    const res = await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.strictEqual(res.body.unreachableContacts, true);
    assert.match(res.body.error, /911/);
    assert.ok(!calls.some((c) => c.text.includes('INSERT INTO emergency_alerts')),
      'an alert that could never be delivered must not burn the retry window');
  } finally { restore(); }
});


test('sos: an alert still goes out when the API key arrived after this module loaded', async () => {
  // const resend = process.env.RESEND_API_KEY ?
  const r = stubResend();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'mum@example.com' }] };
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 501 }] };
    return null;
  });
  const cap = captureConsole();
  try {
    await withEnv({ RESEND_API_KEY: 'key-set-after-require' }, async () => {
      emailService.resetClient();
      const res = await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.strictEqual(res.body.success, true);
      assert.strictEqual(r.sends.length, 1, 'the alert must actually reach the provider');
      assert.strictEqual(r.sends[0].payload.to, 'mum@example.com');
    });
  } finally {
    cap.restore(); r.restore(); restore(); emailService.resetClient();
  }
});

test('sos: the alert email carries a deadline, a safety sender and a header-safe subject', async () => {
  // The properties that must survive the migration onto the shared sender.
  const r = stubResend();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'mum@example.com' }] };
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Ada\r\nBcc: someone@evil.example' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 502 }] };
    return null;
  });
  const cap = captureConsole();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
      assert.strictEqual(r.sends.length, 1);
      const { payload, options } = r.sends[0];
      assert.match(payload.from, /alerts@flockcorp\.com/, 'an SOS is not sent from the marketing address');
      // The display name is what a parent reads in the inbox list.
      assert.strictEqual(payload.from, 'Flock <alerts@flockcorp.com>');
      assert.ok(!/[\r\n]/.test(payload.subject), `subject carried a newline: ${JSON.stringify(payload.subject)}`);
      assert.ok(options && options.signal, 'an earlier change: an undeadlined send parks the SOS for minutes');
    });
  } finally {
    cap.restore(); r.restore(); restore(); emailService.resetClient();
  }
});

test('sos: no trusted contact address is written to a log line', async () => {
  // A trusted contact is a THIRD PARTY who never signed up for Flock, and on a teen
  // safety feature they are typically a parent.
  const r = stubResend({ error: { message: 'rate_limit_exceeded' } });
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) {
      return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'patricia.oleary@example.com' }] };
    }
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 503 }] };
    return null;
  });
  const cap = captureConsole();
  let text;
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
    });
    text = cap.text();
  } finally {
    cap.restore(); r.restore(); restore(); emailService.resetClient();
  }
  assert.ok(!text.includes('patricia.oleary@example.com'),
    `a trusted contact's address reached the log:\n${text}`);
  assert.ok(text.includes('example.com'), 'the domain is what makes a delivery failure diagnosable');
});

test('sos: a delivery failure is still reported to the user, in full', async () => {
  // The control for the masking above: hiding the address must not hide the failure.
  const r = stubResend({ error: { message: 'rate_limit_exceeded' } });
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'mum@example.com' }] };
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 504 }] };
    return null;
  });
  const cap = captureConsole();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      const res = await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
      assert.strictEqual(res.status, 502);
      assert.strictEqual(res.body.canRetry, true);
      assert.match(res.body.error, /911/);
      assert.strictEqual(res.body.alerts[0].sent, false);
      assert.strictEqual(res.body.alerts[0].email, 'mum@example.com', 'the caller owns these contacts');
    });
  } finally {
    cap.restore(); r.restore(); restore(); emailService.resetClient();
  }
});


test('email: a recipient that is not one deliverable address is refused, not sent', async () => {
  // This module is the single outbound mail path, so it is the right and only place to be
  // certain about what `to` means.
  const r = stubResend();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      for (const to of [
        undefined, null, '', 42, ['a@b.co', 'c@d.co'], { to: 'a@b.co' },
        'a@b.co,c@d.co', 'a@b.co\r\nBcc: c@d.co', 'nope', 'x@y.invalid',
      ]) {
        const out = await emailService.sendEmail({ to, subject: 's', html: '<p>x</p>' });
        assert.strictEqual(out.sent, false, `${JSON.stringify(to)} must not be sent`);
      }
      assert.strictEqual(r.sends.length, 0, 'nothing may reach the provider');
    });
  } finally { r.restore(); emailService.resetClient(); }
});

test('email: a subject can never carry a header break', async () => {
  // A third caller that forgets is the whole failure mode, and there is now a third
  // caller.
  const r = stubResend();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      await emailService.sendEmail({
        to: 'a@b.co', subject: 'Hi\r\nBcc: evil@example.com', html: '<p>x</p>',
      });
      assert.strictEqual(r.sends.length, 1);
      assert.ok(!/[\r\n]/.test(r.sends[0].payload.subject),
        `subject reached the provider as ${JSON.stringify(r.sends[0].payload.subject)}`);
    });
  } finally { r.restore(); emailService.resetClient(); }
});

test('email: recipients are masked in the log on every path', async () => {
  // Password reset and email verification go through here too, so this is every address
  // the product touches, not just the safety ones.
  const cases = [
    { stub: () => stubResend(), key: undefined },                                  // skipped
    { stub: () => stubResend({ error: { message: 'boom' } }), key: 'k' },          // provider error
    { stub: () => stubResend(), key: 'k' },                                        // success
    { stub: () => stubResend({ throws: 'socket hang up' }), key: 'k' },            // threw
  ];
  for (const c of cases) {
    const r = c.stub();
    const cap = captureConsole();
    let text;
    try {
      await withEnv({ RESEND_API_KEY: c.key }, async () => {
        emailService.resetClient();
        await emailService.sendEmail({ to: 'patricia.oleary@example.com', subject: 's', html: '<p>x</p>' });
      });
      text = cap.text();
    } finally { cap.restore(); r.restore(); emailService.resetClient(); }
    assert.ok(!text.includes('patricia.oleary@example.com'), `address logged in full:\n${text}`);
  }
});

test('email: a link-local or unique-local base URL is never mailed to anyone', async () => {
  // isUnmailableBase's own comment says it refuses "a loopback / link-local / .local
  // host".
  for (const bad of [
    'https://169.254.169.254', 'https://169.254.1.1',
    'https://[fe80::1]', 'https://[fc00::1]', 'https://[fd00::1]', 'https://[::]',
    'https://[::ffff:127.0.0.1]',
  ]) {
    assert.strictEqual(emailService.isUnmailableBase(bad), true, `${bad} must never be mailed`);
  }
  for (const ok of ['https://flockcorp.com', 'https://app.flockcorp.com', 'https://172.32.0.1']) {
    assert.strictEqual(emailService.isUnmailableBase(ok), false, `${ok} is a public https URL`);
  }
});

test('email: one definition of "can this address receive mail", not three', () => {
  // The shared sender is where the answer belongs, because it is the thing that would
  // have to deliver to the address.
  assert.strictEqual(typeof emailService.isMailableAddress, 'function',
    'services/emailService.js must export the shared predicate');
  const fs = require('node:fs');
  const path = require('node:path');
  for (const f of ['routes/safety.js', 'services/moderationAlerts.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.match(src, /require\('\.\.?\/(services\/)?emailService'\)/,
      `${f} must import the shared sender rather than reimplementing it`);
  }
});


function alertHarness({ admins = [], resendKey = 'k', alertEnv = undefined } = {}) {
  const realQuery = pool.query;
  const realSend = emailService.sendEmail;
  const mails = [];
  pool.query = async (text) => {
    if (String(text).includes("role = 'admin'")) return { rows: admins };
    return { rows: [], rowCount: 0 };
  };
  emailService.sendEmail = async (msg) => { mails.push(msg); return { sent: true, id: 't' }; };
  const savedKey = process.env.RESEND_API_KEY;
  const savedEnv = process.env.MODERATION_ALERT_EMAIL;
  if (resendKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = resendKey;
  if (alertEnv === undefined) delete process.env.MODERATION_ALERT_EMAIL; else process.env.MODERATION_ALERT_EMAIL = alertEnv;
  moderationAlerts.__testing.resetEmailWindow();
  const cap = captureConsole();
  return {
    mails,
    text: () => cap.text(),
    restore() {
      cap.restore();
      pool.query = realQuery;
      emailService.sendEmail = realSend;
      if (savedKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = savedKey;
      if (savedEnv === undefined) delete process.env.MODERATION_ALERT_EMAIL; else process.env.MODERATION_ALERT_EMAIL = savedEnv;
      moderationAlerts.__testing.resetEmailWindow();
    },
  };
}

const REPORT = { reportId: 42, content_type: 'dm', reason: 'harassment', reporter: 'Ava' };

test('alerting: an unset MODERATION_ALERT_EMAIL is named, not merely implied', async () => {
  // moderationTooling.test.js already pins that zero admins is loud.
  const h = alertHarness({ admins: [], alertEnv: undefined });
  try {
    const s = await moderationAlerts.alertModerators(null, REPORT);
    assert.strictEqual(s.emailRecipients[0], moderationAlerts.__testing.MODERATION_INBOX);
    assert.match(h.text(), /MODERATION_ALERT_EMAIL/,
      'the setting that would fix this must be nameable from the log line that reports it');
  } finally { h.restore(); }
});

test('alerting: a CONFIGURED address is not reported as a fallback', async () => {
  // The control. Crying "unset" at a correctly configured deployment is how a
  // real signal gets tuned out.
  const h = alertHarness({ admins: [], alertEnv: 'mods@flockcorp.com' });
  try {
    await moderationAlerts.alertModerators(null, REPORT);
    assert.ok(!/MODERATION_ALERT_EMAIL is not set/i.test(h.text()), h.text());
  } finally { h.restore(); }
});

test('alerting: the hourly ceiling counts EMAILS, which is what it is named for', async () => {
  // The constant is EMAILS_PER_HOUR and its comment is about Resend quota during a
  // brigading incident.
  const { EMAILS_PER_HOUR } = moderationAlerts.__testing;
  const list = Array.from({ length: 5 }, (_, i) => `mod${i}@flockcorp.com`).join(',');
  const h = alertHarness({ admins: [], alertEnv: list });
  try {
    for (let i = 0; i < EMAILS_PER_HOUR + 5; i++) {
      await moderationAlerts.alertModerators(null, { ...REPORT, reportId: i });
    }
    assert.ok(h.mails.length <= EMAILS_PER_HOUR,
      `sent ${h.mails.length} emails under a ceiling of ${EMAILS_PER_HOUR}`);
  } finally { h.restore(); }
});

test('alerting: a report that is held back by the ceiling still says so, with its id', async () => {
  // The control. A suppressed alert has to be louder in the log than a sent
  // one, never quieter — that is this file's whole thesis.
  const { EMAILS_PER_HOUR } = moderationAlerts.__testing;
  const h = alertHarness({ admins: [], alertEnv: 'mods@flockcorp.com' });
  try {
    for (let i = 0; i < EMAILS_PER_HOUR; i++) {
      await moderationAlerts.alertModerators(null, { ...REPORT, reportId: i });
    }
    const s = await moderationAlerts.alertModerators(null, { ...REPORT, reportId: 9999 });
    assert.strictEqual(s.emailSkipped, true);
    assert.match(h.text(), /#9999/);
    assert.match(h.text(), /NO EMAIL SENT/);
  } finally { h.restore(); }
});

test('alerting: an unbounded reporter name cannot reach a subject, a push body or a log line', async () => {
  // safeSubject caps the finished subject; nothing capped the label or the log.
  const h = alertHarness({ admins: [], alertEnv: 'mods@flockcorp.com' });
  try {
    await moderationAlerts.alertModerators(null, { ...REPORT, reporter: 'A'.repeat(4000) });
    for (const line of h.text().split('\n')) {
      assert.ok(line.length < 500, `a log line grew to ${line.length} characters from one display name`);
    }
    assert.ok(h.mails[0].subject.length <= 200);
  } finally { h.restore(); }
});

test('alerting: a moderator address is not written to the log in full either', async () => {
  // Two lines name every recipient verbatim: the truncation warning and the "EMAIL FAILED
  // for every recipient" line.
  const h = alertHarness({ admins: [], alertEnv: 'duty.officer@flockcorp.com' });
  emailService.sendEmail = async () => ({ sent: false, error: 'boom' });
  try {
    await moderationAlerts.alertModerators(null, REPORT);
    assert.ok(!h.text().includes('duty.officer@flockcorp.com'), h.text());
    assert.ok(/flockcorp\.com/.test(h.text()), 'the domain still has to be readable');
  } finally { h.restore(); }
});

test('alerting: nothing it is handed can make it throw', async () => {
  // Its header states the contract ("nothing in here is allowed to throw") and its one
  // caller relies on it: routes/moderation.js fires it without awaiting.
  const h = alertHarness({ admins: [], alertEnv: 'mods@flockcorp.com' });
  try {
    for (const bad of [null, undefined, 'report', 42, [], { reportId: { a: 1 }, reason: ['x'] }]) {
      const s = await moderationAlerts.alertModerators(null, bad);
      assert.ok(s && typeof s === 'object', `alertModerators(${JSON.stringify(bad)}) returned no summary`);
      assert.strictEqual(s.logged, true, 'the log leg is the one that is always true');
    }
  } finally { h.restore(); }
});


test('contacts: the recipient list cannot be rewritten fast enough to be a mail relay', async () => {
  // A trusted contact is an address the user types, and it is never verified — nobody
  // asks Mum whether she agreed to this.
  const S2 = safetyRoutes.__test;
  assert.ok(S2.MAX_CONTACT_WRITES_PER_HOUR >= 15,
    'a real user setting up five contacts and fixing typos must never meet this');
  assert.ok(S2.MAX_CONTACT_WRITES_PER_HOUR <= 40,
    'above this it stops bounding the relay at all');
  S2.resetContactWrites();

  const { restore } = stubPool(async (sql) => {
    if (sql.includes('COUNT(*)::int AS n FROM trusted_contacts')) return { rows: [{ n: 0 }] };
    if (sql.includes('INSERT INTO trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    return null;
  });
  try {
    let refusedAt = null;
    for (let i = 0; i < S2.MAX_CONTACT_WRITES_PER_HOUR + 3; i++) {
      const res = await call(safetyRoutes, 'POST', '/api/contacts', {
        name: 'Mum', phone: `555010${i}`, email: `victim${i}@example.com`,
      });
      if (res.status === 429) { refusedAt = i; break; }
    }
    assert.ok(refusedAt !== null, 'the contact form has no ceiling at all');
    assert.strictEqual(refusedAt, S2.MAX_CONTACT_WRITES_PER_HOUR,
      'the ceiling must bite exactly where it says it does');
  } finally { restore(); S2.resetContactWrites(); }
});

test('contacts: the throttle never touches the alert itself', async () => {
  // The control, and the only property of the throttle that actually matters.
  const S2 = safetyRoutes.__test;
  S2.resetContactWrites();
  const { calls, restore } = stubPool(async (sql) => {
    if (sql.includes('COUNT(*)::int AS n FROM trusted_contacts')) return { rows: [{ n: 0 }] };
    if (sql.includes('INSERT INTO trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'mum@example.com' }] };
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 601 }] };
    return null;
  });
  try {
    for (let i = 0; i < S2.MAX_CONTACT_WRITES_PER_HOUR + 2; i++) {
      await call(safetyRoutes, 'POST', '/api/contacts', {
        name: 'Mum', phone: `555020${i}`, email: `m${i}@example.com`,
      });
    }
    const res = await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
    assert.notStrictEqual(res.status, 429, 'an SOS may never be refused because of the contact form');
    assert.ok(calls.some((c) => c.text.includes('INSERT INTO emergency_alerts')),
      'the alert must still be attempted');
  } finally { restore(); S2.resetContactWrites(); }
});

test('contacts: DELETE is not throttled, because removing a recipient cannot send mail', async () => {
  const S2 = safetyRoutes.__test;
  S2.resetContactWrites();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('DELETE FROM trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    if (sql.includes('COUNT(*)::int AS n FROM trusted_contacts')) return { rows: [{ n: 0 }] };
    if (sql.includes('INSERT INTO trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    return null;
  });
  try {
    for (let i = 0; i < S2.MAX_CONTACT_WRITES_PER_HOUR + 2; i++) {
      await call(safetyRoutes, 'POST', '/api/contacts', { name: 'Mum', phone: `55503${i}`, email: `m${i}@example.com` });
    }
    const res = await call(safetyRoutes, 'DELETE', '/api/contacts/1');
    assert.strictEqual(res.status, 200, 'taking somebody off your emergency list is always allowed');
  } finally { restore(); S2.resetContactWrites(); }
});


test('sos: a bookkeeping failure after a successful send is not reported as a failed alert', async () => {
  // After the emails settle, the route writes the confirmed count back to the claim row.
  const r = stubResend();
  const realQuery = pool.query;
  const realConnect = pool.connect;
  const errors = [];
  const inTx = async (sql) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql) || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'mum@example.com' }] };
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 700 }] };
    return { rows: [], rowCount: 0 };
  };
  pool.query = async (text) => {
    const sql = String(text);
    if (sql.includes('FROM users WHERE id = $1') && sql.includes('token_version')) return { rows: [ME] };
    // The one statement that fails: the post-send bookkeeping UPDATE.
    if (sql.includes('UPDATE emergency_alerts SET contacts_alerted')) {
      throw new Error('connection terminated unexpectedly');
    }
    return inTx(sql);
  };
  pool.connect = async () => ({ query: async (t) => inTx(String(t)), release: () => {} });
  const realError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      const res = await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
      assert.strictEqual(r.sends.length, 1, 'the email did go out');
      assert.strictEqual(res.status, 200, `the alert was delivered; the answer was ${res.status}`);
      assert.strictEqual(res.body.success, true);
      assert.strictEqual(res.body.alerts[0].sent, true);
    });
    assert.ok(errors.join('\n').includes('700'),
      'the lost bookkeeping write must still be loud in the log, with the alert id');
  } finally {
    console.error = realError;
    pool.query = realQuery; pool.connect = realConnect;
    r.restore(); emailService.resetClient();
  }
});

test('test email: the daily allowance is not spent on an account that has no address', async () => {
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('SELECT name, email FROM users')) return { rows: [{ name: 'Me', email: 'me@apple-signin.invalid' }] };
    return null;
  });
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      for (let i = 0; i < 5; i++) {
        const res = await call(safetyRoutes, 'GET', '/api/test-email');
        assert.strictEqual(res.status, 200, 'this must never become a 429');
        assert.strictEqual(res.body.ok, false);
        assert.match(res.body.error, /No email address on file/);
      }
    });
  } finally { restore(); }
});

test('test email: it comes from Flock and says what it is testing', async () => {
  // The subject read "Flock Safety: test email".
  const r = stubResend();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('SELECT name, email FROM users')) return { rows: [{ name: 'Me', email: 'me@example.com' }] };
    return null;
  });
  const cap = captureConsole();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      const res = await call(safetyRoutes, 'GET', '/api/test-email');
      assert.strictEqual(res.body.ok, true, JSON.stringify(res.body));
      assert.strictEqual(r.sends.length, 1);
      const { payload } = r.sends[0];
      assert.strictEqual(payload.from, 'Flock <alerts@flockcorp.com>');
      assert.strictEqual(payload.subject, 'Flock: test SOS email');
    });
  } finally {
    cap.restore(); r.restore(); restore(); emailService.resetClient();
  }
});

test('copy: nothing routes/safety.js sends is signed "Flock Safety"', () => {
  // A sweep behind the two exact pins above, so a new send on this route
  // cannot bring the name back in a subject or a body either.
  const fs = require('node:fs');
  const path = require('node:path');
  const code = fs.readFileSync(path.join(__dirname, '..', 'routes', 'safety.js'), 'utf8')
    .replace(/\r/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:])\/\/.*$/, '$1'))
    .join('\n');
  assert.ok(!/Flock Safety/i.test(code), 'routes/safety.js still says "Flock Safety" outside a comment');
});

test('copy: no em dash reaches anything routes/safety.js sends or says', () => {
  // Comments are stripped first: an em dash in a comment is prose for the next person
  // reading the code, which is the one place the rule does not apply.
  const fs = require('node:fs');
  const path = require('node:path');
  for (const f of ['routes/safety.js', 'services/moderationAlerts.js', 'services/emailService.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r/g, '');
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      // `[^:]` in front so a `https://` inside a string is not read as a comment.
      .map((line) => line.replace(/(^|[^:])\/\/.*$/, '$1'))
      .join('\n');
    const bad = code.split('\n')
      .map((line, i) => [i + 1, line])
      .filter(([, line]) => line.includes('—'));
    assert.deepStrictEqual(bad, [], `em dash in ${f} outside a comment: ${JSON.stringify(bad)}`);
  }
});


test('blocks: a value that COERCES to a user id is not a user id', async () => {
  // Both are silently WRONG ANSWERS rather than refusals, and on this control a wrong
  // answer is indistinguishable from a correct one at every call site.
  for (const bad of [true, ['5'], [5], {}, { id: 5 }, [], new Date()]) {
    await assert.rejects(() => blocks.isBlockedBetween(7, bad), /id/i,
      `${JSON.stringify(bad)} must not be read as a user id`);
  }
  assert.strictEqual(await blocks.isBlockedBetween(7, false), false, 'false still means nobody');
});

test('email: a rotated API key is picked up, not cached for the life of the process', async () => {
  const r = stubResend();
  try {
    await withEnv({ RESEND_API_KEY: 'old-key' }, async () => {
      emailService.resetClient();
      await emailService.sendEmail({ to: 'a@b.co', subject: 's', html: '<p>x</p>' });
    });
    await withEnv({ RESEND_API_KEY: 'new-key' }, async () => {
      await emailService.sendEmail({ to: 'a@b.co', subject: 's', html: '<p>x</p>' });
    });
    assert.deepStrictEqual(r.sends.map((s) => s.key), ['old-key', 'new-key'],
      'the second send used a stale client built from the previous key');
  } finally { r.restore(); emailService.resetClient(); }
});

test('email: the From header cannot be broken either', async () => {
  const r = stubResend();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      await emailService.sendEmail({
        to: 'a@b.co', subject: 's', html: '<p>x</p>',
        from: 'Flock <hello@flockcorp.com>\r\nBcc: evil@example.com',
      });
      assert.strictEqual(r.sends.length, 1);
      assert.ok(!/[\r\n]/.test(r.sends[0].payload.from),
        `from reached the provider as ${JSON.stringify(r.sends[0].payload.from)}`);
    });
  } finally { r.restore(); emailService.resetClient(); }
});


test('contacts: a fumbled form does not spend the anti-relay budget', async () => {
  // A flaw in the ROUND-2 FIX, found by re-reading it rather than by a failure.
  const S2 = safetyRoutes.__test;
  S2.resetContactWrites();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('COUNT(*)::int AS n FROM trusted_contacts')) return { rows: [{ n: 0 }] };
    if (sql.includes('INSERT INTO trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    return null;
  });
  try {
    // Fumble the form well past the ceiling. Nothing is stored by any of these.
    for (let i = 0; i < S2.MAX_CONTACT_WRITES_PER_HOUR + 5; i++) {
      const res = await call(safetyRoutes, 'POST', '/api/contacts', {
        name: 'Mum', phone: '5550100', email: 'not-an-address',
      });
      assert.strictEqual(res.status, 400, 'a bad address is a 400 throughout');
    }
    // The budget is untouched, so the contact they were trying to save saves.
    const ok = await call(safetyRoutes, 'POST', '/api/contacts', {
      name: 'Mum', phone: '5550100', email: 'mum@example.com',
    });
    assert.strictEqual(ok.status, 201, 'a refused write may not spend the budget');
  } finally { restore(); S2.resetContactWrites(); }
});

test('contacts: a write that does NOT land does not spend the budget either', async () => {
  const S2 = safetyRoutes.__test;
  S2.resetContactWrites();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('UPDATE trusted_contacts')) return { rows: [], rowCount: 0 };
    if (sql.includes('COUNT(*)::int AS n FROM trusted_contacts')) return { rows: [{ n: 0 }] };
    if (sql.includes('INSERT INTO trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    return null;
  });
  try {
    for (let i = 0; i < S2.MAX_CONTACT_WRITES_PER_HOUR + 5; i++) {
      const res = await call(safetyRoutes, 'PUT', '/api/contacts/999', {
        name: 'Mum', phone: '5550100', email: 'mum@example.com',
      });
      assert.strictEqual(res.status, 404);
    }
    const ok = await call(safetyRoutes, 'POST', '/api/contacts', {
      name: 'Mum', phone: '5550100', email: 'mum@example.com',
    });
    assert.strictEqual(ok.status, 201);
  } finally { restore(); S2.resetContactWrites(); }
});

test('contacts: the ceiling still bites on writes that DO land', async () => {
  // The control for both of the above. Moving the charge to the landing point
  // must not turn the limiter off.
  const S2 = safetyRoutes.__test;
  S2.resetContactWrites();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('COUNT(*)::int AS n FROM trusted_contacts')) return { rows: [{ n: 0 }] };
    if (sql.includes('INSERT INTO trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    return null;
  });
  try {
    for (let i = 0; i < S2.MAX_CONTACT_WRITES_PER_HOUR; i++) {
      const res = await call(safetyRoutes, 'POST', '/api/contacts', {
        name: 'Mum', phone: `55504${i}`, email: `v${i}@example.com`,
      });
      assert.strictEqual(res.status, 201, `write ${i} should have landed`);
    }
    const over = await call(safetyRoutes, 'POST', '/api/contacts', {
      name: 'Mum', phone: '5550499', email: 'v99@example.com',
    });
    assert.strictEqual(over.status, 429, 'the relay ceiling must still exist');
  } finally { restore(); S2.resetContactWrites(); }
});

test('blocks: a caller inside a transaction can check the block on the client it holds', async () => {
  // Recorded as a handoff, not fixed here.
  const realQuery = pool.query;
  let usedPool = false;
  pool.query = async () => { usedPool = true; return { rows: [] }; };
  const txCalls = [];
  const txClient = { query: async (t, p) => { txCalls.push({ t: String(t), p }); return { rows: [{ '?column?': 1 }] }; } };
  try {
    const blocked = await blocks.isBlockedBetween(7, 9, txClient);
    assert.strictEqual(blocked, true, 'the answer must come from the supplied client');
    assert.strictEqual(usedPool, false, 'a second connection must not be checked out');
    assert.strictEqual(txCalls.length, 1);
    assert.deepStrictEqual(txCalls[0].p, [7, 9], 'and the ids reach it normalized');

    txCalls.length = 0;
    await blocks.getInvisibleUserIds(9, txClient);
    assert.strictEqual(usedPool, false);
    assert.strictEqual(txCalls.length, 1, 'the set-based read takes a client too');
  } finally { pool.query = realQuery; }
});

// A fix whose loss nothing can detect is not a fix, it is a comment.

test('email: the shared predicate is the one every sender actually holds', () => {
  // "Imports emailService" is not the property that matters; USING its definition is.
  assert.strictEqual(S.EMAIL_RE, emailService.MAILABLE_RE,
    'routes/safety.js is matching addresses against something of its own again');
  assert.strictEqual(moderationAlerts.__testing.isMailable, emailService.isMailableAddress,
    'services/moderationAlerts.js is matching addresses against something of its own again');
});

test('email: the address rules hold at every boundary they claim', () => {
  const ok = (a) => emailService.isMailableAddress(a);
  // A one-character TLD does not exist.
  assert.strictEqual(ok('a@b.c'), false);
  assert.strictEqual(ok('a@b.co'), true);
  // The separators have to be excluded on BOTH sides of the @, not only on the
  // side the earlier test happened to exercise.
  assert.strictEqual(ok('a,b@c.co'), false, 'comma in the local part');
  assert.strictEqual(ok('a;b@c.co'), false, 'semicolon in the local part');
  assert.strictEqual(ok('<a>@b.co'), false, 'angle brackets in the local part');
  assert.strictEqual(ok('a"b@c.co'), false, 'quote in the local part');
  // RFC 5321 caps the whole path at 254 octets. Accepting more only moves the
  // rejection to the provider, which on this route means the moment it matters.
  assert.strictEqual(`${'a'.repeat(242)}@example.com`.length, 254, 'exactly on the limit');
  assert.strictEqual(ok(`${'a'.repeat(242)}@example.com`), true, '254 is allowed');
  assert.strictEqual(ok(`${'a'.repeat(243)}@example.com`), false, '255 is not');
  assert.strictEqual(ok(`${'a'.repeat(30)}@example.com`), true);
});

test('contacts: an over-long address is told it is too long, not that it looks wrong', () => {
  // Two problems, two messages, and the boundary between them has to sit exactly on the
  // RFC limit.
  const long = `${'a'.repeat(300)}@example.com`;
  assert.match(S.readContactFields({ name: 'Mum', phone: '5550100', email: long }).error, /too long/i);
  const at255 = `${'a'.repeat(255 - '@example.com'.length)}@example.com`;
  assert.strictEqual(at255.length, 255, 'one character over the RFC limit');
  assert.match(S.readContactFields({ name: 'Mum', phone: '5550100', email: at255 }).error, /too long/i);
});

test('blocks: an id that coerces to zero is refused like any other unusable one', async () => {
  // `0` and `'0'` are ABSENT by name.
  for (const bad of ['00', '0.0', ' 0 ', '-0.5', '0x0']) {
    await assert.rejects(() => blocks.isBlockedBetween(7, bad), /id/i, JSON.stringify(bad));
  }
});

test('blocks: the set-based read refuses an id it cannot use, like the pair check', async () => {
  // getInvisibleUserIds drives every roster, feed and fan-out filter in the app.
  for (const bad of [NaN, 'abc', 1.5, -3, true, ['5'], {}]) {
    await assert.rejects(() => blocks.getInvisibleUserIds(bad), /id/i, JSON.stringify(bad));
  }
  assert.deepStrictEqual(await blocks.getInvisibleUserIds(null), [], 'absent is still empty');
});

test('sos: one undeliverable contact does not stop the others, and is reported', async () => {
  // The mixed list, which is the realistic one: a working contact plus an old row
  // carrying an Apple private-relay placeholder.
  const r = stubResend();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) {
      return {
        rows: [
          { id: 1, contact_name: 'Mum', contact_email: 'mum@example.com' },
          { id: 2, contact_name: 'Dad', contact_email: 'dad@apple-signin.invalid' },
          { id: 3, contact_name: 'Sam', contact_email: null },
        ],
      };
    }
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 801 }] };
    return null;
  });
  const cap = captureConsole();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      const res = await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.deepStrictEqual(r.sends.map((s) => s.payload.to), ['mum@example.com'],
        'only the deliverable contact may be mailed');
      // ONE ROW PER CONTACT. Found by mutation: reverting the fan-out filter
      // alone does not change what the provider receives, because the shared
      // sender refuses the address a second time downstream. What it does
      // change is this list, which gains a DUPLICATE entry for the bad contact
      // (once from the skip loop, once from the settled loop) and a skipped
      // count that no longer adds up. The user reads "1 email sent, 2 contacts
      // skipped" against three contacts. Defence in depth is why the mutation
      // was invisible; the report is where it shows.
      assert.strictEqual(res.body.alerts.length, 3,
        'every contact appears exactly once in the report');
      assert.strictEqual(new Set(res.body.alerts.map((a) => a.contactName)).size, 3);
      assert.match(res.body.message, /Mum has been told/);
      assert.match(res.body.message, /2 contacts could not be reached/);
      assert.strictEqual(res.body.contactsAlerted, 1);
      const dad = res.body.alerts.find((a) => a.contactName === 'Dad');
      assert.ok(dad, 'the undeliverable contact must appear in the report');
      assert.strictEqual(dad.sent, false);
      assert.match(dad.reason, /cannot receive mail/i,
        'and the reason has to name the actual problem, not "no email"');
      const sam = res.body.alerts.find((a) => a.contactName === 'Sam');
      assert.strictEqual(sam.reason, 'no email', 'a missing address is still its own reason');
    });
  } finally { cap.restore(); r.restore(); restore(); emailService.resetClient(); }
});

test('share location: an undeliverable contact is skipped there too', async () => {
  // The sibling route keeps drifting from /alert (an earlier change found the same thing
  // about its failure response), so the property is pinned on both.
  const r = stubResend();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('FROM trusted_contacts')) {
      return {
        rows: [
          { id: 1, contact_name: 'Mum', contact_email: 'mum@example.com' },
          { id: 2, contact_name: 'Dad', contact_email: 'dad@unclaimed.invalid' },
        ],
      };
    }
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    return null;
  });
  const cap = captureConsole();
  try {
    await withEnv({ RESEND_API_KEY: 'k' }, async () => {
      emailService.resetClient();
      const res = await call(safetyRoutes, 'POST', '/api/share-location', { latitude: 40.7, longitude: -74 });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.deepStrictEqual(r.sends.map((s) => s.payload.to), ['mum@example.com']);
      assert.match(res.body.message, /1 skipped/);
    });
  } finally { cap.restore(); r.restore(); restore(); emailService.resetClient(); }
});

test('sos: the no-key path does not log a contact address either', async () => {
  // The masking test above ran with a key set, so it only ever exercised the
  // provider-error branch.
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('FROM emergency_alerts')) return { rows: [] };
    if (sql.includes('FROM trusted_contacts')) return { rows: [{ id: 1, contact_name: 'Mum', contact_email: 'patricia.oleary@example.com' }] };
    if (sql.includes('SELECT name FROM users')) return { rows: [{ name: 'Me' }] };
    if (sql.includes('INSERT INTO emergency_alerts')) return { rows: [{ id: 802 }] };
    return null;
  });
  const cap = captureConsole();
  let text;
  try {
    await withEnv({ RESEND_API_KEY: undefined }, async () => {
      emailService.resetClient();
      const res = await call(safetyRoutes, 'POST', '/api/alert', { latitude: 40.7, longitude: -74, includeLocation: true });
      assert.strictEqual(res.status, 502, 'with no key nothing is delivered and the user is told so');
    });
    text = cap.text();
  } finally { cap.restore(); restore(); emailService.resetClient(); }
  assert.ok(!text.includes('patricia.oleary@example.com'), `address logged in full:\n${text}`);
});

test('contacts: editing is throttled and charged the same way adding is', async () => {
  // PUT is the cheaper half of the churn: five slots edited in place needs no deletes and
  // no count check at all.
  const S2 = safetyRoutes.__test;
  S2.resetContactWrites();
  const { restore } = stubPool(async (sql) => {
    if (sql.includes('UPDATE trusted_contacts')) return { rows: [{ id: 1 }], rowCount: 1 };
    return null;
  });
  try {
    for (let i = 0; i < S2.MAX_CONTACT_WRITES_PER_HOUR; i++) {
      const res = await call(safetyRoutes, 'PUT', '/api/contacts/1', {
        name: 'Mum', phone: '5550100', email: `v${i}@example.com`,
      });
      assert.strictEqual(res.status, 200, `edit ${i} should have landed`);
    }
    const over = await call(safetyRoutes, 'PUT', '/api/contacts/1', {
      name: 'Mum', phone: '5550100', email: 'v99@example.com',
    });
    assert.strictEqual(over.status, 429, 'editing must be bounded, not just adding');
  } finally { restore(); S2.resetContactWrites(); }
});

test('alerting: the fallback line says the setting is NOT SET, not just that one exists', async () => {
  // Naming the variable is half the sentence.
  const h = alertHarness({ admins: [], alertEnv: undefined });
  try {
    await moderationAlerts.alertModerators(null, REPORT);
    const t = h.text();
    assert.match(t, /MODERATION_ALERT_EMAIL/);
    assert.match(t, /is not set/i, 'the state has to be nameable, not only the variable');
    assert.match(t, /fallback/i, 'and it has to say the address used was a last resort');
  } finally { h.restore(); }
});

test('alerting: a report id cannot break a log line into two', async () => {
  // reportId is normalized alongside every other field.
  const h = alertHarness({ admins: [], alertEnv: 'mods@flockcorp.com' });
  try {
    await moderationAlerts.alertModerators(null, { ...REPORT, reportId: '9\r\n[MODERATION] forged line' });
    for (const line of h.text().split('\n')) {
      assert.ok(!/forged line/.test(line) || /^\[MODERATION\] (New report|report) #/.test(line),
        `a report id opened a new log line: ${JSON.stringify(line)}`);
    }
  } finally { h.restore(); }
});
