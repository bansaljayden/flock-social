// Run: node --test (from backend/)

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const BACKEND = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(BACKEND, 'server.js'), 'utf8').replace(/\r\n/g, '\n');

const APP_WIDE = '(app-wide)';

// server.js counts in this process's memory, so every ceiling below resets on a deploy and is
// per instance. keyKind is 'ip' only where the caller has no account yet: a school shares one.
const MINUTE = 60 * 1000;
const LIMITERS = [
  // The sum of every other row's 15-minute allowance, rounded up to the next hundred.
  { name: 'globalBackstopLimiter', windowMs: 15 * MINUTE, max: 11600, keyKind: 'account', message: 'Too many requests, please try again later', mounts: [APP_WIDE] },
  {
    name: 'apiLimiter', windowMs: 15 * MINUTE, max: 3000, keyKind: 'ip', message: 'Too many requests, please try again later',
    mounts: [
      '/api/auth',
      '/api/flocks', '/api/guest', '/api/badge', '/api/sensors', '/api/checkin',
      '/api/waitlist', '/api/public', '/api/users', '/api', '/api/stories',
      '/api/friends', '/api/safety', '/api/crowd', '/api/feedback', '/api/weather',
      '/api/budget', '/api/billing', '/api/events', '/api/entitlements',
      '/api/notifications', '/api/admin', '/api/availability', '/api/calendar',
    ],
  },
  // The only bound on the bcrypt compare, which spends the one thread.
  { name: 'authLimiter', windowMs: MINUTE, max: 10, keyKind: 'ip', message: 'Too many tries from this network. Wait a minute and try again.', mounts: ['/api/auth'] },
  { name: 'venueSearchLimiter', windowMs: MINUTE, max: 120, keyKind: 'ip', message: 'Too many venue searches, please try again later', mounts: ['/api/venues'] },
  { name: 'venueNameLimiter', windowMs: MINUTE, max: 60, keyKind: 'ip', message: 'Too many requests, please try again later', mounts: ['/api/venues/public-name'] },
  { name: 'imageSpendLimiter', windowMs: MINUTE, max: 10, keyKind: 'account', message: 'Slow down a moment.', mounts: [APP_WIDE] },
  { name: 'aiLimiter', windowMs: MINUTE, max: 30, keyKind: 'account', message: 'Too many AI requests, please slow down', mounts: ['/api/ai'] },
  { name: 'proLimiter', windowMs: MINUTE, max: 30, keyKind: 'account', message: 'Too many requests. Wait a minute and try again.', mounts: ['/api/pro', '/api/venue-billing'] },
  { name: 'advisorLimiter', windowMs: MINUTE, max: 20, keyKind: 'account', message: 'Too many advisor requests, please slow down', mounts: ['/api/venue/advisor'] },
  { name: 'advisorQuestionLimiter', windowMs: 60 * MINUTE, max: 10, keyKind: 'account', message: 'That is a lot of questions in one hour. Give it a little while and ask again.', mounts: [APP_WIDE] },
  { name: 'venueDashboardLimiter', windowMs: MINUTE, max: 120, keyKind: 'account', message: 'Too many dashboard requests, please slow down', mounts: ['/api/venue-dashboard'] },
  { name: 'venueProfileLimiter', windowMs: MINUTE, max: 30, keyKind: 'account', message: 'Too many profile requests, please slow down', mounts: ['/api/venue-profile'] },
  { name: 'tablesPublicLimiter', windowMs: MINUTE, max: 120, keyKind: 'account', message: 'Too many table lookups, please slow down', mounts: ['/api/sensors/tables/summaries', '/api/sensors/:placeId/tables/summary'] },
  { name: 'digestOptOutLimiter', windowMs: MINUTE, max: 20, keyKind: 'ip', message: 'Too many requests, please try again later', mounts: ['/api/venue-digest', '/api/unsubscribe', '/api/key-approval'] },
  { name: 'contactLookupLimiter', windowMs: 60 * MINUTE, max: 100, keyKind: 'ip', message: 'That is a lot of contact checks from this network. Try again in an hour.', mounts: ['/api/friends/find-by-phone'] },
  { name: 'clientCrashLimiter', windowMs: 60 * MINUTE, max: 10, keyKind: 'ip', message: 'That is a lot of crash reports from here in one hour. Try again later.', mounts: ['/api/client-crash'] },
];

// Only the backstop covers these: the webhooks are signed or hold a shared secret and a
// refused event is lost, and the health answer is cached.
const UNLIMITED_MOUNTS = ['/api/stripe-webhook', '/api/revenuecat', '/api/email-events', '/api/health'];

// ── Reading server.js ───────────────────────────────────────────────────────

// Module-scope `const NAME = <expr>;` on one line, evaluated. Enough for the
// three literals the limiter options refer to by name.
function moduleConst(name) {
  const m = new RegExp(`^const ${name} = (.+);$`, 'm').exec(SRC);
  if (!m) return undefined;
  try { return Function(`"use strict"; return (${m[1]});`)(); } catch { return undefined; }
}

// Evaluate an options-object expression, resolving any bare identifiers in it against
// server.js's own module constants.
function evalOption(expr) {
  try { return Function('"use strict"; return (' + expr + ');')(); } catch { /* names to resolve */ }

  const names = [...new Set(expr.match(/[A-Za-z_$][\w$]*/g) || [])]
    .filter((n) => !['true', 'false', 'null', 'undefined'].includes(n));
  const values = names.map(moduleConst);
  try {
    return Function('"use strict"; return function(' + names.join(',') + '){ return (' + expr + '); }')()(...values);
  } catch {
    return undefined;
  }
}

function readLimiters() {
  const out = [];
  const NEEDLE = 'rateLimit({';
  for (let at = SRC.indexOf(NEEDLE); at !== -1; at = SRC.indexOf(NEEDLE, at + 1)) {
    const open = at + NEEDLE.length - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < SRC.length; i++) {
      if (SRC[i] === '{') depth++;
      else if (SRC[i] === '}') { depth--; if (depth === 0) { close = i; break; } }
    }
    assert.notStrictEqual(close, -1, 'unbalanced rateLimit({ ... }) in server.js');
    const body = SRC.slice(open + 1, close);

    // The binding is the nearest `const NAME =` above this call.
    const before = SRC.slice(0, at);
    const decl = /const ([A-Za-z_$][\w$]*) =(?![\s\S]*const [A-Za-z_$][\w$]* =)/.exec(before)
      || [...before.matchAll(/const ([A-Za-z_$][\w$]*) =/g)].pop();
    assert.ok(decl, `a rateLimit({ ... }) at offset ${at} is not assigned to a const`);

    const pick = (key) => {
      const m = new RegExp(`^\\s*${key}:\\s*([^\\n]+?),\\s*$`, 'm').exec(body);
      return m ? m[1] : undefined;
    };
    const msg = /message:\s*\{\s*error:\s*([\s\S]+?)\s*\}/.exec(body);

    out.push({
      name: decl[1],
      windowMs: evalOption(pick('windowMs') || ''),
      max: evalOption(pick('max') || ''),
      message: msg ? evalOption(msg[1]) : undefined,
      hasKeyGenerator: /keyGenerator:/.test(body),
      body,
    });
  }
  return out;
}

// Every `app.use('/path', ...)` / `app.get('/path', ...)` with a literal path, in source
// order, plus the rest of that line so a limiter name can be spotted in it.
function readMounts() {
  const out = [];
  const RE = /^app\.(use|get|post|put|patch|delete|all)\('([^']+)',(.*)$/gm;
  for (const m of SRC.matchAll(RE)) out.push({ verb: m[1], path: m[2], args: m[3] });
  return out;
}

const declared = readLimiters();
const mounts = readMounts();
const byName = new Map(LIMITERS.map((l) => [l.name, l]));

// ── 1. Every limiter is listed, and the row is true ─────────────────────────

test('LIMITERS names exactly the rate limiters server.js declares', () => {
  assert.deepStrictEqual(declared.map((d) => d.name).sort(), LIMITERS.map((l) => l.name).sort());
});

test('every row states the windowMs, max, message and key kind server.js actually uses', () => {
  for (const d of declared) {
    const { windowMs, max, message, keyKind } = byName.get(d.name);
    assert.deepStrictEqual(
      { windowMs: d.windowMs, max: d.max, message: d.message, keyKind: d.hasKeyGenerator ? 'account' : 'ip' },
      { windowMs, max, message, keyKind }, d.name);
  }
});

// ── 2. No mount may land with no ceiling and no argument ────────────────────

const names = (m, limiter) => new RegExp(`\\b${limiter}\\b`).test(m.args);

test('every mounted path in server.js either names a limiter or is on the unlimited list', () => {
  const uncovered = mounts.filter((m) => !UNLIMITED_MOUNTS.includes(m.path) && !LIMITERS.some((l) => names(m, l.name)));
  assert.deepStrictEqual(uncovered.map((m) => `app.${m.verb}('${m.path}', ...)`), []);
});

test('every row is mounted where it says it is', () => {
  for (const row of LIMITERS) {
    for (const p of row.mounts) {
      const found = p === APP_WIDE
        ? new RegExp(`app\\.use\\([^'\\n]*\\b${row.name}\\b`).test(SRC)
        : mounts.some((m) => m.path === p && names(m, row.name));
      assert.ok(found, `server.js does not mount ${row.name} on ${p}`);
    }
  }
});

// ── 3. The backstop has to be a backstop ────────────────────────────────────

test('the backstop allows at least as much as everything it backs', () => {
  const backstop = byName.get('globalBackstopLimiter');
  assert.ok(backstop, 'there is no app-wide backstop limiter. Before one existed, /api/revenuecat, '
    + '/api/email-events, GET /api/health and every unmatched path had no ceiling at all.');

  // Deliberately the sum of everything, with no cleverness about which limiters sit
  // behind which.
  const lanes = LIMITERS.filter((l) => l !== backstop);
  const perWindow = (l) => Math.round(l.max * (backstop.windowMs / l.windowMs));
  const sum = lanes.reduce((t, l) => t + perWindow(l), 0);

  assert.ok(backstop.max >= sum,
    `the backstop allows ${backstop.max} per ${backstop.windowMs / 60000} minutes, and the limiters `
    + `it backs allow ${sum} between them:\n`
    + lanes.map((l) => `    ${l.name.padEnd(24)} ${String(l.max).padStart(5)} / ${l.windowMs / 60000}min  = ${perWindow(l)}`).join('\n')
    + '\n\nA backstop below that sum is not a backstop — it is a new, tighter ceiling that starts '
    + 'refusing callers every per-route limiter was built to allow, and it does it invisibly '
    + 'because the 429 comes from a limiter nobody was looking at. Either raise the backstop to '
    + 'the new sum and say in its row why, or lower the limiter you just added.');

  // And not far above it either: a backstop several times the sum is a number
  // nobody derived, which is the thing its row claims it is not.
  assert.ok(backstop.max <= sum * 1.5,
    `the backstop allows ${backstop.max} against a derived sum of ${sum}. Its row says the number IS `
    + 'that sum, rounded up. Keep them close, or the row is telling a story about how the number was '
    + 'picked rather than describing it.');
});

test('the backstop runs before the body parsers, and reuses billedImageKey rather than restating it', () => {
  const mountAt = SRC.indexOf('app.use(globalBackstopLimiter);');
  const parserAt = SRC.indexOf('const JSON_BODY_ENVELOPE_BYTES');
  assert.ok(mountAt > 0, 'globalBackstopLimiter is declared but never mounted');
  assert.ok(mountAt < parserAt,
    'the backstop is mounted AFTER the body parsers. That is the one thing it can do that no other '
    + 'limiter here can: express.json has already read the body by the time a per-route limiter runs, '
    + 'so only a refusal from up there actually stops the read. Moved below them it becomes a '
    + 'duplicate of apiLimiter.');

  const decl = /const globalBackstopLimiter = [\s\S]*?\n\}\);/.exec(SRC);
  assert.ok(decl, 'globalBackstopLimiter is no longer a single rateLimit declaration');
  assert.match(decl[0], /keyGenerator: \(req\) => billedImageKey\(req\)/,
    'the backstop derives its own key instead of reusing billedImageKey. billedImageKey\'s own comment '
    + 'is about exactly this: two readings of the Authorization header in one file disagree on '
    + '`Bearer <token> junk`, and a caller who can pick which bucket they land in by adding a space to '
    + 'their own header is not metered by account at all.');
});

test('nothing cors answers or refuses gets past the backstop, because the backstop is mounted first', async () => {
  // cors defaults preflightContinue to false, so it writes 204 and ends the request on
  // its own line.
  const cors = require('cors');
  const ALLOWED = 'https://flockcorp.com';

  // server.js's own predicate and callback shape, so this measures the real
  // arrangement rather than a friendlier one.
  const corsMw = cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (origin === ALLOWED) return callback(null, true);
      return callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
  });

  // The exemption server.js declares, restated here only so the two arrangements
  // below differ in ONE thing: where the counter is mounted.
  const isPreflightFromAllowedOrigin = (req) => req.method === 'OPTIONS'
    && typeof req.headers['access-control-request-method'] === 'string'
    && req.headers.origin === ALLOWED;

  async function measure(backstopFirst) {
    const app = express();
    let counted = 0;
    const backstop = (req, _res, next) => {
      if (!isPreflightFromAllowedOrigin(req)) counted++;
      next();
    };
    if (backstopFirst) app.use(backstop);
    app.use(corsMw);
    if (!backstopFirst) app.use(backstop);
    app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));
    // Stands in for Sentry.setupExpressErrorHandler + the handler below it.
    let captured = 0;
    app.use((err, _req, res, _next) => { captured++; res.status(500).json({ error: String(err.message) }); });

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const seen = {};
    try {
      for (const [label, path, init] of [
        ['plain GET, no Origin at all', '/api/nothing-here', {}],
        ['GET from the real web origin', '/api/nothing-here', { headers: { origin: ALLOWED } }],
        ['GET carrying an Origin the allowlist refuses', '/api/nothing-here',
          { headers: { origin: 'https://evil.example' } }],
        ['a preflight from the real web origin', '/api/anything',
          { method: 'OPTIONS', headers: { origin: ALLOWED, 'access-control-request-method': 'POST' } }],
        ['a preflight from an origin the allowlist refuses', '/api/anything',
          { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } }],
        ['a bare OPTIONS that is not a preflight', '/api/anything', { method: 'OPTIONS' }],
      ]) {
        counted = 0;
        await fetch(base + path, init);
        seen[label] = counted;
      }
    } finally {
      await new Promise((r) => server.close(r));
    }
    return { seen, captured };
  }

  const after = await measure(false);   // where it was
  const before = await measure(true);   // where it is now

  // The bug, stated as a measurement rather than an argument.
  assert.equal(after.seen['GET carrying an Origin the allowlist refuses'], 0,
    'this assertion documents the OLD arrangement; if it no longer holds, cors has stopped '
    + 'short-circuiting and the rest of this test needs rewriting rather than trusting.');
  assert.ok(after.captured > 0,
    'a refused origin is supposed to reach the error handler, which is what made it expensive');

  // And what the mount order buys.
  for (const label of [
    'plain GET, no Origin at all',
    'GET from the real web origin',
    'GET carrying an Origin the allowlist refuses',
    'a preflight from an origin the allowlist refuses',
    'a bare OPTIONS that is not a preflight',
  ]) {
    assert.equal(before.seen[label], 1,
      `"${label}" was not counted by the backstop. Everything Express sees has to pass it, or the `
      + 'ceiling is a ceiling over the paths somebody remembered.');
  }
  assert.equal(before.seen['a preflight from the real web origin'], 0,
    'an allowed-origin preflight is the one deliberate exemption: it carries no Authorization '
    + 'header, so it keys to addr:, and a bar full of Capacitor clients would then share one '
    + '8,500 bucket for a request cors answers in constant time without reading a body.');

  // Finally, the source order that makes it true in the real file.
  const backstopAt = SRC.indexOf('app.use(globalBackstopLimiter);');
  const corsAt = SRC.indexOf('app.use(cors(');
  assert.ok(backstopAt > 0 && corsAt > 0, 'the backstop or the cors mount has been renamed');
  assert.ok(backstopAt < corsAt,
    'globalBackstopLimiter is mounted AFTER cors again. cors answers preflights itself and turns a '
    + 'disallowed Origin into next(err), so everything it decides skips the limiter entirely, '
    + 'including the Sentry capture, which is the expensive half.');

  const decl = /const globalBackstopLimiter = [\s\S]*?\n\}\);/.exec(SRC);
  assert.match(decl[0], /skip: \(req\) => req\.method === 'OPTIONS'[\s\S]*?isAllowedOrigin\(req\.headers\.origin\)/,
    'the backstop no longer exempts the allowed-origin preflight, or exempts something wider. '
    + 'Wider than that and a caller picks their own exemption with a request header.');
});

test('the backstop key function answers every hostile Authorization header without throwing', () => {
  // billedImageKey is lifted from the file rather than restated, for the reason its own
  // comment gives.
  const fn = /function billedImageKey\(req\) \{[\s\S]*?\n\}/.exec(SRC);
  assert.ok(fn, 'billedImageKey is gone; the backstop has no key to compute');
  const jwt = require('jsonwebtoken');
  const billedImageKey = Function('jwt', 'TOKEN_ALGORITHMS',
    `"use strict"; ${fn[0]}; return billedImageKey;`)(jwt, ['HS256']);

  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-for-key-derivation';
  try {
    const hostile = [
      {},
      { authorization: '' },
      { authorization: 'Bearer' },
      { authorization: 'Bearer ' },
      { authorization: 'Bearer  ' },
      { authorization: 'Bearer null' },
      { authorization: 'Bearer ' + 'A'.repeat(200000) },
      { authorization: 'Bearer a.b.c' },
      { authorization: 'bearer lowercase' },
      { authorization: 'Basic ' + Buffer.from('a:b').toString('base64') },
      // Node joins duplicate Authorization headers with ', '.
      { authorization: 'Bearer one, Bearer two' },
      { authorization: 'Bearer  �' },
      { authorization: 'Bearer ' + jwt.sign({ userId: 'not-an-integer' }, 'test-secret-for-key-derivation') },
      { authorization: 'Bearer ' + jwt.sign({ userId: 7 }, 'the-wrong-secret') },
    ];
    for (const headers of hostile) {
      for (const ip of ['203.0.113.9', undefined]) {
        const key = billedImageKey({ headers, ip });
        assert.equal(typeof key, 'string',
          `billedImageKey returned ${typeof key} for ${JSON.stringify(headers)}. express-rate-limit `
          + 'buckets on this value, and a non-string key is a bucket nobody can reason about.');
      }
    }
    // And the one input that must NOT fall through to the address bucket.
    const good = jwt.sign({ userId: 7 }, 'test-secret-for-key-derivation');
    assert.equal(billedImageKey({ headers: { authorization: `Bearer ${good}` }, ip: '203.0.113.9' }), 'user:7');
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
});

// ── 4. One request, one unit ────────────────────────────────────────────────

test('one request charges a limiter exactly one unit, whatever the mount order or the spelling', async () => {
  const fn = /function countOncePerRequest\(limiter, label\) \{[\s\S]*?\n\}/.exec(SRC);
  assert.ok(fn, 'countOncePerRequest is gone from server.js. Without it, `app.use(\'/api\', apiLimiter, router)` '
    + 'charges every request that falls through it, and the shared 3000/15min bucket drains at one to '
    + 'four units per request depending on which route was asked for.');
  const countOncePerRequest = Function(`"use strict"; ${fn[0]}; return countOncePerRequest;`)();

  // And apiLimiter has to actually BE wrapped in it.
  const wrapped = /const apiLimiter = countOncePerRequest\(/.test(SRC);
  assert.ok(wrapped,
    'apiLimiter is no longer wrapped in countOncePerRequest, so it charges once per mount it '
    + 'falls through rather than once per request.');

  const app = express();
  let charged = 0;
  const raw = (_req, _res, next) => { charged++; next(); };
  const limiter = wrapped ? countOncePerRequest(raw, 'apiLimiter') : raw;
  const fallthrough = () => { const r = express.Router(); r.use((_q, _s, n) => n()); return r; };

  for (const m of mounts.filter((x) => x.verb === 'use')) {
    if (/\bapiLimiter\b/.test(m.args)) app.use(m.path, limiter, fallthrough());
    else app.use(m.path, fallthrough());
  }
  app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;

  const probes = [
    ...new Set(mounts.filter((m) => m.verb === 'use').map((m) => `${m.path}/probe`)),
    '/api/nothing-here',
    '/api//users//me',            // doubled separators reach the same handlers
    '/api/users%2fme',            // an encoded separator
    '/api/users/',                // a trailing slash
    '/api/users/../users/me',     // dot segments, normalised by the client
    '/api/users/me?next=/api/x',  // a query string that looks like a path
  ];
  try {
    for (const p of probes) {
      for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST']) {
        charged = 0;
        await fetch(`http://127.0.0.1:${port}${p}`, { method });
        assert.strictEqual(charged, 1,
          `${method} ${p} charged apiLimiter ${charged} times for ONE request.\n`
          + (charged > 1
            ? 'The bare /api catch-alls match every path under /api, so a request they have no route '
              + 'for charges on the way through and then charges again at its real mount. That makes '
              + 'the enforced ceiling depend on mount order, makes the busiest product routes the most '
              + 'expensive ones, and leaves /api/users as the cheapest lane in the app, which is '
              + 'where enumeration goes.'
            : 'Zero is the worse direction. countOncePerRequest marks the request with a Symbol on the '
              + 'first pass and skips the limiter on every later one, so a spelling that reaches a '
              + 'handler while carrying that mark already, or that routes around every apiLimiter '
              + 'mount and still gets served, is a free lane through the ceiling.'));
      }
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── 5. The address every ip-keyed row rests on ──────────────────────────────

// Every `keyKind: 'ip'` row above is worth exactly what req.ip is worth, and req.ip is
// decided by one line: `app.set('trust proxy', 1)`.
test('trust proxy is set so req.ip is the address the platform appended, not one the caller chose', async () => {
  assert.match(SRC, /^app\.set\('trust proxy', 1\);$/m,
    'server.js no longer trusts exactly one forwarding hop. Every keyKind:\'ip\' row in the limiter '
    + 'inventory rests on this line.');

  const app = express();
  app.set('trust proxy', 1);
  app.get('/', (req, res) => res.json({ ip: req.ip }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;

  const REAL = '203.0.113.9'; // what Railway's edge appends
  try {
    for (const [label, xff] of [
      ['edge appended the client', REAL],
      ['client spoofed a prefix', `1.2.3.4, ${REAL}`],
      ['client spoofed many hops', `9.9.9.9, 8.8.8.8, 7.7.7.7, ${REAL}`],
    ]) {
      const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-forwarded-for': xff } });
      const { ip } = await res.json();
      assert.strictEqual(ip, REAL,
        `${label}: req.ip came back as ${ip}. The LAST entry in X-Forwarded-For is the only one a `
        + 'client cannot write, because our proxy appends it after everything they sent.');
    }
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('the socket handshake derives the client address the same way Express does', () => {
  // socketClientIp has to land on the same hop or socketConnections is metering a
  // different population.
  const fn = /function socketClientIp\(socket\) \{[\s\S]*?\n\}/.exec(SRC);
  assert.ok(fn, 'socketClientIp is gone; the socket connection limiter has no client address to key on');
  assert.match(fn[0], /hops\[hops\.length - 1\]/,
    'socketClientIp no longer takes the LAST forwarded hop. Taking the first is taking the one the '
    + 'client wrote; taking none is putting every user behind Railway\'s proxy into one 10-per-minute '
    + 'bucket, where one reconnect loop locks everybody out.');
});
