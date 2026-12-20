// The unsubscribe token for address-keyed mail.
const crypto = require('crypto');

const PURPOSE = 'email_unsubscribe';
const KEY_LABEL = `flock:${PURPOSE}:v1`;

function unsubscribeKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) return null;
  return crypto.createHmac('sha256', String(secret)).update(KEY_LABEL).digest();
}

// Base64url, so the token survives a query string, a mail client's line
// wrapping, and a copy-paste out of a plain-text part without escaping.
function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s) {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function normalize(addr) {
  return typeof addr === 'string' ? addr.trim().toLowerCase() : '';
}

function mintUnsubscribeToken(address) {
  const key = unsubscribeKey();
  const addr = normalize(address);
  if (!key || !addr) return null;
  const body = b64url(addr);
  const mac = crypto.createHmac('sha256', key).update(`${PURPOSE}.${body}`).digest();
  return `${body}.${b64url(mac)}`;
}

// Returns the address the token is for, or null. Never throws.
function verifyUnsubscribeToken(token) {
  const key = unsubscribeKey();
  if (!key || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  let given;
  try {
    given = fromB64url(sig);
  } catch {
    return null;
  }
  const expected = crypto.createHmac('sha256', key).update(`${PURPOSE}.${body}`).digest();
  // Length check first: timingSafeEqual THROWS on a length mismatch, and this
  // sits behind a public route.
  if (given.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(given, expected)) return null;
  let addr;
  try {
    addr = fromB64url(body).toString('utf8');
  } catch {
    return null;
  }
  return normalize(addr) || null;
}

module.exports = {
  mintUnsubscribeToken,
  verifyUnsubscribeToken,
  PURPOSE,
};
