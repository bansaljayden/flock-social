require('./instrument'); // Sentry — must load before everything else (B3)
// config/database.js pins every Postgres session to UTC because the naive
// TIMESTAMP columns (flocks.event_time, every created_at in the bootstrap
// schema) hold UTC wall-clock. The other half of that contract is this
// process: node-pg reads a naive TIMESTAMP back in the process's own zone, so
// under America/New_York a plan made for 7 PM came back for 11 PM, which is
// what every local stack that forgot TZ=UTC filmed. The same zone shifted the
// reschedule guard's "before it was created" test by the offset, scored the
// pre-event crowd alert at the wrong hour, cut the time-to-close figure short,
// and in the evening put tomorrow's date on each day of Roost's week ahead
// (services/advisorFacts.js reads the venue's day off local getters and
// writes it with toISOString). Railway runs in UTC, so production never saw
// any of it; that was a fact about a hosting image, not about this code. Set
// right after Sentry, which must stay the first require, and before any module
// that reads a Date. It also overrules a TZ in backend/.env, which instrument.js
// has already loaded.
process.env.TZ = 'UTC';
require('dotenv').config();
console.log('DATABASE_URL:', process.env.DATABASE_URL ? '[configured]' : '[missing]');

// During the outage that nearly compounded the incident twice.
const RAILWAY_DB_HOST_RE = /\.(rlwy\.net|railway\.app|railway\.internal)$/i;

function railwayDatabaseHost() {
  if (process.env.PGHOST && RAILWAY_DB_HOST_RE.test(process.env.PGHOST.trim())) {
    return process.env.PGHOST.trim();
  }
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    return host && RAILWAY_DB_HOST_RE.test(host) ? host : null;
  } catch (_) {
    // Unparseable URL (a password with reserved characters, say): fall back to matching
    // the raw string.
    return /\.(rlwy\.net|railway\.app|railway\.internal)/i.test(url) ? '(unparseable URL with a Railway host)' : null;
  }
}

if (process.env.NODE_ENV !== 'production'
    && process.env.I_UNDERSTAND_THIS_IS_PRODUCTION !== '1') {
  const railwayHost = railwayDatabaseHost();
  if (railwayHost) {
    console.error(
      `REFUSING TO START: NODE_ENV is "${process.env.NODE_ENV || '(unset)'}" but the database host is "${railwayHost}" — a Railway host, almost certainly the production database.\n` +
      'Booting server.js runs migrations against whatever DATABASE_URL points at.\n\n' +
      'To develop locally: edit backend/.env so DATABASE_URL (and PGHOST) point at a local Postgres.\n' +
      'To run against Railway on purpose (restore drill, staging boot): re-run with I_UNDERSTAND_THIS_IS_PRODUCTION=1.\n' +
      'Taking a backup does not need the flag: `node scripts/dump-db.js` never boots the server.'
    );
    process.exit(1);
  }
}

// Fail fast if JWT_SECRET is missing — without it every jwt.sign/verify throws at request
// time (opaque 500s).
if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.error('FATAL: JWT_SECRET is not set. Refusing to start.');
    process.exit(1);
  }
  console.warn('WARNING: JWT_SECRET is not set — auth endpoints will fail until it is configured.');
}

// CAN THIS SERVER REACH A PERSON? Four services mail operational alerts and
// every one of them takes its recipient from MODERATION_ALERT_EMAIL: the
// collection heartbeat, the cost heartbeat, moderation reports and the Places
// outage alarm. Each discovers the variable is missing at the exact moment it
// needs to shout, logs one line into the same stream nobody was reading, and
// gives up. That is how Google Places stayed broken for five days in
// September while the log recorded every failure.
{
  const opsAlertTo = String(process.env.MODERATION_ALERT_EMAIL || '')
    .split(',').map((a) => a.trim()).filter((a) => a.includes('@'));
  console.log('MODERATION_ALERT_EMAIL:', opsAlertTo.length
    ? `[configured, ${opsAlertTo.length} recipient(s)]`
    : '[missing — NO operational alert can reach anybody: heartbeats, cost warnings, moderation reports, Places outages]');
}

const express = require('express');
const Sentry = require('@sentry/node');
const http = require('http');
const util = require('node:util');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
// Used by the billed-image limiter below to name the ACCOUNT behind a request
// before any router's authenticate middleware has run. TOKEN_ALGORITHMS comes
// from middleware/auth.js rather than being written out again, for the same
// reason the socket's session revalidator imports it: two places that verify
// the same token must not be able to accept different algorithms.
const jwt = require('jsonwebtoken');

const { authenticateSocket, TOKEN_ALGORITHMS } = require('./middleware/auth');
// Production crash-looped on a ReferenceError the moment boot() ran.
const pool = require('./config/database');
// CHAT_IMAGE_MAX_BYTES is the ceiling the socket handler enforces on a chat photo's data:
// URL.
const { registerHandlers, CHAT_IMAGE_MAX_BYTES, checkInboundImage } = require('./sockets/handlers');

// Route imports
const authRoutes = require('./routes/auth');
const flockRoutes = require('./routes/flocks');
const messageRoutes = require('./routes/messages');
const userRoutes = require('./routes/users');
const venueRoutes = require('./routes/venues');
const venueSearchRoutes = require('./routes/venueSearch');
const storyRoutes = require('./routes/stories');
const friendRoutes = require('./routes/friends');
const safetyRoutes = require('./routes/safety');
const crowdRoutes = require('./routes/crowd');
const feedbackRoutes = require('./routes/feedback');
const weatherRoutes = require('./routes/weather');
const budgetRoutes = require('./routes/budget');
const billingRoutes = require('./routes/billing');
const eventRoutes = require('./routes/events');
const aiRoutes = require('./routes/ai');
const notificationRoutes = require('./routes/notifications');
const waitlistRoutes = require('./routes/waitlist');
const publicCrowdRoutes = require('./routes/publicCrowd');
const adminRoutes = require('./routes/admin');
const venueProfileRoutes = require('./routes/venueProfile');
const venueDashboardRoutes = require('./routes/venueDashboard');
const advisorRoutes = require('./routes/advisor');
const availabilityRoutes = require('./routes/availability');
const calendarRoutes = require('./routes/calendar');
const sensorRoutes = require('./routes/sensors');
const checkinRoutes = require('./routes/checkin');
const moderationRoutes = require('./routes/moderation');
const revenuecatRoutes = require('./routes/revenuecat');
const entitlementsRoutes = require('./routes/entitlements');

// The policy, in two lines (pinned by __tests__/observability.test.js): *
// unhandledRejection -> log a loud structured line and KEEP SERVING.
process.on('unhandledRejection', (reason) => {
  // A non-Error reason (a thrown string, a bare object) has no stack, so it is inspected
  // in full rather than String()-flattened into '[object Object]'.
  const detail = reason instanceof Error
    ? (reason.stack || `${reason.name}: ${reason.message}`)
    : `non-Error rejection: ${util.inspect(reason, { depth: 4, breakLength: 120 })}`;
  console.error(`[unhandledRejection] kept alive — a floating promise is missing its .catch()\n${detail}`);
  Sentry.captureException(reason instanceof Error ? reason : new Error(String(reason)));
});

// A monitor NEVER prevents the exit — it runs just before Node's default (or
// Sentry's) fatal handling, whatever that turns out to be.
process.on('uncaughtExceptionMonitor', (err, origin) => {
  console.error(
    `[uncaughtException] ${origin} — process will exit; Railway restarts it on a clean state\n` +
    `${(err && err.stack) || util.inspect(err)}`
  );
});

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

// The money watch reads the window and alerts on a burst (utils/serverFault.js,
// services/serverFaultAlert.js).
const { faultMiddleware, installConsoleHook, recordJobRun } = require('./utils/serverFault');
installConsoleHook();
app.use(faultMiddleware);

//   /api/revenuecat    signed webhook, mounted with no limiter
//   /api/email-events  signed webhook, mounted with no limiter
//   GET /api/health    mounted before any limiter exists
//   every unmatched path, which falls through to the 404 handler below
//
// The last one is the real hole and it is not a mount, which is why reading the
// mount list never found it. `GET /x` matches no router, so it passes CORS,
// helmet, the HTTPS gate and the body parsers and is answered 404 — with no
// counter anywhere having moved. A caller could spend every per-route ceiling
// in full and then keep going indefinitely against a URL that does not exist.
//
// This also answers a question the per-route limiters cannot: a caller who
// spreads traffic across the routers does more total work than any single
// limiter permits, because they are separate buckets. apiLimiter is better than
// it looks here (ONE instance across ~25 mounts, so those genuinely share one
// bucket) but /api/auth, /api/venues, /api/ai, /api/venue-profile,
// /api/venue-dashboard, /api/venue/advisor and the two unsubscribe paths each
// hold their own.
//
//   apiLimiter              3000 / 15 min  = 3000
//   authLimiter               10 / min     =  150
//   venueSearchLimiter       120 / min     = 1800
//   imageSpendLimiter         10 / min     =  150
//   aiLimiter                 30 / min     =  450
//   advisorLimiter            20 / min     =  300
//   advisorQuestionLimiter    10 / hour    =    3
//   venueDashboardLimiter    120 / min     = 1800
//   venueProfileLimiter       30 / min     =  450
//   digestOptOutLimiter       20 / min     =  300
//   proLimiter                30 / min     =  450
//   clientCrashLimiter        10 / hour    =    3
//   tablesPublicLimiter      120 / min     = 1800
//
//   * ANY request carrying an Origin the allowlist does not hold. The origin
//     callback below hands `new Error('Not allowed by CORS')` to next(), which
//     jumps straight to the error handlers at the bottom of the file, past
//     every mount, past this limiter, past everything.
const GLOBAL_BACKSTOP_WINDOW_MS = 15 * 60 * 1000;
const GLOBAL_BACKSTOP_MAX = 10700;

const isDev = process.env.NODE_ENV === 'development';

const globalBackstopLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: GLOBAL_BACKSTOP_WINDOW_MS,
  max: GLOBAL_BACKSTOP_MAX,
  keyGenerator: (req) => billedImageKey(req),
  // The allowed-origin preflight, and nothing else.
  skip: (req) => req.method === 'OPTIONS'
    && typeof req.headers['access-control-request-method'] === 'string'
    && isAllowedOrigin(req.headers.origin),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
  // This limiter answers BEFORE the cors middleware below, which is the whole
  // point of its position: it has to be able to refuse a request without the
  // body ever being read. The cost is that its 429 would otherwise carry no
  // Access-Control-Allow-Origin, so a browser refuses to let the page read it
  // and the fetch rejects as a network error instead. The guest invite page
  // then shows its generic failure, whose copy says the link is probably fine
  // and to try again, which is the one piece of advice that makes a rate limit
  // worse. The per-route apiLimiter is mounted after cors and never had this
  // problem, which is why only this one lane was mis-told.
  handler: (req, res, _next, options) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    res.status(options.statusCode).json(options.message);
  },
});

app.use(globalBackstopLimiter);

// This API answers in JSON and almost nothing else, and JSON is the most
// compressible payload there is: repeated key names on every row, long runs of
// ASCII, no entropy. GET /api/flocks with a realistic roster, the DM inbox, a
// venue search result and a chat page all shrink by six to ten times. On the
// LTE connection the product is actually used over, that is the difference
// between one round trip and several, on every screen.
//
//   * Nothing in this app streams. There is no text/event-stream route and no
//     res.write() anywhere outside a completed res.json, so the buffering
//     compression does cannot stall a response that was meant to arrive in
//     pieces. (That is checked, not assumed: grep res.write across routes/.)
const compression = require('compression');
app.use(compression({
  // Below this, the gzip header and trailer cost more than the saving and the CPU is
  // spent for nothing.
  threshold: 1024,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  },
}));

const allowedOrigins = [
  process.env.FRONTEND_URL || 'http://localhost:3000',
  'http://localhost:5173', // Vite dev server
  // The real domain. Added ahead of the DNS cutover so the app at
  // flockcorp.com/app works the moment the domain resolves — without this the
  // new origin is blocked and every API call fails.
  'https://flockcorp.com',
  'https://www.flockcorp.com',
  // Capacitor native app shell origins (iOS uses capacitor://localhost, Android uses
  // http(s)://localhost).
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'https://localhost',
];

// A third, tighter regex would be the same bet a third time.
//
// So the allowlist is now EXACT HOSTS only. Preview deploys are opt-in per
// deploy through EXTRA_CORS_ORIGIN (comma-separated absolute origins), which is
// UNSET in production: a preview that wants to talk to this backend adds its own
// origin to its own deploy's env, and nothing an attacker registers is admitted
// by default. Production is flockcorp.com and is listed above verbatim.
const EXTRA_CORS_ORIGINS = String(process.env.EXTRA_CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter((s) => /^[a-z][a-z0-9+.-]*:\/\/[^\s/]+$/i.test(s));

if (EXTRA_CORS_ORIGINS.length > 0) {
  console.warn(`[cors] EXTRA_CORS_ORIGIN is set — additionally allowing: ${EXTRA_CORS_ORIGINS.join(', ')}`);
}

for (const extra of EXTRA_CORS_ORIGINS) allowedOrigins.push(extra);

const isAllowedOrigin = (origin) => allowedOrigins.includes(origin);

//   * The global error handler at the bottom of this file fell through to its
//     "genuine server fault" branch: `console.error` with the whole stack, and
//     a 500 body.
const CORS_REFUSED = 'cors.origin.refused';

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, Postman, etc.)
    if (!origin) return callback(null, true);
    if (isAllowedOrigin(origin)) {
      callback(null, true);
    } else {
      const err = new Error('Not allowed by CORS');
      err.status = 403;
      err.type = CORS_REFUSED;
      callback(err);
    }
  },
  credentials: true,
  // WebKit clamps this to 600 seconds and Chromium to 7200.
  maxAge: 7200,
};

// GET /api/unsubscribe and GET /api/venue-digest/opt-out render an HTML page
// whose button is a form that POSTs back to the same URL. A browser attaches an
// Origin header to every form POST, same-origin included, and what it writes
// there is never on the allowlist above:
//   * `null`, because helmet below sends `Referrer-Policy: no-referrer`, and
//     the Fetch standard serialises a non-GET request's origin as "null" under
//     that policy (Chrome and Firefox both do);
//   * otherwise this API's own origin, https://api.flockcorp.com.
// So the button was answered 403 {"error":"Not allowed by CORS"}, the opt-out
// never ran, and the unsubscribe the email footer promises (a CAN-SPAM
// obligation) failed for every reader whose mail client opens the link in a
// browser: Outlook, Yahoo, anything without RFC 8058 one-click. One-click kept
// working only because a provider's server-to-server POST carries no Origin.
//
// The admin key approval page (routes/keyApproval.js) is the third, on the same
// terms: its button posts back to the page it is on, and the one-use token in
// the query string is the whole authorisation.
const SELF_POSTING_PAGES = ['/api/unsubscribe', '/api/venue-digest', '/api/key-approval'];

function isOwnPageFormPost(req) {
  if (req.method !== 'POST') return false;
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return false;
  // Express matches mount paths case-insensitively, so this does too.
  const p = String(req.path || '').toLowerCase();
  if (!SELF_POSTING_PAGES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))) return false;
  if (origin === 'null') return true;
  try {
    return new URL(origin).host === String(req.headers.host || '').toLowerCase();
  } catch {
    return false;
  }
}

// `origin: false` makes cors call next() without touching the response.
app.use(cors((req, callback) => callback(null, isOwnPageFormPost(req) ? { origin: false } : corsOptions)));

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://maps.googleapis.com"],
      styleSrc: ["'self'", "https://fonts.googleapis.com", "https://api.fontshare.com"],
      imgSrc: ["'self'", "data:", "https:", "blob:"],
      connectSrc: ["'self'", "https://maps.googleapis.com", "https://places.googleapis.com", "wss:", "ws:"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdn.fontshare.com"],
      frameSrc: ["'none'"],
      objectSrc: ["'none'"],
      // Where the two disagree, the CSP wins: every current browser ignores
      // X-Frame-Options entirely when frame-ancestors is present.
      frameAncestors: ["'none'"],
    },
  },
  frameguard: { action: 'deny' },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
}));

// Force HTTPS
const HTTPS_EXEMPT_PATHS = new Set(['/api/health']);

function forwardedProtocol(req) {
  const header = req.headers['x-forwarded-proto'];
  if (!header) return null;
  const hops = String(header).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return hops.length ? hops[hops.length - 1] : null;
}

const isProduction = process.env.NODE_ENV === 'production';

app.use((req, res, next) => {
  if (!isProduction) return next();
  if (HTTPS_EXEMPT_PATHS.has(req.path)) return next();

  const proto = forwardedProtocol(req);
  // null = no proxy in front of this request (healthcheck, private network).
  if (proto === null || proto !== 'http') return next();

  if (req.method === 'GET' || req.method === 'HEAD') {
    // req.headers.host is client-controlled, so it is not interpolated into the
    // Location blindly: only a host that is already on the CORS allowlist is
    // echoed back. Anything else is refused rather than turned into an
    // open redirect that this server signs its name to.
    const host = String(req.headers.host || '');
    if (allowedOrigins.includes(`https://${host}`)) {
      return res.redirect(308, `https://${host}${req.originalUrl}`);
    }
  }

  return res.status(403).json({
    error: 'This API is only available over HTTPS.',
  });
});

// Response trimming — the secret half
//
// THE SHAPE OF THE NEAR-MISS. `SELECT * FROM users` appears five times —
// routes/auth.js findUserByEmail, and the three OAuth lookups, and
// routes/users.js's password check — because each of those genuinely needs the
// bcrypt hash. The row those queries produce carries `password` and
// `apple_refresh_token`: one is a password-equivalent, the other is a LIVE
// Apple credential that can be exchanged for tokens on the user's account.
//
//   * SOCKET PAYLOADS. io.emit() does not go through res.json, so nothing here
//     sees it. That is survivable only because authenticateSocket and every
//     emit in sockets/handlers.js name their columns explicitly — checked, not
//     assumed — and none of them selects a users row with `*`. A future socket
//     handler that does is outside this guard entirely.
const SECRET_RESPONSE_FIELDS = new Set([
  'password',            // users.password — bcrypt hash
  'password_hash',
  'apple_refresh_token', // users.apple_refresh_token — a live Apple credential
  'verifier_hash',       // email_verifications / password_resets
  'api_key',             // sensor_devices.api_key
]);

// Depth and node budgets, so this can never become the expensive part of a response.
const RESPONSE_SCAN_MAX_DEPTH = 6;
const RESPONSE_SCAN_MAX_NODES = 20000;

// Strings and numbers are never walked, only containers, so a 700KB base64
// data: URL costs one property read. Returns true if the budget held.
function stripSecretFields(node, depth, budget) {
  if (depth > RESPONSE_SCAN_MAX_DEPTH) return false;
  if (node === null || typeof node !== 'object') return true;
  if (budget.n++ > RESPONSE_SCAN_MAX_NODES) return false;

  if (Array.isArray(node)) {
    for (const item of node) {
      if (!stripSecretFields(item, depth + 1, budget)) return false;
    }
    return true;
  }

  for (const key of Object.keys(node)) {
    if (SECRET_RESPONSE_FIELDS.has(key)) {
      delete node[key];
      // budget.route names the request (set by the middleware below) so the
      // handler that over-selected can be found without reproducing the call.
      console.warn(`[security] stripped '${key}' from the response body of ${budget.route || 'a response'} — the handler should not have selected it`);
      continue;
    }
    if (!stripSecretFields(node[key], depth + 1, budget)) return false;
  }
  return true;
}

app.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    // A pg row is a plain object, so mutating in place is safe here — it has already
    // served its purpose by the time it reaches res.json.
    try {
      stripSecretFields(body, 0, { n: 0, route: `${req.method} ${req.originalUrl}` });
    } catch (err) {
      console.error(`[security] response scan failed on ${req.method} ${req.originalUrl}:`, err.message);
    }
    return json(body);
  };
  next();
});

// JSON body limits
//
// Chat photos travel INSIDE the message body as a base64 data: URL, on
// whichever transport is up. Socket.IO was deliberately raised to 8MB to carry
// them (maxHttpBufferSize, below); express.json() was left at the 1mb it
// shipped with, and nobody reconciled the two. base64 inflates by ~4/3, so 1mb
// of body is roughly a 750KB photo — past that the REST path died on a
// body-parser 413, and the REST path is the FALLBACK the socket client uses
// when its connection is down. A photo therefore failed precisely on the weak
// signal that put the send on that transport in the first place, and went
// through the moment the socket came back. routes/messages.js has carried a
// comment acknowledging this cap for a while.
//
// This is NOT fixed by raising the limit globally, and the blast radius is the
// reason. express.json() is mounted ahead of every route and ahead of every
// PER-ROUTE limiter (apiLimiter/authLimiter are mounted per-router further
// down), so for those the body is fully buffered into memory before any
// limiter can refuse the request. The one exception is globalBackstopLimiter
// directly above, which is why it is up there: it reads only the
// Authorization header and req.ip, so it can run before the parsers and a
// refusal from it genuinely stops the read. Raising it globally would hand an UNAUTHENTICATED client a bigger
// free buffer on /api/auth/login, /api/waitlist and /api/public — none of which
// carry an image — on a single Railway instance that also runs ONNX inference.
//
// The size is derived rather than picked. CHAT_IMAGE_MAX_BYTES is what
// sockets/handlers.js enforces on the data: URL itself, so REST has to fit that
// same image plus the rest of the body: up to 5000 characters of message text
// (as much as 6 bytes each once JSON-escapes them), a sanitized venue card, and
// the keys. 64KB covers all of it several times over. The result is that
// neither transport is the narrower one, and the number that decides it lives
// in exactly one place.
const JSON_BODY_ENVELOPE_BYTES = 64 * 1024;
const imageJsonParser = express.json({ limit: CHAT_IMAGE_MAX_BYTES + JSON_BODY_ENVELOPE_BYTES });

// `POST /api/auth/login` offered a 1 MB buffer to a caller who has not proved
// anything, and so did /api/waitlist, /api/public and every other unauthed
// surface. The fix is not a smaller number picked by feel — it is knowing what
// the largest HONEST body on each route actually is, and that is the audit
// below. It is written down because the next person to move this number needs
// the reasoning, not the value.
const JSON_STRING_BYTES_PER_CHAR = 4;

// ── EVERY ROUTE THAT TAKES A JSON BODY, AND ITS LARGEST HONEST ONE ─────────
//
//   * PUT /api/venue-profile — the biggest body under the default, and the
//     tightest fit. businessName 255 + category 100 + location 255 +
//     description 2000 + goals 20x80 + operatingHours 21 rows x 3 fields x 60 +
//     phone 50 + photoUrl 500 + placeId 255 = ~8.8K chars -> 35KB at 4 bytes
//     each. 1.8x of headroom, and the fields are business copy, so in practice
//     it is a few KB. (routes/venueProfile.js MAX_* constants.)
//   * POST /api/crowd/batch — THE NAMED SUSPECT, and it is not the largest.
//     `venues` is isArray({ min: 1, max: 20 }); the handler then TRUNCATES each
//     item itself — place_id .slice(0,256), name .slice(0,256), types
//     .slice(0,10) — so anything past that is thrown away rather than used.
//
//   * PATCH /api/users/settings — the settings batch. The handler refuses when
//     JSON.stringify(body).length > 8192 (routes/users.js), i.e. at most 24KB
//     of UTF-8. NOTE the one way this could be squeezed: 8192 UTF-16 units of
//     \u-escaped input is ~49KB on the wire, still under the default, but that
//     is the one route where an escaping serializer gets within reach. Anyone
//     raising that 8192 has to come back here.
//   * POST /api/friends/find-by-phone — the contacts batch. 200 numbers
//     (MAX_SYNC_PHONES) -> ~5KB. POST /api/flocks and POST /api/flocks/:id/
//     invite carry 25 user ids, /attendance 50 rows, POST /api/billing/:id/
//     create up to 100 { userId, amount } shares: every id/amount batch in the
//     app is arrays of numbers, all under 4KB.
//
//     POST /api/reports `details`, POST /api/venue-dashboard/reviews/:id/reply,
//     POST /api/venue-dashboard/submit-review. Under 4KB each.
//   * POST /api/notifications/register — token 1024 chars.
//   * POST /api/auth/* — signup/login/verify-email/forgot-password/reset-
//     password/logout*/google/apple. The largest field anywhere in them is a
//     Google or Apple identity token, a JWT of a couple of KB; everything else
//     is <=255 chars. Two fields here have NO bound of their own and the
//     default IS their bound, which is an argument for a low one, not against:
//     `interests` is isArray() with no max (routes/auth.js signupValidation and
//     routes/users.js PUT /profile) and `password` has only isLength({ min: 8 }).
//
//   * routes/pro.js — POST /checkout carries `plan`, one of two fixed strings;
//     POST /confirm carries `sessionId`, capped at 200 chars and matched against
//     /^cs_[A-Za-z0-9_]+$/; POST /portal reads no body. All under 1KB.
//
//   * routes/clientCrash.js — POST /api/client-crash, the crash screen's
//     report: a label, an error name, a message the client clamps to 200
//     characters, eight component names and a build tag. Well under 1KB, and
//     the router refuses anything past its own 4KB ceiling with a 413, so the
//     default parser is never the binding limit.
//
//   * the three IMAGE_BODY_ROUTES below, unchanged and still derived from
//     CHAT_IMAGE_MAX_BYTES;
//   * POST /api/ai/chat, derived from Birdie's own message caps;
//   * POST /api/revenuecat/webhook, because the sender is not us.
//   * POST /api/stripe-webhook, the same webhook ceiling through the raw-bytes
//     parser, because Stripe signs the exact payload.
const DEFAULT_JSON_BODY_BYTES = 64 * 1024;
const defaultJsonParser = express.json({ limit: DEFAULT_JSON_BODY_BYTES });

// Birdie. This is the one non-image route in the app that legitimately needs
// more than the default, and it needs a lot more: routes/ai.js accepts
// `messages` as isArray({ min: 1, max: 24 }) with `messages.*.text` at
// isLength({ max: 4000 }), so one honest turn can carry 96,000 characters of
// conversation history — up to 384KB once they are emoji. The old 1mb ceiling
// hid that; a flat 64KB would have broken a long chat with a 413, and refusing
// a real request to save memory is a worse outcome than the buffer.
const AI_CHAT_MAX_MESSAGES = 24;
const AI_CHAT_MAX_MESSAGE_CHARS = 4000;
const AI_CHAT_JSON_BODY_BYTES =
  AI_CHAT_MAX_MESSAGES * AI_CHAT_MAX_MESSAGE_CHARS * JSON_STRING_BYTES_PER_CHAR + JSON_BODY_ENVELOPE_BYTES;
const aiChatJsonParser = express.json({ limit: AI_CHAT_JSON_BODY_BYTES });

// The RevenueCat webhook. Scoped rather than defaulted because THE SENDER IS
// NOT US: a webhook we refuse is an entitlement event nobody sees, so a paying
// subscriber silently does not get Pro. Every documented RevenueCat event is a
// few KB (the event object plus subscriber_attributes, whose values RevenueCat
// itself caps at 500 characters), so 256KB is roughly two orders of magnitude
// of margin on a payload shape we do not control and cannot re-derive from a
// validator. It is still 4x below the 1mb this route used to get. Nothing else
// in the app is a third-party POST; if a second one ever lands, it belongs on
// this parser and in this comment.
//
// (routes/revenuecat.js also mounts its own bare `express.json()` on the
// handler. That is a no-op: body-parser sets req._body and skips a body that
// has already been read, and this middleware runs first. It is not a second
// ceiling and must not be mistaken for one.)
const WEBHOOK_JSON_BODY_BYTES = 256 * 1024;
const webhookJsonParser = express.json({ limit: WEBHOOK_JSON_BODY_BYTES });

// The Resend delivery webhook. Also a third-party POST, so the ceiling is the
// webhook one, but it needs something the RevenueCat route does not: the RAW
// BYTES. Resend signs with Svix, and a Svix signature covers the exact payload
// as sent. Re-serialising the parsed object and hashing that is hashing
// something the sender never signed, so a whitespace difference in the payload
// would reject every real event while a forged one that happens to round-trip
// would be indistinguishable. `verify` is body-parser's own hook for this and
// runs before the parse, so the route gets both the object and the bytes.
const emailWebhookParser = express.json({
  limit: WEBHOOK_JSON_BODY_BYTES,
  verify: (req, _res, buf) => { req.rawBody = buf; },
});

// POSTs whose body legitimately carries a base64 image. Anchored and
// case-insensitive: Express routes case-insensitively by default, so a
// `/api/DM/5` that reaches the DM handler must reach the same parser.
//
// The id segments are `[^/]+`, NOT `\d+`, and that is the fix to a real miss
// rather than looseness. This list has to match what EXPRESS routes, and
// `:userId` is any one segment: `POST /api/dm/+7` reaches the DM send handler
// (express-validator's isInt() accepts a leading plus, and parseInt turns it
// into 7), while `\d+` did not match it. The consequence was not academic — the
// same list decides the JSON body limit AND, further down, whether a request is
// charged the billed-image meter, so `+7` was an unmetered door to a paid Cloud
// Vision call. Over-matching is the safe direction here: a URL like
// `/api/dm/abc` is metered and then 400s, which costs an abuser a token and a
// real user nothing. Every path that must NOT be on this list — /api/dm itself,
// /api/dm/:id/read, the react routes, /api/stories/:id — differs by a segment,
// not by the shape of one, and __tests__/chatTransportParity.test.js pins that.
const IMAGE_BODY_ROUTES = [
  /^\/api\/flocks\/[^/]+\/messages\/?$/i,  // flock chat photo — REST twin of send_message
  /^\/api\/dm\/[^/]+\/?$/i,                // DM photo — REST twin of send_dm
  /^\/api\/stories\/?$/i,                  // story photo (route caps the data URL at 700KB itself)
];

// Express collapses nothing: `POST /api//dm/7` and `POST /api/users//upload-image`
// both reach their handlers, and neither matched the anchored patterns above.
// That made a doubled slash a way to sidestep both this parser and the
// billed-image meter below — the same request, the same handler, a different
// spelling of the URL. Match on a path with runs of slashes collapsed so the
// spelling cannot decide the ceiling. (req.path carries no query string, so
// there is nothing else to strip.)
const imageRoutePath = (req) => req.path.replace(/\/{2,}/g, '/');

//   * anchored, so a longer path that merely starts with these does not
//     inherit the bigger buffer;
//   * case-insensitive, because Express routes case-insensitively by default
//     and POST /API/AI/CHAT reaches the Birdie handler (measured);
//   * matched through imageRoutePath, because POST /api/ai//chat and
//     POST /api/revenuecat//webhook ALSO reach their handlers (measured — one
//     extra slash immediately after a mount point survives Express 4's router,
//     though /api//ai/chat does not). Without the collapse, a client that
//     doubled a slash would be served the 64KB default and its perfectly legal
//     long conversation would come back 413. Over-matching is the safe
//     direction here for the same reason it is above: a spelling that reaches
//     no handler gets a larger buffer and then a 404.
const AI_CHAT_BODY_ROUTE = /^\/api\/ai\/chat\/?$/i;
const WEBHOOK_BODY_ROUTE = /^\/api\/revenuecat\/webhook\/?$/i;
const EMAIL_EVENTS_BODY_ROUTE = /^\/api\/email-events\/?$/i;
// Stripe's webhook, and it needs the raw bytes for the same reason Resend's
// does: the signature covers the payload exactly as sent. Same parser.
const STRIPE_WEBHOOK_BODY_ROUTE = /^\/api\/stripe-webhook\/?$/i;

// First match wins; the patterns are disjoint by construction (a test pins that they
// are).
const SCOPED_JSON_PARSERS = [
  ...IMAGE_BODY_ROUTES.map((re) => [re, imageJsonParser]),
  [AI_CHAT_BODY_ROUTE, aiChatJsonParser],
  [WEBHOOK_BODY_ROUTE, webhookJsonParser],
  [EMAIL_EVENTS_BODY_ROUTE, emailWebhookParser],
  [STRIPE_WEBHOOK_BODY_ROUTE, emailWebhookParser],
];

// GET/PUT/PATCH/DELETE take the default unconditionally: every route with a
// scoped ceiling is a POST, and the largest body on any non-POST verb in the
// app is PUT /api/venue-profile at ~35KB (see the audit above).
app.use((req, res, next) => {
  if (req.method !== 'POST') return defaultJsonParser(req, res, next);
  const routePath = imageRoutePath(req);
  const scoped = SCOPED_JSON_PARSERS.find(([re]) => re.test(routePath));
  return (scoped ? scoped[1] : defaultJsonParser)(req, res, next);
});
// Form-encoded bodies get the same ceiling as JSON ones, and for the same
// reason: this parser is also ahead of every limiter, and its own default is
// 100KB. Nothing in this app posts a form — the frontend sends JSON everywhere
// and the one multipart upload (POST /api/users/upload-image) is buffered by
// multer inside routes/users.js, which neither of these parsers touches — so
// this ceiling exists to be an unauthenticated buffer and nothing else. Size it
// like one.
app.use(express.urlencoded({ extended: true, limit: DEFAULT_JSON_BODY_BYTES }));

// the /uploads static mount is gone. Nothing writes to that
// directory any more — routes/users.js buffers the one upload endpoint in
// memory and stores the image as a data URL in users.profile_image_url —
// and serving it from Railway's ephemeral filesystem was a promise the
// platform could not keep: every redeploy emptied it while the column still
// pointed at /uploads/<file>. No Railway volume is needed.

// Health check — defined BEFORE the authenticated /api/* routers so their auth middleware
// doesn't shadow it with a 401 (caught by the local E2E harness).
const HEALTH_DB_TIMEOUT_MS = 1500;
const HEALTH_CACHE_MS = 5000;
let healthCache = { at: 0, ok: false };
let healthProbe = null; // the shared in-flight probe, if one is running
let healthWasDown = false;

function probeDbHealth() {
  if (healthProbe) return healthProbe;
  healthProbe = Promise.race([
    // Both contenders RESOLVE (the query maps its rejection to false), so this
    // race can never itself become an unhandled rejection.
    pool.query('SELECT 1').then(() => true, () => false),
    new Promise((resolve) => setTimeout(() => resolve(false), HEALTH_DB_TIMEOUT_MS).unref()),
  ]).then((ok) => {
    healthCache = { at: Date.now(), ok };
    if (!ok && !healthWasDown) {
      healthWasDown = true;
      console.error('[health] database probe FAILED — /api/health answers 503 until it recovers');
    } else if (ok && healthWasDown) {
      healthWasDown = false;
      console.log('[health] database probe recovered — /api/health answering 200 again');
    }
    healthProbe = null;
    return ok;
  });
  return healthProbe;
}

app.get('/api/health', async (req, res) => {
  const ok = Date.now() - healthCache.at < HEALTH_CACHE_MS
    ? healthCache.ok
    : await probeDbHealth();
  res.status(ok ? 200 : 503).json({
    status: ok ? 'ok' : 'degraded',
    db: ok ? 'ok' : 'unreachable',
    timestamp: new Date().toISOString(),
  });
});

// Rate limiting (disabled in development)
// ---------------------------------------------------------------------------
// isDev is declared further up, beside globalBackstopLimiter, which needs it
// before the body parsers. There is exactly one definition of it in this file.

// A limiter created by rateLimit() is a single middleware over a single store,
// so mounting the SAME instance on twenty-five routers gives those routers one
// shared bucket rather than twenty-five. That part was intended and is what
// makes apiLimiter a meaningful ceiling at all.
//
//   GET /api/reports               1 unit
//   GET /api/venue-dashboard/...   2 units
//   GET /api/crowd/:placeId        3 units
//   POST /api/flocks/:id/vote      4 units  (/api/flocks is mounted twice)
//   GET /api/anything-unrouted     2 units  (a 404 is not free)
//
// So the documented ceiling of 3000 per 15 minutes was really 750 for the vote
// path and 1000 for the crowd card, and 3000 only for the handful of routes
// mounted above the catch-alls. Three things are wrong with that, in order of
// how much they matter:
//
//   2. THE NUMBER WAS NOT THE NUMBER. Nothing anywhere said 750, so every
//      argument written about this ceiling — in this file, in
//      utils/probeBudget.js, in routes/users.js, in services/mlPredictor.js —
//      reasoned from 3000 and was wrong by up to 4x.
function countOncePerRequest(limiter, label) {
  const charged = Symbol(`rateLimitCharged:${label}`);
  return function countedLimiter(req, res, next) {
    if (req[charged]) return next();
    req[charged] = true;
    return limiter(req, res, next);
  };
}

const apiLimiter = countOncePerRequest(isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
}), 'apiLimiter');

// The credential doors only. GET /me, both sign-outs, the verification resend
// and the session renewal (POST /refresh) run for an account that is already
// signed in, and the address key put every phone on one school's Wi-Fi into a
// single 10-a-minute bucket for its app launches, so the eleventh cold start
// got a 429 and the unreachable screen, and real sign-ins on that network were
// refused with it. Those routes skip this and are charged to apiLimiter,
// mounted beside it below. routes/auth.js owns the list (SIGNED_IN_ROUTES and
// SESSION_RENEWAL_ROUTES) and says what may join it.
const authLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => authRoutes.isSignedInRoute(req),
  message: { error: 'Too many login attempts, please try again later' },
});

// aiLimiter is declared further down, immediately after billedImageKey, because
// it keys on the ACCOUNT and therefore has to reuse that function rather than
// grow a second copy of it. See the Birdie block below.

const venueSearchLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many venue searches, please try again later' },
});

// Billed image screening — the REST twin of the socket's send_image meter
//
// Every image this app accepts is screened by Google Cloud Vision, and every
// screen is a PAID call (utils/moderation.js). sockets/handlers.js meters them:
// both send paths charge a 'send_image' bucket of 10 per 60 seconds per
// connection, and allowEvent charges the ACCOUNT USER_LIMIT_MULTIPLIER times
// that across every connection it holds — so one account can buy at most 20
// billed screens a minute over the socket, however many sockets it opens and
// from however many addresses.
//
// The REST twins of those same sends had no per-image bucket at all. Their only
// ceiling was apiLimiter, at 3000 per 15 minutes: 200 requests a minute, and
// therefore up to 200 billed calls a minute, per address, with a fresh 200 for
// every address the caller can reach us from. The FALLBACK transport was an
// order of magnitude cheaper to abuse than the primary one it exists to back
// up, and no test said a word about it until __tests__/imageSpendLimits.test.js.
//
// WHAT THIS SAVES, AND WHAT IT CANNOT SAVE. express.json() is mounted above,
// ahead of every route AND ahead of every limiter, so by the time this runs the
// body has already been read into memory — up to CHAT_IMAGE_MAX_BYTES plus the
// envelope on the three image routes. A refusal here therefore does NOT save
// the buffer; it saves the billed Vision call, the row, and the fan-out to
// every recipient. That is the expensive part by a wide margin (a megabyte of
// transient heap costs nothing; a Vision call is money and a stored data URL is
// re-sent on every history read), but the buffer is genuinely not recovered and
// no comment here should pretend otherwise. Moving this ahead of the parser
// would recover it — and would also meter plain text messages, which arrive on
// the same three URLs and carry no image, because nothing can tell a text
// message from a photo before the body is parsed. Metering ordinary chat to
// save a megabyte of heap is the wrong trade.
//
// The ONE exception is the avatar upload, which is multipart: its bytes are
// buffered by multer INSIDE routes/users.js, so a refusal here does stop that
// read, and every POST to it carries an image by definition.
const AVATAR_UPLOAD_ROUTE = /^\/api\/users\/upload-image\/?$/i;

// Same numbers as `allowEvent(socket, 'send_image', 10, 60_000)` in
// sockets/handlers.js — an account gets the same photo allowance over REST that
// it gets on one socket connection, and strictly less than the 20 a minute the
// socket transport grants the account overall. They are literals at those call
// sites rather than exported constants, so the pairing is pinned by
// __tests__/imageSpendLimits.test.js, which reads both files and fails if one
// number moves without the other.
const IMAGE_SCREENS_PER_WINDOW = 10;
const IMAGE_SCREEN_WINDOW_MS = 60 * 1000;
// Verbatim the sentence the socket sends for the same refusal. The client
// toasts both, and one condition described two ways reads as two products.
const IMAGE_RATE_LIMIT_MESSAGE = 'Slow down a moment.';

// Identity is the ACCOUNT, not the address, and that is the whole point.
function billedImageKey(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ') && process.env.JWT_SECRET) {
    try {
      const decoded = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET, { algorithms: TOKEN_ALGORITHMS });
      if (Number.isInteger(decoded?.userId)) return `user:${decoded.userId}`;
    } catch (_) { /* expired, forged or malformed — the router will answer it */ }
  }
  return `addr:${req.ip}`;
}

// Charge a token only for a request that is actually going to reach moderateImage.
function carriesBilledImage(req) {
  if (req.method !== 'POST') return false;
  // imageRoutePath, not req.path — see its definition. `/api//dm/7` and
  // `/api/users//upload-image` reach the same handlers as their single-slash
  // spellings and must reach the same meter.
  const routePath = imageRoutePath(req);
  if (AVATAR_UPLOAD_ROUTE.test(routePath)) return true;
  if (!IMAGE_BODY_ROUTES.some((re) => re.test(routePath))) return false;
  const inbound = checkInboundImage(req.body?.image_url);
  return inbound !== null && inbound.ok === true;
}

//   * The socket keeps its own bucket, so an account holding a live connection
//     AND using the fallback at the same time can reach the sum of the two
//     rather than the larger. No client does that (REST is what the socket
//     client falls back to when its connection is DOWN), and the sum is still
//     bounded per account instead of unbounded per address, which is the hole
//     this closes. Making it exact would mean one shared bucket, which means
//     reaching into sockets/handlers.js's private counters from here.
const imageSpendLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: IMAGE_SCREEN_WINDOW_MS,
  max: IMAGE_SCREENS_PER_WINDOW,
  keyGenerator: billedImageKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: IMAGE_RATE_LIMIT_MESSAGE },
});

// Mounted here, ahead of every router, so it covers all four billed paths at once — flock
// photo, DM photo, story, avatar.
app.use((req, res, next) => (carriesBilledImage(req) ? imageSpendLimiter(req, res, next) : next()));

// Gemini is a PAID upstream (billed per token, utils/upstream.js), so the same reasoning
// applies with the same force.
const billedAccountKey = billedImageKey;

// WHAT THIS DOES AND DOES NOT BOUND. It bounds REQUESTS, not tokens, and Gemini
// is not billed per request. It runs ahead of `authenticate`, so its job is to
// stop a flood before it reaches the router at all; the ceiling that actually
// bounds the invoice is the token ledger in services/birdieUsage.js, which
// routes/ai.js charges for every single chat.sendMessage. Neither replaces the
// other: this one is cheap and early, that one is denominated in money.
const aiLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: billedAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many AI requests, please slow down' },
});

// cheap and early, the same division of labour aiLimiter documents above.
//
// Flock Pro on the web (routes/pro.js). Each checkout makes two to four Stripe
// calls and creates a Checkout Session, and each confirm retrieves one, so a
// loop here spends Stripe's account-wide request budget, which checkout for
// everybody else shares. Keyed on the account for billedImageKey's reason.
const proLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: billedAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Wait a minute and try again.' },
});

const advisorLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: billedAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many advisor requests, please slow down' },
});

// Typed questions (POST /api/venue/advisor/question), which are the one advisor
// path the CALLER shapes. The limiter above is a burst brake sized for a
// dashboard open plus a run of chips, and a minute window is the wrong shape
// for this: twenty a minute is twelve hundred an hour, and every one of them is
// at least two model calls over a prompt carrying the owner's own words.
const advisorQuestionLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: billedAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'That is a lot of questions in one hour. Give it a little while and ask again.' },
});

//   /api/venue-profile    every save re-checks corpus membership, which is an
//                         EXISTS plus a COUNT(*) over ml_venue_baselines.
const venueDashboardLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: billedAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many dashboard requests, please slow down' },
});

const venueProfileLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: billedAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many profile requests, please slow down' },
});

// The public table summary on the sensors router (GET /api/sensors/:placeId/
// tables/summary and POST /api/sensors/tables/summaries, routes/sensors.js):
// counts and minutes about a venue's tables for any signed-in user, read by
// the app as a venue card opens and as a list scrolls. Each read is a scan of
// the venue's recent seatings and readings, so it gets a ceiling of its own
// rather than riding the shared apiLimiter bucket, sized like the other
// public venue reads (venueSearchLimiter) and keyed on the account for the
// reason billedImageKey states: the routes are authenticated, and an address
// meter on an authenticated route is a meter IP rotation defeats. Mounted
// ahead of the sensors router so it is charged before apiLimiter is.
const tablesPublicLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: billedAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many table lookups, please slow down' },
});

// The digest unsubscribe link is the one venue surface with NO login, so it is
// the one that cannot key on an account: the address is all there is. The token
// is an HMAC and is not guessable, so this is not a brute-force gate; it is
// there so an open unauthenticated endpoint cannot be used as free load.
const digestOptOutLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});

// The crash screen's "Send this to Flock" button (routes/clientCrash.js). No
// login, on purpose: a report carries no account, and a crash can happen
// before sign-in. So the address is the only key there is. A person sends one
// report per crash; ten an hour is room for a bad afternoon and nothing like
// room for a script. The route caps the table and the email on its own.
const clientCrashLimiter = isDev ? (_req, _res, next) => next() : rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'That is a lot of crash reports from here in one hour. Try again later.' },
});

// apiLimiter as well as authLimiter: the signed-in routes on this router skip
// authLimiter (see its declaration) and must not come out with no ceiling at
// all. It is the one shared apiLimiter bucket, charged once per request.
app.use('/api/auth', authLimiter, apiLimiter, authRoutes);
app.use('/api/venues', venueSearchLimiter, venueSearchRoutes); // Before /api catch-all — photo proxy needs no auth
app.use('/api/flocks', apiLimiter, flockRoutes);
app.use('/api/revenuecat', revenuecatRoutes);                  // RevenueCat webhook (shared-secret, no JWT) — before messages catch-all
app.use('/api/stripe-webhook', require('./routes/stripeWebhook')); // Stripe webhook (signed, no JWT, no limiter) — before messages catch-all
app.use('/api/guest', apiLimiter, require('./routes/guest').router); // Guest link RSVP/vote (token-authed, no JWT) — before messages catch-all
app.use('/api/badge', apiLimiter, require('./routes/badge'));        // Embeddable live-busyness SVG (public, claimed venues only)
app.use('/api/avatars', apiLimiter, require('./routes/avatars'));    // PUBLIC: the cartoon avatars, drawn here (services/avatarArt.js)
app.use('/api/og', apiLimiter, require('./routes/ogCard'));          // PUBLIC: invite share cards the website signed, drawn here (routes/ogCard.js)
app.use('/api/sensors/tables/summaries', tablesPublicLimiter);  // the public table summary, batch (declared with the limiter above)
app.use('/api/sensors/:placeId/tables/summary', tablesPublicLimiter); // the public table summary, one venue
app.use('/api/sensors', apiLimiter, sensorRoutes);              // Pi sensor ingest (x-api-key) + read APIs (JWT)
app.use('/api/checkin', apiLimiter, checkinRoutes);             // NFC tap + manual venue check-in (anon-friendly GET)
app.use('/api/waitlist', apiLimiter, waitlistRoutes);           // PUBLIC, no auth — MUST stay before the /api catch-alls
app.use('/api/pro-offer', apiLimiter, require('./routes/proOffer')); // PUBLIC: homepage Flock Pro card, on sale or not, and the prices
app.use('/api/public', apiLimiter, publicCrowdRoutes);          // PUBLIC, no auth — website live crowd demo (own per-IP + daily caps inside)
// The Monday digest's unsubscribe link. NO JWT — the signed, purpose-labelled
// token in the query string is the whole authorisation (services/venueDigest.js).
// It belongs in THIS block for exactly the reason the block exists, and it was
// mounted below the catch-alls instead: every emailed unsubscribe link, and
// every RFC 8058 one-click POST from Gmail or Apple Mail, was answered
// `401 {"error":"No token provided"}` by moderationRoutes' `router.use(authenticate)`
// before routes/venueDigest.js ever ran. Nobody noticed because
// __tests__/venueDigest.test.js mounts the router on a bare express app, so the
// route works perfectly in isolation and is unreachable in the product.
app.use('/api/venue-digest', digestOptOutLimiter, require('./routes/venueDigest')); // Monday digest unsubscribe link (signed token, no JWT)
// The waitlist unsubscribe link, and Resend's delivery webhook. Both belong in
// this block for the same reason /api/venue-digest does: neither carries a JWT,
// so mounting either below the /api catch-alls would have moderationRoutes'
// `router.use(authenticate)` answer 401 to an emailed unsubscribe link and to
// every bounce notification.
//
//   * /api/email-events — Svix-signed by Resend and verified against the RAW
//     bytes, which is why it gets emailWebhookParser above rather than the
//     default one.
app.use('/api/unsubscribe', digestOptOutLimiter, require('./routes/unsubscribe'));
// The Approve and "This wasn't me" links in the admin key approval email
// (routes/keyApproval.js). No JWT, like the unsubscribe link above: the owner
// taps it in a phone's mail app, and the one-use token in the query string is
// the whole authorisation. Same limiter, for the same reason: a ceiling on an
// open endpoint, not a gate on a token nobody can guess.
app.use('/api/key-approval', digestOptOutLimiter, require('./routes/keyApproval'));
app.use('/api/email-events', require('./routes/emailWebhook'));
// The crash screen's report button. No JWT for the same reason as the two
// above it: a crash can come before sign-in, and a report carries no account,
// so below the catch-alls it would be answered 401 (routes/clientCrash.js).
app.use('/api/client-crash', clientCrashLimiter, require('./routes/clientCrash'));
// /api/users must also precede the two /api catch-alls. Those routers call
// `router.use(authenticate)`, which runs for EVERY request under /api — so a
// banned user's DELETE /api/users/me was rejected 403 there before it could
// ever reach the ban-tolerant `authenticateAllowBanned` this router mounts on
// that one route, breaking the right to erasure (Apple 5.1.1(v) / GDPR).
app.use('/api/users', apiLimiter, userRoutes);
// /api/safety has to sit up here for the same reason. Three of its routes
// (GET /contacts, POST /alert, POST /alert/cancel) mount authenticateAllowBanned
// so an SOS survives a ban, and while this line sat below the catch-alls a
// banned account's SOS was answered 403 "suspended" by moderation.js before
// safety.js ran: no email reached any trusted contact, and an alert raised just
// before the ban could not be stood down. Neither catch-all defines a /safety
// path. __tests__/safetyFlow.test.js pins this position against this file.
app.use('/api/safety', apiLimiter, safetyRoutes);     // Handles /api/safety/contacts, /api/safety/alert, etc.
app.use('/api', apiLimiter, moderationRoutes);  // /api/reports, /api/blocks/* — before messages catch-all
app.use('/api', apiLimiter, messageRoutes);     // Handles /api/flocks/:id/messages, /api/messages/:id/react, /api/dm/*
app.use('/api/flocks', apiLimiter, venueRoutes); // Handles /api/flocks/:id/vote, /api/flocks/:id/votes
app.use('/api/stories', apiLimiter, storyRoutes);     // Handles /api/stories
app.use('/api/friends', apiLimiter, friendRoutes);    // Handles /api/friends, /api/friends/request, etc.
app.use('/api/crowd', apiLimiter, crowdRoutes);       // Handles /api/crowd/:placeId, /api/crowd/batch, /api/crowd/:placeId/alternatives
app.use('/api/feedback', apiLimiter, feedbackRoutes); // Handles /api/feedback, /api/feedback/venue/:placeId
app.use('/api/weather', apiLimiter, weatherRoutes);   // Handles /api/weather?lat=...&lon=...
app.use('/api/budget', apiLimiter, budgetRoutes);     // Handles /api/budget/:flockId/*
app.use('/api/billing', apiLimiter, billingRoutes);   // Handles /api/billing/:flockId/*
app.use('/api/events', apiLimiter, eventRoutes);      // Handles /api/events/search, /api/events/featured
app.use('/api/ai', aiLimiter, aiRoutes);             // Handles /api/ai/chat (Birdie AI assistant)
app.use('/api/entitlements', apiLimiter, entitlementsRoutes); // Handles /api/entitlements (Flock Pro paywall status)
app.use('/api/pro', proLimiter, apiLimiter, require('./routes/pro')); // Flock Pro on the web: Stripe Checkout, portal, confirm
app.use('/api/venue-billing', proLimiter, apiLimiter, require('./routes/venueBilling')); // Roost on the web: Stripe Checkout, portal, confirm (shares proLimiter's per-account bucket)
app.use('/api/notifications', apiLimiter, notificationRoutes); // Handles /api/notifications/register, unregister
app.use('/api/admin', apiLimiter, adminRoutes);               // Handles /api/admin/* (admin only)
app.use('/api/venue-profile', venueProfileLimiter, venueProfileRoutes); // Handles /api/venue-profile (venue owners)
app.use('/api/venue-dashboard', venueDashboardLimiter, venueDashboardRoutes); // Handles promotions, events, reviews CRUD
// Free text, tighter: 10/hour per account. Charged on the NORMALISED path
// (imageRoutePath), as the body parsers and the billed-image meter are: POST
// /api/venue/advisor//question reaches the /question handler (one extra slash
// after a mount point survives Express 4's router), and mounted at the literal
// path this limiter never saw that spelling, which left the hour cap to
// advisorLimiter's minute brake. The path itself or anything under it, in any
// case, as app.use matched it.
const ADVISOR_QUESTION_ROUTE = /^\/api\/venue\/advisor\/question(?:\/|$)/i;
app.use((req, res, next) => (ADVISOR_QUESTION_ROUTE.test(imageRoutePath(req)) ? advisorQuestionLimiter(req, res, next) : next()));
app.use('/api/venue/advisor', advisorLimiter, advisorRoutes);  // Roost: fact cards + chip chat (own limiter, see above)
app.use('/api/venue/tables', apiLimiter, require('./routes/tableInsights')); // owner table read: last night at the tables, free forecast (verified owner, Roost)
app.use('/api/availability', apiLimiter, availabilityRoutes); // 3-tap status pulse: down / maybe / not
app.use('/api/calendar', apiLimiter, calendarRoutes);          // personal calendar events (CRUD, per-user)

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Sentry error capture — must precede the custom error handler (B3; no-op without DSN)
Sentry.setupExpressErrorHandler(app);

// body-parser marks every error it raises with a `type` and the correct HTTP
// status. This handler ignored both and answered 500 "Internal server error" to
// all of them, so a photo that overran the body limit told the user the SERVER
// had broken — a 413 reported as a 500, with wording that offers no way to
// recover. That now reaches a person: the client toasts these strings rather
// than console.warn-ing them. The status has to be honest and the sentence has
// to say what to do about it. Everything else stays deliberately opaque.
const BODY_PARSER_CLIENT_ERRORS = new Set([
  'entity.parse.failed',
  'entity.verify.failed',
  'request.aborted',
  'request.size.invalid',
  'stream.encoding.set',
  'stream.not.readable',
  'parameters.too.many',
  'charset.unsupported',
  'encoding.unsupported',
]);

app.use((err, req, res, next) => {
  // Something already started writing this response — a second write is an
  // ERR_HTTP_HEADERS_SENT crash on a request that may well have succeeded.
  if (res.headersSent) return next(err);

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: "That's too large to send. If it has a photo, try a smaller one.",
    });
  }
  if (err && BODY_PARSER_CLIENT_ERRORS.has(err.type)) {
    const status = Number(err.status || err.statusCode);
    return res.status(status >= 400 && status < 500 ? status : 400)
      .json({ error: 'That request could not be read.' });
  }
  // The CORS allowlist refusing an origin.
  if (err && err.type === CORS_REFUSED) {
    const shown = JSON.stringify(String(req.headers.origin || '').slice(0, 200));
    console.warn(`[cors] refused origin ${shown} on ${req.method} ${String(req.originalUrl).slice(0, 200)}`);
    return res.status(403).json({ error: 'Not allowed by CORS' });
  }

  // The branch above fixed one error that was being reported as a crash. It is
  // not the only one, and the next one along needs no new code anywhere to be
  // reachable: EXPRESS ITSELF raises it. A `:id` route with a malformed
  // percent-escape in the parameter — `GET /api/flocks/%ZZ`, three characters,
  // no account, any router in this app — makes Express's own decode_param throw
  // a URIError carrying `status = statusCode = 400`. Measured against this file
  // on 2026-08-26, before this branch existed:
  //
  //     HTTP/1.1 500 Internal Server Error
  //     [unhandled-error] GET /api/users/%ZZ user=anon: URIError: Failed to
  //         decode param '%ZZ' ... plus the rest of the stack
  const declaredStatus = Number(err && (err.status ?? err.statusCode));
  if (Number.isInteger(declaredStatus) && declaredStatus >= 400 && declaredStatus < 500) {
    console.warn(
      `[client-error] ${req.method} ${String(req.originalUrl).slice(0, 200)} `
      + `user=${req.user?.id ?? 'anon'}: ${declaredStatus} `
      + `${String((err && err.message) || '').replace(/[\r\n]+/g, ' ').slice(0, 200)}`
    );
    return res.status(declaredStatus).json({ error: 'That request could not be read.' });
  }

  // req.originalUrl rather than req.path because by the time an error reaches
  // this handler the request may have been routed through a mounted router,
  // and the original spelling is the one to paste into a reproduction.
  console.error(
    `[unhandled-error] ${req.method} ${req.originalUrl} user=${req.user?.id ?? 'anon'}:`,
    err
  );
  return res.status(500).json({ error: 'Internal server error' });
});

const io = new Server(server, {
  // This is a FRAME ceiling, not the photo ceiling. The photo ceiling is
  // CHAT_IMAGE_MAX_BYTES in sockets/handlers.js, which is the same number the
  // REST body limit above is derived from; this stays comfortably above it so
  // an oversized send is refused by the handler, with a sentence explaining
  // why, rather than being dropped by the transport with no error at all.
  maxHttpBufferSize: 8 * 1024 * 1024,
  cors: {
    origin: (origin, callback) => {
      // Same predicate as the REST callback above, on purpose — see
      // isAllowedOrigin and the comment block above it.
      if (!origin || isAllowedOrigin(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['websocket', 'polling'],
  allowUpgrades: true,
  pingTimeout: 60000,
  pingInterval: 25000,
});
app.set('io', io);

// It is not weaker as protection in any way that matters. 200 handshakes a
// minute from one IP is trivial load; the DoS answer is the global backstop and
// the infrastructure, and per-ACCOUNT abuse is already capped separately by
// MAX_SOCKETS_PER_USER. 200/min also matches the main API limiter's rate
// (3000 per 15 minutes), which is the consistency that was missing: opening a
// socket was two hundred times scarcer than calling the REST API.
const SOCKET_HANDSHAKES_PER_MINUTE = 200;
const socketConnections = new Map();

// Behind Railway's proxy every socket reports the same handshake.address (the
// proxy's own peer address), so keying on it put ALL users in one 10/minute
// bucket — one reconnect loop locked everyone out. Trust the same single
// forwarding hop Express does (app.set('trust proxy', 1)): the last entry in
// X-Forwarded-For is what our proxy appended and is the only one a client
// can't spoof.
function socketClientIp(socket) {
  const xff = socket.handshake.headers?.['x-forwarded-for'];
  if (xff) {
    const hops = String(xff).split(',').map((s) => s.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return socket.handshake.address;
}

// Identical rule to the REST gate, deliberately reusing forwardedProtocol
// rather than re-deriving it: production only, the LAST forwarded hop decides,
// and a handshake with no forwarding header at all is allowed through because
// that is what an internal or local connection looks like.
io.use((socket, next) => {
  if (!isProduction) return next();
  const proto = forwardedProtocol({ headers: socket.handshake.headers || {} });
  if (proto !== null && proto === 'http') {
    return next(new Error('This API is only available over HTTPS.'));
  }
  next();
});

io.use((socket, next) => {
  if (isDev) return next();
  const ip = socketClientIp(socket);
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxConnections = SOCKET_HANDSHAKES_PER_MINUTE;

  if (socketConnections.size > 10000) {
    for (const [k, v] of socketConnections) {
      if (!v.length || now - v[v.length - 1] > windowMs) socketConnections.delete(k);
    }
  }
  if (!socketConnections.has(ip)) {
    socketConnections.set(ip, []);
  }

  const timestamps = socketConnections.get(ip).filter(t => now - t < windowMs);

  if (timestamps.length >= maxConnections) {
    socketConnections.set(ip, timestamps);
    return next(new Error('Too many connections, please try again later'));
  }

  timestamps.push(now);
  socketConnections.set(ip, timestamps);
  next();
});

// Authenticate every socket connection
io.use(authenticateSocket);

io.on('connection', (socket) => {
  // The id is what a connection log is for: it joins to every other line here and to the
  // database.
  console.log(`Socket connected: user ${socket.user.id}`);
  registerHandlers(io, socket);
});

// Lightweight migrations (idempotent — safe to run every startup) (The pool itself is
// required up by the health check, which probes it.)

// Schema: versioned migrations in backend/migrations/*.sql (db/migrate.js).
const { migrate } = require('./db/migrate');
// The free-tier meters' memory across restarts (migration 075): boot loads it, shutdown
// writes what is still waiting.
const usageStore = require('./services/usageStore');

// Post-boot data tasks — not schema, so not migrations.
async function postBootTasks() {
  // RECORD ACCESS. This is the only path in the app that grants `role='admin'`,
  // and admin is the role that can read reported images — "sometimes from a
  // minor's camera roll", in routes/admin.js's own words — hide content and ban
  // accounts. It used to run under a bare `.catch(() => {})`, which meant the
  // grant was invisible on both outcomes at once: a success wrote nothing
  // anywhere, and a FAILURE was swallowed silently, so a boot where the promotion
  // did not happen looked exactly like a boot where it did. The first time that
  // matters is an incident review asking who held admin on a given day, and the
  // answer was "no idea".
  if (process.env.ADMIN_USER_IDS) {
    const ids = process.env.ADMIN_USER_IDS.split(',').map(s => parseInt(s.trim(), 10)).filter(Number.isInteger);
    if (ids.length > 0) {
      try {
        const granted = await pool.query(
          `UPDATE users SET role = 'admin' WHERE id = ANY($1) AND role != 'admin' RETURNING id`,
          [ids]
        );
        // Both facts are worth a line.
        console.log(`[admin-provisioning] configured admin ids: ${ids.join(', ')}`);
        if (granted.rows.length > 0) {
          console.warn(`[admin-provisioning] GRANTED admin to user ids: ${granted.rows.map(r => r.id).join(', ')}`);
        }
      } catch (err) {
        // Not fatal — the app serves fine without a moderation console — but it must
        // never again be silent.
        console.error('[admin-provisioning] FAILED to apply ADMIN_USER_IDS:', err.message);
      }
    }
  }
  // Demo stories are stock picsum placeholders belonging to the seeded demo accounts.
  if (process.env.KEEP_DEMO_STORIES === '1') {
    await pool.query(
      `UPDATE stories SET expires_at = NOW() + INTERVAL '24 hours'
       WHERE image_url LIKE 'https://picsum.photos/seed/flock%' AND expires_at < NOW()`
    ).catch((e) => console.warn('Demo story refresh failed:', e.message));
  }
}

const PORT = process.env.PORT || 5000;


//      when the global leg crosses 80%, rather than a throttled console.error
//      nobody reads."
//
// THE ADMIN COST PANEL IS NOT THIS. routes/admin.js already reads several
// statuses, and that is genuinely useful, but it is a PULL: it answers the
// question on the day somebody thinks to ask it. A ceiling that is reached at
// 3pm and never mentioned is discovered from the invoice, or from a user saying
// the app stopped loading venues. This is the push half.
const MONEY_WATCH_INTERVAL_MS = 15 * 60 * 1000;
const MONEY_WARN_FRACTION = 0.8;

// leg name -> the UTC day it last spoke about, so each leg speaks at most once
// per day per level.
const moneyWatchSaid = new Map();

function sayOnceToday(leg, level, day, message, extra) {
  const key = `${leg}:${level}`;
  // THE DAY IS ONLY A DEDUPE KEY IF THERE IS ONE. moneyWatchSaid.get(key) is
  // undefined before a leg has ever spoken, so a status reader that came back
  // without a `day` compared equal to "already said this today" on its very
  // first call and that leg went silent forever. All six readers return one
  // today; the point is that a seventh that does not would turn the alarm into
  // the thing that fails quietly, which is precisely the failure this watch
  // exists to end. A missing day means the reader is broken, and a broken
  // reader is a reason to talk more rather than less.
  if (typeof day === 'string' && day && moneyWatchSaid.get(key) === day) return;
  moneyWatchSaid.set(key, day);
  // The 'MONEY' token is what utils/visionBudget.js already uses, so one grep
  // over the Railway log finds every spend event whatever raised it.
  console.error(`🛡️ MONEY: ${message}`);
  // Sentry is the half that reaches a person who is not reading the log.
  Sentry.captureMessage(`MONEY: ${message}`, {
    level: level === 'exhausted' ? 'error' : 'warning',
    tags: { money_leg: leg, money_level: level },
    extra: { day, ...extra },
  });
}

// leg name -> { day, nextTryAt }, the page's own record, kept apart from
// moneyWatchSaid. `day` is the day a page about that leg reached somebody,
// and it is written only when opsAlert answers sent or already-sent-today.
const moneyWatchPaged = new Map();
const MONEY_PAGE_RETRY_MS = 10 * 60 * 1000;

// The log line and Sentry are dead ends on this deployment: the Railway log nobody reads,
// and a Sentry that is a no-op while SENTRY_DSN is unset.
function pageMoneyLeg(leg, day, title, message) {
  const now = Date.now();
  const state = moneyWatchPaged.get(leg) || { day: null, nextTryAt: 0 };
  // Same rule as sayOnceToday: a missing day cannot mark a page as done.
  if (typeof day === 'string' && day && state.day === day) return;
  if (now < state.nextTryAt) return;
  state.nextTryAt = now + MONEY_PAGE_RETRY_MS;
  moneyWatchPaged.set(leg, state);
  Promise.resolve(require('./services/opsAlert').opsAlert({
    key: `money_${leg}`,
    subject: `Flock: ${title}`,
    text: [
      message,
      '',
      'The daily ceilings reset at 00:00 UTC and the photo budget on the 1st.',
      'Each daily ceiling is a constant beside its own counter, in the files',
      'listed at the top of the money watch in backend/server.js, so raising one',
      'needs a deploy. The photo budget is PHOTO_BUDGET_USD_PER_YEAR on the',
      'Railway service.',
      '',
      'This alert repeats at most once a day per budget.',
    ].join('\n'),
    push: { title, body: message },
    tag: '[moneyWatch]',
  })).then((out) => {
    if (out && (out.sent || out.skipped === 'already-sent-today')) state.day = day;
  }).catch(() => {});
}

// One leg: used against its ceiling, plus the sentence to say.
function checkMoneyLeg({ leg, day, used, ceiling, noun, atCeiling, atWarn, title }) {
  if (!Number.isFinite(used) || !Number.isFinite(ceiling) || ceiling <= 0) return;
  const pct = Math.round((used / ceiling) * 100);
  const numbers = `${used}/${ceiling} ${noun} (${pct}%) on ${day}`;
  if (used >= ceiling) {
    const said = `${atCeiling} ${numbers}`;
    sayOnceToday(leg, 'exhausted', day, said, { used, ceiling, pct });
    // On every exhausted reading, not only the one the log speaks on: the
    // page keeps its own day, so one that reached nobody is tried again.
    if (title) pageMoneyLeg(leg, day, title, said);
    return;
  }
  if (used >= ceiling * MONEY_WARN_FRACTION) {
    sayOnceToday(leg, 'warn', day, `${atWarn} ${numbers}`, { used, ceiling, pct });
  }
}

async function runMoneyWatch() {
  // Places. The one with no voice of its own at all.
  try {
    const s = require('./utils/placesBudget').placesBudgetStatus(null);
    checkMoneyLeg({
      leg: 'places-global', day: s.day, used: s.globalUsed, ceiling: s.limits.globalDaily,
      noun: 'paid Google Places calls',
      atCeiling: 'Google Places DAILY CEILING REACHED. Venue search, the crowd card, the owner dashboard and Birdie venue lookups all answer 429 until 00:00 UTC.',
      atWarn: 'Google Places daily budget is nearly spent.',
      title: 'Venue search is off until 00:00 UTC',
    });
    // Worth its own line, because the two have completely different answers.
    checkMoneyLeg({
      leg: 'places-unauth', day: s.day, used: s.unauthUsed, ceiling: s.limits.unauthDaily,
      noun: 'paid Places calls from doors with no account',
      atCeiling: 'The UNAUTHENTICATED Places share is spent. Venue badges, the photo proxy and the public demo are refusing until 00:00 UTC; the signed-in product still has its reserve.',
      atWarn: 'The unauthenticated Places share is nearly spent.',
      title: 'Public venue lookups are off until 00:00 UTC',
    });
  } catch (e) { console.error('[moneyWatch] places read failed:', e && e.message); }

  // Places health — the leg that is NOT about money, and the reason it exists.
  try {
    const h = require('./utils/placesHealth').placesHealthStatus();
    if (h.unhealthy) {
      const mins = Math.round(h.failingForMs / 60000);
      const forPhrase = mins >= 120 ? `${Math.round(mins / 60)} hours`
        : mins >= 1 ? `${mins} minutes` : 'less than a minute';
      const why = h.reasons.length ? ` Google said: ${h.reasons.join(', ')}.` : '';
      sayOnceToday('places-health', 'exhausted', h.day,
        'GOOGLE PLACES IS FAILING. Venue search, venue photos, the crowd card and '
        + 'the public demo are all degraded or blank. '
        + `${h.consecutiveFailures} calls in a row have failed over the last ${forPhrase}.${why} `
        + 'This is NOT a spend ceiling: check the Google Cloud console for the '
        + 'project that owns GOOGLE_PLACES_API_KEY (billing, and the '
        + 'SearchTextRequest per day quota).',
        { consecutiveFailures: h.consecutiveFailures, failingForMs: h.failingForMs, reasons: h.reasons });
        // AND THE HALF THAT REACHES A PERSON. Both lines above are dead ends on
        // this deployment: console.error goes to the Railway log, which carried
        // this exact outage for five days unread, and Sentry is a no-op because
        // SENTRY_DSN is unset (the boot log says so on every deploy). The alert
        // (an email and a push to the admins) dedupes through ops_alert_ledger in
        // Postgres rather than sayOnceToday's in-memory map, because migration
        // 058 exists precisely because a restart resets that map and mails
        // twice. That is also why this leg does not go through pageMoneyLeg:
        // this is the one alert for this leg.
        await require('./services/placesOutageAlert').runPlacesOutageAlert(h);
    }
    // The photo proxy's own leg.
    const p = h.photos;
    if (p && p.unhealthy) {
      const why = p.reasons.length ? ` Google said: ${p.reasons.join(', ')}.` : '';
      sayOnceToday('places-photos-health', 'exhausted', p.day,
        'GOOGLE PLACE PHOTOS IS FAILING. Venue photos that are not already cached are blank. '
        + `${p.consecutiveFailures} photo lookups in a row have failed.${why} `
        + 'Check the GetPhotoMediaRequestPerDayPerProject quota.',
        { consecutiveFailures: p.consecutiveFailures, failingForMs: p.failingForMs, reasons: p.reasons });
      await require('./services/placesOutageAlert').runPlacesPhotoOutageAlert(p);
    }
  } catch (e) { console.error('[moneyWatch] places health read failed:', e && e.message); }

  // Vision. It already logs at its own thresholds; this adds the Sentry half
  // its inventory row asks for, and says out loud what exhaustion costs.
  try {
    const s = require('./utils/visionBudget').visionBudgetStatus(null);
    checkMoneyLeg({
      leg: 'vision-global', day: s.day, used: s.globalUsed, ceiling: s.limits.globalDaily,
      noun: 'billed Cloud Vision screens',
      atCeiling: 'Cloud Vision DAILY CEILING REACHED. Image screening fails CLOSED by design, so EVERY photo upload in the app (chat, DM, story, avatar) is refused until 00:00 UTC.',
      atWarn: 'Cloud Vision daily budget is nearly spent; photo uploads stop entirely when it runs out.',
      title: 'Photo uploads are off until 00:00 UTC',
    });
  } catch (e) { console.error('[moneyWatch] vision read failed:', e && e.message); }

  // Gemini, denominated in tokens rather than requests, which is the whole
  // reason aiLimiter is not this number.
  try {
    const s = require('./services/birdieUsage').geminiSpendStatus(null);
    checkMoneyLeg({
      leg: 'gemini-global', day: s.day, used: s.globalUsed, ceiling: s.limits.globalDaily,
      noun: 'Gemini tokens',
      atCeiling: 'Gemini DAILY TOKEN CEILING REACHED. Birdie and the Roost advisor answer 429 until 00:00 UTC.',
      atWarn: 'The Gemini daily token budget is nearly spent.',
      title: 'Birdie is off until 00:00 UTC',
    });
  } catch (e) { console.error('[moneyWatch] gemini read failed:', e && e.message); }

  // Silent until now, exactly like the Places one.
  try {
    const s = require('./services/mlPredictor').eventBudgetStatus();
    checkMoneyLeg({
      leg: 'events-global', day: s.day, used: s.globalUsed, ceiling: s.limits.globalDaily,
      noun: 'Ticketmaster lookups',
      atCeiling: 'The Ticketmaster DAILY BUDGET is spent. Event search and the advisor\'s event facts answer 429 until 00:00 UTC.',
      atWarn: 'The Ticketmaster daily budget is nearly spent.',
      title: 'Event search is off until 00:00 UTC',
    });
    checkMoneyLeg({
      leg: 'events-unauth', day: s.day, used: s.unauthUsed, ceiling: s.limits.unauthDaily,
      noun: 'Ticketmaster lookups from doors with no account',
      atCeiling: 'The UNAUTHENTICATED Ticketmaster share is spent; the signed-in product still has its reserve.',
      atWarn: 'The unauthenticated Ticketmaster share is nearly spent.',
      title: 'Public event lookups are off until 00:00 UTC',
    });
  } catch (e) { console.error('[moneyWatch] events read failed:', e && e.message); }

  // The night-context sweep's own Ticketmaster slice.
  try {
    const s = require('./services/nightContext').nightContextBudgetStatus();
    checkMoneyLeg({
      leg: 'nightcontext-global', day: s.day, used: s.globalUsed, ceiling: s.limits.globalDaily,
      noun: 'night-context Ticketmaster lookups',
      atCeiling: 'The night-context sweep has spent its Ticketmaster budget. Tonight\'s listings will not be snapshotted, and the advisor cannot answer about this night later.',
      atWarn: 'The night-context Ticketmaster budget is nearly spent.',
      title: 'Night snapshots are paused until 00:00 UTC',
    });
  } catch (e) { console.error('[moneyWatch] nightContext read failed:', e && e.message); }

  try {
    const s = await require('./services/photoStore').photoSpendStatus();
    checkMoneyLeg({
      leg: 'photo-month', day: new Date().toISOString().slice(0, 7),
      used: s.monthUsed, ceiling: s.limits.fetchesPerMonth,
      noun: 'Places photo fetches this month',
      atCeiling: 'The Places photo MONTH budget is spent. Cached photos keep serving; a venue nobody has viewed this month has no picture until the 1st.',
      atWarn: 'The Places photo month budget is nearly spent.',
    });
  } catch (e) { console.error('[moneyWatch] photo read failed:', e && e.message); }

  // Read on this timer because the window is the same fifteen minutes.
  await require('./services/serverFaultAlert').runServerFaultAlert();

  // Push that is off before any send could fail: FIREBASE_SERVICE_ACCOUNT unset in
  // production, or the SDK that never started.
  try {
    require('./services/firebaseService').checkPushHealth();
  } catch (e) { console.error('[moneyWatch] push health read failed:', e && e.message); }
}

let crowdAlertsInterval = null;
let crowdAlertsKickoff = null;
let nightContextInterval = null;
let nightContextKickoff = null;
let venueDigestInterval = null;
let venueDigestKickoff = null;
let photoPruneInterval = null;
let photoPruneKickoff = null;
let storyPurgeInterval = null;
let storyPurgeKickoff = null;
let evidencePurgeInterval = null;
let evidencePurgeKickoff = null;
let refreshPruneInterval = null;
let refreshPruneKickoff = null;
let flockSweepInterval = null;
let flockSweepKickoff = null;
let reconfirmSweepInterval = null;
let reconfirmSweepKickoff = null;
let roostNoticeInterval = null;
let roostNoticeKickoff = null;
let moneyWatchInterval = null;
let moneyWatchKickoff = null;
let heartbeatInterval = null;
let heartbeatKickoff = null;
let modelWarmKickoff = null;
let costHeartbeatInterval = null;
let costHeartbeatKickoff = null;
let dbWatchInterval = null;
let crashReportPruneInterval = null;
let crashReportPruneKickoff = null;
let neighborProbeInterval = null;
let neighborProbeKickoff = null;

async function boot() {
  try {
    await migrate(pool);
  } catch (e) {
    // The cause now prints with it, always.
    console.error('FATAL: migration failed — refusing to serve on a half-applied schema.');
    console.error('CAUSE:', e && e.message ? e.message : e);
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 3).join('\n'));
    process.exit(1);
  }
  // After migrate() because the table is migration 075, before listen() so no request is
  // metered against an empty count.
  await usageStore.hydrate();
  await postBootTasks();

  server.listen(PORT, () => {
    console.log(`Flock API running on port ${PORT} [${process.env.NODE_ENV || 'development'}]`);
  });

  // services/mlPredictor.js loads the 11 MB ONNX artifact lazily, memoised,
  // and with a catch that guarantees a failed load degrades to the rule engine
  // once instead of for ever. That design is right and stays. What was wrong
  // is WHO paid for it: the load is triggered by the first request that
  // reaches the predictor, and the app fires POST /api/crowd/batch on boot for
  // every returning user, so after every deploy some real person's app open
  // ate the whole session build — measured at 389 ms, inside a request that
  // renders nothing on their first screen.
  modelWarmKickoff = setTimeout(() => {
    try {
      require('./services/mlPredictor').init().catch(() => {});
    } catch { /* the predictor falls back to the rule engine on its own */ }
  }, 5 * 1000);

  // The database, asked once a minute by the server itself, because nothing else asks:
  // Railway calls /api/health only at deploy time.
  const { createDbWatch, DB_WATCH_INTERVAL_MS } = require('./services/dbOutageAlert');
  const dbWatch = createDbWatch({ probe: probeDbHealth });
  dbWatchInterval = setInterval(() => {
    dbWatch.tick().catch((e) => console.error('[db-watch] tick failed:', e && e.message));
  }, DB_WATCH_INTERVAL_MS);
  dbWatchInterval.unref();

  // Kickoff is staggered two minutes out so boot-time sweeps do not contend for the pool.
  const { runCollectionHeartbeat, SWEEP_INTERVAL_MS: HEARTBEAT_MS } = require('./services/collectionHeartbeat');
  heartbeatInterval = setInterval(runCollectionHeartbeat, HEARTBEAT_MS);
  heartbeatKickoff = setTimeout(runCollectionHeartbeat, 2 * 60 * 1000);
  const { runCostHeartbeat, SWEEP_INTERVAL_MS: COST_HEARTBEAT_MS } = require('./services/costHeartbeat');
  costHeartbeatInterval = setInterval(runCostHeartbeat, COST_HEARTBEAT_MS);
  costHeartbeatKickoff = setTimeout(runCostHeartbeat, 3 * 60 * 1000);

  // Proactive crowd alerts — check every 15 minutes
  const { checkCrowdAlerts } = require('./services/crowdAlerts');
  crowdAlertsInterval = setInterval(checkCrowdAlerts, 15 * 60 * 1000);
  // Run once after a short delay on startup
  crowdAlertsKickoff = setTimeout(checkCrowdAlerts, 30 * 1000);

  // Env-gated, default ON: the sweep is cheap, pure-write, and never throws.
  const { runNightContextSweep, nightContextEnabled, NIGHT_CONTEXT_INTERVAL_MS } = require('./services/nightContext');
  if (nightContextEnabled()) {
    nightContextInterval = setInterval(runNightContextSweep, NIGHT_CONTEXT_INTERVAL_MS);
    // First run shortly after boot, staggered behind the crowd-alerts kickoff
    // so the two sweeps do not contend for the pool on the same tick.
    nightContextKickoff = setTimeout(runNightContextSweep, 45 * 1000);
  }

  // Monday venue digest — hourly sweep, and every send is gated inside the
  // service: DIGEST_ENABLED (default OFF, so this is a no-op that reads
  // nothing until it is flipped), Monday morning on the venue's own clock,
  // notification_prefs.weekly, tier, and a durable venue_digest_sends claim
  // (migration 033) so overlapping deploy containers cannot double-mail.
  const { runVenueDigestSweep } = require('./services/venueDigest');
  const digestSweep = () => runVenueDigestSweep().catch((e) => console.error('[venueDigest] sweep failed:', e.message));
  venueDigestInterval = setInterval(digestSweep, 60 * 60 * 1000);
  // Staggered behind the other two kickoffs for the same pool-contention reason.
  venueDigestKickoff = setTimeout(digestSweep, 60 * 1000);

  // Expire cached Places photos. This is a TERMS obligation and not
  // housekeeping: caching Places content is permitted only temporarily, so a
  // row past PHOTO_CACHE_TTL_MS has to leave the disk whether or not anything
  // is short of space. The read path already treats an expired row as a miss;
  // this is what makes the deletion real. Hourly, because the window is 30 days
  // and the only cost of being an hour late is an hour.
  const { prunePhotoStore } = require('./services/photoStore');
  const photoPrune = () => prunePhotoStore().catch((e) => console.error('[photoStore] prune failed:', e.message));
  photoPruneInterval = setInterval(photoPrune, 60 * 60 * 1000);
  photoPruneKickoff = setTimeout(photoPrune, 75 * 1000);

  // Delete expired stories. The route deletes them opportunistically off a
  // feed read, a successful post and a delete, and that is a floor rather than
  // a scheduler: the only trigger that ran on its own was the tail of
  // GET /api/stories, and the shipping client never calls that route, so a
  // table of expired rows in a process nobody posts to stayed full forever.
  const { purgeExpiredStories } = require('./routes/stories');
  // The purge throws on failure rather than catching, so this wrapper is where
  // it reports each run to the stalled-job check (utils/serverFault.js).
  const storyPurge = () => purgeExpiredStories()
    .then(() => recordJobRun('storyPurge', true, null, 60 * 60 * 1000))
    .catch((e) => {
      recordJobRun('storyPurge', false, e, 60 * 60 * 1000);
      console.error('[stories] purge failed:', e.message);
    });
  storyPurgeInterval = setInterval(storyPurge, 60 * 60 * 1000);
  // Staggered off the photo prune so two DELETE sweeps do not open on the same
  // tick of a cold boot.
  storyPurgeKickoff = setTimeout(storyPurge, 105 * 1000);

  // The privacy policy states the period after the close; hourly, like the story purge,
  // because that period is a week and being an hour late costs an hour.
  const { purgeClosedReportEvidence, EVIDENCE_PURGE_INTERVAL_MS } = require('./utils/reportEvidence');
  const evidencePurge = () => purgeClosedReportEvidence()
    .catch((e) => console.error('[moderation] saved report copy purge failed:', e && e.message));
  evidencePurgeInterval = setInterval(evidencePurge, EVIDENCE_PURGE_INTERVAL_MS);
  // 95s: between the completion sweep's 90s and the reconfirm sweep's 100s,
  // same stagger reason as its neighbours.
  evidencePurgeKickoff = setTimeout(evidencePurge, 95 * 1000);

  // Delete refresh credentials that can never renew anything again
  // (services/refreshTokens.js).
  const { pruneExpiredRefreshTokens } = require('./services/refreshTokens');
  const refreshPrune = () => pruneExpiredRefreshTokens()
    .catch((e) => console.error('[auth] refresh credential prune failed:', e && e.message));
  refreshPruneInterval = setInterval(refreshPrune, 60 * 60 * 1000);
  // 115s: between the roost notice kickoff's 110s and the money watch's 120s,
  // same stagger reason.
  refreshPruneKickoff = setTimeout(refreshPrune, 115 * 1000);
  // Crash reports sent from the crash screen are kept 90 days, which the
  // privacy policy says in so many words, so the delete runs on a timer of
  // its own rather than waiting for the next report to arrive
  // (routes/clientCrash.js). Hourly for the same reason as the two above.
  const { pruneCrashReports } = require('./routes/clientCrash');
  const crashPrune = () => pruneCrashReports().catch((e) => console.error('[client-crash] prune failed:', e.message));
  crashReportPruneInterval = setInterval(crashPrune, 60 * 60 * 1000);
  // 117s, two seconds after the refresh credential prune, same stagger reason.
  crashReportPruneKickoff = setTimeout(crashPrune, 117 * 1000);

  // Finish plans whose night is over.
  const { runFlockCompletionSweep, flockSweepEnabled, FLOCK_SWEEP_INTERVAL_MS } = require('./services/flockSweep');
  if (flockSweepEnabled()) {
    // `io` rides along so a swept flock's members hear about it live; the sweep treats it
    // as optional and never lets a fan-out failure reach the timer.
    flockSweepInterval = setInterval(() => runFlockCompletionSweep(io), FLOCK_SWEEP_INTERVAL_MS);
    // Last in the kickoff stagger (30s, 45s, 60s, 75s), same pool-contention
    // reason as its neighbours.
    flockSweepKickoff = setTimeout(() => runFlockCompletionSweep(io), 90 * 1000);
  }

  // window, opened a few hours before each confirmed plan.
  const { runReconfirmSweep, RECONFIRM_SWEEP_INTERVAL_MS } = require('./services/reconfirmSweep');
  if (flockSweepEnabled()) {
    reconfirmSweepInterval = setInterval(() => runReconfirmSweep(io), RECONFIRM_SWEEP_INTERVAL_MS);
    // 100s: after the completion sweep's 90s, same stagger reason.
    reconfirmSweepKickoff = setTimeout(() => runReconfirmSweep(io), 100 * 1000);
  }

  const { runRoostNoticeSweep, ROOST_NOTICE_SWEEP_INTERVAL_MS } = require('./services/roostNotice');
  const roostNoticeSweep = () => runRoostNoticeSweep().catch((e) => console.error('[roost-notice] sweep failed:', e && e.message));
  roostNoticeInterval = setInterval(roostNoticeSweep, ROOST_NOTICE_SWEEP_INTERVAL_MS);
  // 110s: after the reconfirm kickoff's 100s, same stagger reason.
  roostNoticeKickoff = setTimeout(roostNoticeSweep, 110 * 1000);

  // The neighbour box probe (services/neighborBoxProbe.js): production's plan for the
  // read that holds the homepage demo's slow cold builds, one line every six hours.
  const { runNeighborBoxProbe, probeEnabled: neighborProbeEnabled, PROBE_INTERVAL_MS: NEIGHBOR_PROBE_MS, PROBE_KICKOFF_MS: NEIGHBOR_PROBE_KICKOFF_MS } = require('./services/neighborBoxProbe');
  if (neighborProbeEnabled()) {
    neighborProbeInterval = setInterval(runNeighborBoxProbe, NEIGHBOR_PROBE_MS);
    neighborProbeKickoff = setTimeout(runNeighborBoxProbe, NEIGHBOR_PROBE_KICKOFF_MS);
  }

  // The money watch. Registered LAST because it reads what the others spend,
  // and every read is non-consuming. See its block above for why it exists.
  const moneyWatch = () => runMoneyWatch().catch((e) => console.error('[moneyWatch] sweep failed:', e && e.message));
  moneyWatchInterval = setInterval(moneyWatch, MONEY_WATCH_INTERVAL_MS);
  moneyWatchKickoff = setTimeout(moneyWatch, 120 * 1000);
}

// Deploys happen many times a day, so "what SIGTERM does" is this app's single most
// common failure mode.
const SHUTDOWN_DEADLINE_MS = 8000; // under Railway's kill window, far above any legit request

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) {
    // A second signal is the operator (or the platform) insisting. Obey now.
    console.error(`[shutdown] second ${signal} — exiting immediately`);
    process.exit(1);
    return;
  }
  shuttingDown = true;
  console.log(`[shutdown] ${signal} received — draining (deadline ${SHUTDOWN_DEADLINE_MS}ms)`);

  // unref()'d so the timer never holds an otherwise-finished process open; if
  // the drain completes first, the exit(0) below wins and this never fires.
  setTimeout(() => {
    console.error('[shutdown] deadline hit with work still open — exiting anyway');
    process.exit(0);
  }, SHUTDOWN_DEADLINE_MS).unref();

  if (heartbeatInterval) clearInterval(heartbeatInterval);
  if (heartbeatKickoff) clearTimeout(heartbeatKickoff);
  if (modelWarmKickoff) clearTimeout(modelWarmKickoff);
  // First to go after the timers above: a probe into a pool that is being
  // closed would read as the database going down on every deploy.
  if (dbWatchInterval) clearInterval(dbWatchInterval);
  if (costHeartbeatInterval) clearInterval(costHeartbeatInterval);
  if (costHeartbeatKickoff) clearTimeout(costHeartbeatKickoff);
  if (crowdAlertsInterval) clearInterval(crowdAlertsInterval);
  if (crowdAlertsKickoff) clearTimeout(crowdAlertsKickoff);
  if (nightContextInterval) clearInterval(nightContextInterval);
  if (nightContextKickoff) clearTimeout(nightContextKickoff);
  if (venueDigestInterval) clearInterval(venueDigestInterval);
  if (venueDigestKickoff) clearTimeout(venueDigestKickoff);
  if (photoPruneInterval) clearInterval(photoPruneInterval);
  if (photoPruneKickoff) clearTimeout(photoPruneKickoff);
  if (storyPurgeInterval) clearInterval(storyPurgeInterval);
  if (storyPurgeKickoff) clearTimeout(storyPurgeKickoff);
  if (evidencePurgeInterval) clearInterval(evidencePurgeInterval);
  if (evidencePurgeKickoff) clearTimeout(evidencePurgeKickoff);
  if (refreshPruneInterval) clearInterval(refreshPruneInterval);
  if (refreshPruneKickoff) clearTimeout(refreshPruneKickoff);
  if (crashReportPruneInterval) clearInterval(crashReportPruneInterval);
  if (crashReportPruneKickoff) clearTimeout(crashReportPruneKickoff);
  if (flockSweepInterval) clearInterval(flockSweepInterval);
  if (flockSweepKickoff) clearTimeout(flockSweepKickoff);
  if (reconfirmSweepInterval) clearInterval(reconfirmSweepInterval);
  if (reconfirmSweepKickoff) clearTimeout(reconfirmSweepKickoff);
  if (roostNoticeInterval) clearInterval(roostNoticeInterval);
  if (roostNoticeKickoff) clearTimeout(roostNoticeKickoff);
  if (neighborProbeInterval) clearInterval(neighborProbeInterval);
  if (neighborProbeKickoff) clearTimeout(neighborProbeKickoff);
  if (moneyWatchInterval) clearInterval(moneyWatchInterval);
  if (moneyWatchKickoff) clearTimeout(moneyWatchKickoff);

  // Close socket clients FIRST: a live WebSocket is an open connection and server.close()
  // waits on open connections indefinitely.
  try { io.engine.close(); } catch (err) {
    console.error('[shutdown] socket close failed:', err?.message || err);
  }

  // Stop accepting connections and let in-flight HTTP requests finish...
  server.close(() => {
    usageStore.flushNow()
      .catch((err) => console.error('[shutdown] meter flush failed:', err?.message || err))
      .then(() => pool.end())
      .catch((err) => console.error('[shutdown] pool.end failed:', err?.message || err))
      .finally(() => {
        console.log('[shutdown] drained cleanly');
        process.exit(0);
      });
  });
  // Idle keep-alive connections hold no request but count as open — without this, close()
  // waits out their keep-alive timers for nothing.
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

//   * Before listen(): migrate() has its own try/catch that exits 1, but
//     postBootTasks() does not. It caught its two inner awaits when it was
//     written; a third one added later without a .catch() would reject the
//     whole boot, the port would never open, and the process would sit alive
//     and idle forever. Railway's health check fails a deploy on that, but the
//     container keeps running with nothing in the log except one
//     [unhandledRejection] line.
boot().catch((e) => {
  console.error('FATAL: boot failed after migrations — the process is not fully started, exiting.');
  console.error('CAUSE:', e && e.message ? e.message : e);
  if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 5).join('\n'));
  process.exit(1);
});

module.exports = { app, server, io };
