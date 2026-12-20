// Sign in with Apple — server-to-server token exchange + revocation.
const jwt = require('jsonwebtoken');

const { upstreamSignal } = require('../utils/upstream');

const TEAM_ID = process.env.APPLE_TEAM_ID;
const KEY_ID = process.env.APPLE_KEY_ID;
const CLIENT_ID = process.env.APPLE_CLIENT_ID || 'com.flockcorp.flock';
const WEB_CLIENT_ID = process.env.APPLE_WEB_CLIENT_ID || 'com.flockcorp.flock.web';
// Env-stored PEM often has literal "\n" — normalize to real newlines.
const PRIVATE_KEY = (process.env.APPLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');

function isConfigured() {
  return !!(TEAM_ID && KEY_ID && PRIVATE_KEY);
}

// Only the two clients this server knows.
function knownClientId(clientId) {
  return clientId === WEB_CLIENT_ID ? WEB_CLIENT_ID : CLIENT_ID;
}

function clientSecret(clientId = CLIENT_ID) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    { iss: TEAM_ID, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: knownClientId(clientId) },
    PRIVATE_KEY,
    { algorithm: 'ES256', keyid: KEY_ID }
  );
}

async function exchangeAppleCode(code, clientId) {
  if (!isConfigured() || !code) return null;
  const cid = knownClientId(clientId);
  const body = new URLSearchParams({
    client_id: cid,
    client_secret: clientSecret(cid),
    code,
    grant_type: 'authorization_code',
  });
  const res = await fetch('https://appleid.apple.com/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: upstreamSignal('oauth'), // an earlier change — see utils/upstream.js
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error('Apple code exchange failed:', data.error || res.status); return null; }
  return data; // { access_token, refresh_token, id_token, ... }
}

// Revoke a stored refresh token on account deletion.
async function revokeAppleToken(refreshToken, clientId) {
  if (!refreshToken) return false;
  if (!isConfigured()) {
    console.warn('Apple revoke skipped — APPLE_* signing env not configured.');
    return false;
  }
  try {
    const cid = knownClientId(clientId);
    const body = new URLSearchParams({
      client_id: cid,
      client_secret: clientSecret(cid),
      token: refreshToken,
      token_type_hint: 'refresh_token',
    });
    const res = await fetch('https://appleid.apple.com/auth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: upstreamSignal('oauth'), // an earlier change — deletion must not hang on Apple
    });
    if (!res.ok) { console.error('Apple token revoke failed:', res.status); return false; }
    return true;
  } catch (e) {
    console.error('Apple token revoke error:', e.message);
    return false;
  }
}

module.exports = { isConfigured, exchangeAppleCode, revokeAppleToken, knownClientId, CLIENT_ID, WEB_CLIENT_ID };
