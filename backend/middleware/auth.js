const { createSecretKey } = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const { prepared } = require('../db/prepared');
// Admin access keys (migration 135). Every variant below hands a key bearer to
// this file before it verifies anything; see the top of middleware/adminKeys.js.
const adminKeys = require('./adminKeys');

// The ACCESS token's life. It stays short on purpose: it is the bearer
// credential every request and socket carries, so it is the one a theft
// yields, and a ban or a sign-out that does not bump token_version only bites
// once it runs out. What keeps a person signed in past it is the separate
// refresh credential (services/refreshTokens.js, POST /api/auth/refresh),
// which is stored server-side, rotated on every use, bound to token_version
// and revocable on its own. Before that existed this number was also how long
// anybody stayed signed in: everyone was signed out a day after signing in.
const TOKEN_EXPIRY = '24h';

const TOKEN_ALGORITHMS = ['HS256'];

let jwtKeySource;
let jwtKeyObject;
function jwtVerifyKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) return secret;
  if (secret !== jwtKeySource) {
    jwtKeyObject = createSecretKey(Buffer.from(secret));
    jwtKeySource = secret;
  }
  return jwtKeyObject;
}

// ONE LOOKUP PER REQUEST, HOWEVER MANY ROUTERS IT CROSSES. server.js mounts
// /api/flocks twice and two bare /api catch-alls, each router running
// router.use(authenticate), so a request pays for every router it passes on
// the way to the one that serves it: GET /api/flocks/:id/messages verified its
// token and read its user row three times, GET /api/dm twice. A later pass
// reuses the first pass's token and row when the header is the same, but only
// from a pass that checked the token's clock, and every pass still applies its
// own token-version, ban and unverified-account checks to that row, so an
// allowBanned or allowExpired mount answers as it did and a stricter one after
// it still refuses.
const VERIFIED_BEARER = Symbol('verifiedBearer');

// Every Flock JWT carries the issuing user's token_version as `tv` (migration
// 009). Bumping users.token_version invalidates every token outstanding for
// that id — the OAuth account-claim in routes/auth.js and any password change
// do exactly that, which is what makes the claim actually evict a squatter
// instead of leaving them a live 24h session on the victim's account.
//
// The one normalisation rule, exported (B3): "anything that is not an integer
// reads as version 0". Two other files compare token versions on paths this
// middleware never runs — sockets/handlers.js revalidates live connections and
// routes/checkin.js tryAuth reads a token on a route that must also serve
// anonymous taps — and each carried its own copy of this predicate. A copy is
// how the missing-claim rule drifts: change it here and the socket keeps (or
// drops) sessions under the old rule. Both now import this function.
function tokenVersionOf(value) {
  return Number.isInteger(value) ? value : 0;
}

function issuedTokenVersion(decoded) {
  return tokenVersionOf(decoded?.tv);
}

function currentTokenVersion(row) {
  return tokenVersionOf(row?.token_version);
}

// hasFreshSession in routes/users.js, which must not treat a renewal as a
// fresh sign-in for deletion and export, and the device-token claim in
// routes/notifications.js, which must not let a renewed old session look newer
// than a later sign-in. Left out, it is now, which is right for every caller
// that mints at an actual sign-in.
function signUserToken(user, { authTime } = {}) {
  const signedIn = Number.isInteger(authTime) && authTime > 0
    ? authTime
    : Math.floor(Date.now() / 1000);
  return jwt.sign(
    { userId: user.id, tv: currentTokenVersion(user), auth_time: signedIn },
    process.env.JWT_SECRET,
    { expiresIn: TOKEN_EXPIRY }
  );
}

// When the session a verified token belongs to signed in, in seconds, or null.
function signedInAt(decoded) {
  if (Number.isInteger(decoded?.auth_time) && decoded.auth_time > 0) return decoded.auth_time;
  if (Number.isInteger(decoded?.iat) && decoded.iat > 0) return decoded.iat;
  return null;
}

// Express requests re-authenticate on every call, so they die immediately —
// but a Socket.io connection authenticates ONCE, at the handshake, and then
// lives for as long as the TCP connection does. So the round-13 OAuth
// account-claim (and any password change) revoked the REST session and left
// the intruder's live socket subscribed to `user:{id}`, which is the room
// every DM, flock message, venue vote, flock invite and location_update is
// delivered to. routes/admin.js already knew this for bans
// (`io.in(...).disconnectSockets(true)` after a ban commits); nothing did it
// for a token_version bump.
//
// This is the IMMEDIATE half. sockets/handlers.js separately revalidates every
// live connection on a timer (SESSION_RECHECK_MS), which catches bumps made by
// code that never calls this — but only after up to a minute, during which the
// intruder is still reading. Anything that bumps token_version must call this
// as well. As of an earlier change all four callers do: the Google claim, the Apple
// claim and the squat eviction in routes/auth.js, the completed password reset
// in the same file, /logout-all, and the password change in routes/users.js
// (which this comment used to record as the outstanding gap — it is closed).
function revokeUserSessions(io, userId) {
  if (userId === undefined || userId === null) return false;
  // The device rows go with the sessions.
  pool.query('DELETE FROM device_tokens WHERE user_id = $1', [userId])
    .catch((err) => console.error(`[auth] device token revocation failed for user ${userId}:`, err.message));
  if (!io) return false;
  try {
    io.in(`user:${userId}`).disconnectSockets(true);
    return true;
  } catch (err) {
    console.error(`[auth] socket revocation failed for user ${userId}:`, err.message);
    return false;
  }
}

// An unconfirmed account cannot set payment handles, add friends or join flocks, the things
// somebody could gain by registering another person's address. The rest stays open, so a
// mistyped address is not a dead end. Crowd reports stay open too, since only verified ones move
// a number.
//
// A backstop for requireVerified on the routes. Patterns are anchored and matched against
// Express's own path, never the query string.
const UNVERIFIED_DENY = [
  // 1. Payment handles — routes/users.js
  { method: 'PUT', pattern: /^\/api\/users\/venmo-username$/ },
  { method: 'PUT', pattern: /^\/api\/users\/payment-methods$/ },
  // 2. Friendships — routes/friends.js. `request` is included as well as
  //    `accept`: a squatter's outgoing request is half of an accepted edge, and
  //    the victim accepting it is the attack working.
  { method: 'POST', pattern: /^\/api\/friends\/(request|accept|add-by-code)$/ },
  // Contact discovery resolves an address book to names and faces.
  { method: 'POST', pattern: /^\/api\/friends\/find-by-phone$/ },
  // 3. Flock membership — routes/flocks.js. Creating a flock makes you its
  //    first member, so it belongs on the list next to join and invite.
  { method: 'POST', pattern: /^\/api\/flocks$/ },
  //    `rerun` is the "Do it again" door added with friend flock history: it
  //    creates a NEW flock from an old one with the caller as an accepted
  //    member, which is the same thing POST /api/flocks does and therefore the
  //    same reason to be here. It mounts requireVerified explicitly in
  //    routes/flocks.js, so it is gated today; what it was missing is the
  //    SECOND gate the other four doors have. This list is the backstop for
  //    exactly the case where a refactor drops a requireVerified from a
  //    handler's argument list, and a door protected by one gate fails open
  //    silently when that happens while the other four do not.
  { method: 'POST', pattern: /^\/api\/flocks\/[^/]+\/(join|invite|invite-link|rerun)$/ },
  //    The SECOND door into accepted membership, added with the invite-link
  //    join (routes/guest.js POST /:token/join). It has to be on this list for
  //    the same reason the four above are, and specifically because the B3-4
  //    decision to leave POST /api/feedback OFF the list rests on the premise
  //    that an unverified account cannot manufacture flock-membership evidence
  //    — a premise that a second, ungated join route would have quietly broken.
  { method: 'POST', pattern: /^\/api\/guest\/[^/]+\/join$/ },
  //    The venue side's two doors. Both mount requireVerified explicitly in
  //    routes/venueProfile.js; this is the second gate every other door on
  //    this list has, for the reason the header of this list gives.
  { method: 'POST', pattern: /^\/api\/venue-profile$/ },
  { method: 'POST', pattern: /^\/api\/venue-profile\/request-verification$/ },
];

const UNVERIFIED_MESSAGE =
  'Confirm your email to do this. Check your inbox for the link we sent, or ask for a new one.';

// Normalise one path the way Express's default router settings do: case insensitive,
// trailing slash optional.
function normalizeGatePath(value) {
  let p = String(value || '').toLowerCase().replace(/\/{2,}/g, '/');
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

// The routed path, in both the raw and percent-decoded spellings.
function gateCandidates(req) {
  const raw = `${req.baseUrl || ''}${req.path || ''}`;
  const out = new Set([normalizeGatePath(raw)]);
  try {
    out.add(normalizeGatePath(decodeURIComponent(raw)));
  } catch {
    // Malformed percent-escape. The raw form is what Express routed on, and it
    // is already in the set.
  }
  return out;
}

// users.email_verified is NOT NULL, so in any database this code can actually query it is
// exactly true or false.
function isUnverified(row) {
  return row?.email_verified === false;
}

function unverifiedBlocked(req) {
  const paths = [...gateCandidates(req)];
  return UNVERIFIED_DENY.some(
    (rule) => rule.method === req.method && paths.some((p) => rule.pattern.test(p))
  );
}

// Explicit opt-in for a route that must not run for an unverified account.
function requireVerified(req, res, next) {
  if (!req.user || isUnverified(req.user)) {
    return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
  }
  next();
}

// allowBanned is for what a banned person still needs: deleting their account, the SOS contacts,
// raising an SOS and standing one down. A route opts in by mounting this variant; nothing is
// matched by URL.
//
// allowExpired is for POST /api/auth/logout, so signing out after a day away still retires the
// refresh credential and the phone's push row. Everything else about the token is checked.
//
// An admin access key (flk_admin_) is never taken for a session, whichever variant this is.
function makeAuthenticate({ allowBanned = false, allowExpired = false } = {}) {
  return async function authenticateRequest(req, res, next) {
    const adminKey = adminKeys.adminKeyBearer(req);
    if (adminKey) return adminKeys.handleAdminKeyBearer(req, res, next, adminKey);
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'No token provided' });
      }

      const token = header.split(' ')[1];
      const seen = req[VERIFIED_BEARER];
      let decoded;
      let result;
      if (seen && seen.header === header) {
        ({ decoded, result } = seen);
      } else {
        decoded = jwt.verify(token, jwtVerifyKey(), {
          algorithms: TOKEN_ALGORITHMS,
          ignoreExpiration: allowExpired,
        });

        // `email_verified` is selected BEFORE is_banned deliberately: it keeps
        // the `is_banned, token_version FROM users WHERE id = $1` substring that
        // the existing test harnesses dispatch on intact.
        result = await pool.query(
          prepared('auth-user', 'SELECT id, email, name, role, email_verified, is_banned, token_version FROM users WHERE id = $1'),
          [decoded.userId]
        );

        if (result.rows.length === 0) {
          return res.status(401).json({ error: 'User no longer exists' });
        }
        if (!allowExpired) req[VERIFIED_BEARER] = { header, decoded, result };
      }

      if (issuedTokenVersion(decoded) !== currentTokenVersion(result.rows[0])) {
        return res.status(401).json({ error: 'Session expired, please sign in again' });
      }

      // Banned-user enforcement (A6): a ban locks the account out on the next request,
      // everywhere except the routes that opted in above (account deletion and the SOS
      // path).
      if (result.rows[0].is_banned && !allowBanned) {
        return res.status(403).json({ error: 'This account has been suspended for violating our community guidelines.' });
      }

      // Unverified-account backstop. See UNVERIFIED_DENY above for
      // the rule and why it lives here as well as in the routes.
      if (isUnverified(result.rows[0]) && unverifiedBlocked(req)) {
        return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
      }

      req.user = result.rows[0];
      req.authVia = 'session';
      // routes/notifications.js, which lets a device token move to another
      // account only for a session that signed in no earlier than the one
      // holding it, so a request still in flight from a session that has
      // since signed out cannot take the phone back from whoever signed in
      // after it. The sign-in, not the mint: a renewed token is minted today
      // for a sign-in from last week, and reading its iat would let that old
      // session take the phone back from a newer one. Null when a token
      // carries neither.
      req.tokenIssuedAt = signedInAt(decoded);
      next();
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        console.warn(`Expired token from ${req.ip} at ${new Date().toISOString()}`);
        return res.status(401).json({ error: 'Token expired' });
      }
      if (err.name === 'JsonWebTokenError') {
        console.warn(`Invalid token from ${req.ip} at ${new Date().toISOString()}`);
        return res.status(401).json({ error: 'Invalid token' });
      }
      return res.status(500).json({ error: 'Authentication failed' });
    }
  };
}

const authenticate = makeAuthenticate();
// Opt-in variant for DELETE /api/users/me and the three SOS routes in
// routes/safety.js (see makeAuthenticate above for why each one keeps it).
const authenticateAllowBanned = makeAuthenticate({ allowBanned: true });
// Opt-in variant for POST /api/auth/logout alone (see allowExpired above).
const authenticateAllowExpired = makeAuthenticate({ allowExpired: true });

// The answer to a handshake the server could not CHECK, as opposed to one it checked and
// refused.
const SOCKET_RETRYABLE_MESSAGE = 'Server busy, try again shortly';

function socketRetryableError() {
  const err = new Error(SOCKET_RETRYABLE_MESSAGE);
  err.data = { retryable: true };
  return err;
}

// Socket.io middleware: verify JWT from handshake auth
const authenticateSocket = async (socket, next) => {
  let decoded;
  try {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error('No token provided'));
    }

    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: TOKEN_ALGORITHMS });
  } catch (err) {
    // Expired, tampered or malformed: this credential will be refused the
    // same way on every attempt.
    return next(new Error('Authentication failed'));
  }

  try {
    const result = await pool.query(
      'SELECT id, email, name, role, profile_image_url, email_verified, is_banned, token_version FROM users WHERE id = $1',
      [decoded.userId]
    );

    if (result.rows.length === 0) {
      return next(new Error('User not found'));
    }
    if (issuedTokenVersion(decoded) !== currentTokenVersion(result.rows[0])) {
      return next(new Error('Session expired'));
    }
    if (result.rows[0].is_banned) {
      return next(new Error('Account suspended'));
    }

    socket.user = result.rows[0];
    // sockets/handlers.js re-runs these same checks on a timer for the life of
    // the socket, and revokeUserSessions above cuts it immediately when we
    // already know the session is dead. Neither can be dropped for the other.
    next();
  } catch (err) {
    // The lookup failed, not the credential. See SOCKET_RETRYABLE_MESSAGE.
    console.error('[auth] socket handshake lookup failed:', err?.message || err);
    next(socketRetryableError());
  }
};

module.exports = {
  authenticate,
  authenticateAllowBanned,
  authenticateAllowExpired,
  authenticateSocket,
  signUserToken,
  revokeUserSessions,
  requireVerified,
  isUnverified,
  TOKEN_EXPIRY,
  TOKEN_ALGORITHMS,
  UNVERIFIED_MESSAGE,
  SOCKET_RETRYABLE_MESSAGE,
  // Token-version helpers, exported so sockets/handlers.js and
  // routes/checkin.js compare versions with THIS file's rule instead of a copy.
  tokenVersionOf,
  issuedTokenVersion,
  currentTokenVersion,
  // The one reading of "when did this session sign in", for routes/users.js.
  signedInAt,
};

// Exported for backend/__tests__/emailVerification.test.js.
module.exports.__testing = {
  UNVERIFIED_DENY,
  normalizeGatePath,
  gateCandidates,
  unverifiedBlocked,
};
