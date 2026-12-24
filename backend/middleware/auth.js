const { createSecretKey } = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const { prepared } = require('../db/prepared');
// Every variant here hands an admin key (migration 135) to middleware/adminKeys.js before verifying
// anything.
const adminKeys = require('./adminKeys');

// Short, because every request carries it. The refresh credential (services/refreshTokens.js) keeps
// people signed in.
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

// One lookup per request, however many routers it crosses. Each pass still applies its own version,
// ban and unverified checks.
const VERIFIED_BEARER = Symbol('verifiedBearer');

// Bumping users.token_version (migration 009) ends every token of that account. Not an integer
// reads as version 0.
function tokenVersionOf(value) {
  return Number.isInteger(value) ? value : 0;
}

function issuedTokenVersion(decoded) {
  return tokenVersionOf(decoded?.tv);
}

function currentTokenVersion(row) {
  return tokenVersionOf(row?.token_version);
}

// authTime is when the person signed in, which a renewal keeps: deletion, export and the
// device-token claim must not take a renewal for a sign-in. Left out, it is now.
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

// A socket authenticates only at the handshake, so anything that bumps token_version calls this.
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

// What somebody could gain by registering another person's address. A second gate behind
// requireVerified on the routes. Matched against Express's own path, never the query string.
const UNVERIFIED_DENY = [
  // 1. Payment handles — routes/users.js
  { method: 'PUT', pattern: /^\/api\/users\/payment-methods$/ },
  // `request` too: the victim accepting it is the attack working.
  { method: 'POST', pattern: /^\/api\/friends\/(request|accept|add-by-code)$/ },
  // Contact discovery resolves an address book to names and faces.
  { method: 'POST', pattern: /^\/api\/friends\/find-by-phone$/ },
  // Creating a flock makes you its first member.
  { method: 'POST', pattern: /^\/api\/flocks$/ },
  // `rerun` makes a new flock with the caller in it.
  { method: 'POST', pattern: /^\/api\/flocks\/[^/]+\/(join|invite|invite-link|rerun)$/ },
  // The other way in (routes/guest.js).
  { method: 'POST', pattern: /^\/api\/guest\/[^/]+\/join$/ },
  // The venue side. routes/venueProfile.js mounts requireVerified on both; this is the second gate.
  { method: 'POST', pattern: /^\/api\/venue-profile$/ },
  { method: 'POST', pattern: /^\/api\/venue-profile\/request-verification$/ },
];

const UNVERIFIED_MESSAGE =
  'Confirm your email to do this. Check your inbox for the link we sent, or ask for a new one.';

// As Express does by default: any case, trailing slash optional.
function normalizeGatePath(value) {
  let p = String(value || '').toLowerCase().replace(/\/{2,}/g, '/');
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

function gateCandidates(req) {
  const raw = `${req.baseUrl || ''}${req.path || ''}`;
  const out = new Set([normalizeGatePath(raw)]);
  try {
    out.add(normalizeGatePath(decodeURIComponent(raw)));
  } catch {
    // A bad percent-escape: the raw form is already in the set.
  }
  return out;
}

// The column is NOT NULL.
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

// allowBanned: deleting the account and the SOS routes. allowExpired: logout, so signing out after
// a day away still retires the refresh credential and the push row. An admin key is never taken for
// a session.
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

        // Before is_banned: test harnesses match `is_banned, token_version FROM users WHERE id =
        // $1`.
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

      // On the next request, everywhere but the routes that opted in above.
      if (result.rows[0].is_banned && !allowBanned) {
        return res.status(403).json({ error: 'This account has been suspended for violating our community guidelines.' });
      }

      if (isUnverified(result.rows[0]) && unverifiedBlocked(req)) {
        return res.status(403).json({ error: UNVERIFIED_MESSAGE, emailVerificationRequired: true });
      }

      req.user = result.rows[0];
      req.authVia = 'session';
      // The sign-in and not the mint: a device token moves only to a session that signed in later
      // (routes/notifications.js). Null when the token says neither.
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
// For DELETE /api/users/me and the SOS routes.
const authenticateAllowBanned = makeAuthenticate({ allowBanned: true });
// Opt-in variant for POST /api/auth/logout alone (see allowExpired above).
const authenticateAllowExpired = makeAuthenticate({ allowExpired: true });

// For a handshake the server could not check, not one it refused.
const SOCKET_RETRYABLE_MESSAGE = 'Server busy, try again shortly';

function socketRetryableError() {
  const err = new Error(SOCKET_RETRYABLE_MESSAGE);
  err.data = { retryable: true };
  return err;
}

const authenticateSocket = async (socket, next) => {
  let decoded;
  try {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error('No token provided'));
    }

    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: TOKEN_ALGORITHMS });
  } catch (err) {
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
    // sockets/handlers.js repeats these checks on a timer; revokeUserSessions cuts a session we
    // know is dead.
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
