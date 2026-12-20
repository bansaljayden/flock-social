// Contact discovery is the only feature in this product that asks a user to
// hand over other people's personal data. The people in an address book never
// agreed to anything, most of them will never be Flock users, and a meaningful
// share of the people holding the phone are 13 years old. So the rules are
// stricter than "it works":
const crypto = require('crypto');

// ITU-T E.164: at most 15 digits after the +.
const MIN_E164_DIGITS = 8;
const MAX_E164_DIGITS = 15;

// NANP: a 10-digit national number is NPA (area) + NXX (exchange) + 4 digits, and both
// NPA and NXX begin with 2-9 by definition.
const NANP_NATIONAL = /^[2-9]\d{2}[2-9]\d{6}$/;

/** Canonical E.164 for a number as a human might have typed or stored it. */
function toE164(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  if (text.length === 0 || text.length > 40) return null;

  // A leading + is the only punctuation that carries meaning.
  const international = text.startsWith('+');
  let digits = text.replace(/\D/g, '');
  if (digits.length === 0) return null;

  if (international) {
    // Taken as written. A country code never starts with 0.
    if (digits[0] === '0') return null;
    if (digits.length < MIN_E164_DIGITS || digits.length > MAX_E164_DIGITS) return null;
    return `+${digits}`;
  }

  // 011 is the North American international dial-out prefix, and iOS hands it
  // back verbatim from an address book entry saved that way.
  if (digits.startsWith('011') && digits.length > 11) {
    const rest = digits.slice(3);
    if (rest[0] === '0') return null;
    if (rest.length < MIN_E164_DIGITS || rest.length > MAX_E164_DIGITS) return null;
    return `+${rest}`;
  }

  // Trunk-prefixed NANP: 1-202-555-0101.
  if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);

  if (digits.length !== 10) return null;
  if (!NANP_NATIONAL.test(digits)) return null;
  return `+1${digits}`;
}

// The key. A dedicated variable if one is set, JWT_SECRET otherwise, which is
// always present because the server cannot mint a token without it. Same
// fallback shape as the ban-tombstone pepper in routes/users.js, and for the
// same reason: a feature that silently downgrades to an unkeyed hash when a
// variable is missing is worse than one that stops working.
function discoveryPepper() {
  return process.env.CONTACT_DISCOVERY_SECRET || process.env.JWT_SECRET || '';
}

// A NAMESPACE OF ITS OWN, not shared with the ban tombstones. routes/users.js
// digests a phone as `phone:<last 10 digits>` for banned_identities; this
// digests it as `contact-discovery:v1:<E.164>`. Two different strings under the
// same key produce two unrelated digests, so a row in one table can never be
// compared against a row in the other, and neither table's contents tell you
// anything about the other's. The `v1` is there so a future change of canonical
// form can be a new namespace and a rebuild rather than a silent mismatch.
const DISCOVERY_NAMESPACE = 'contact-discovery:v1';

/** Keyed digest of an already-canonical E.164 string. */
function discoveryDigest(e164) {
  const key = discoveryPepper();
  if (!key || typeof e164 !== 'string' || e164.length === 0) return null;
  return crypto.createHmac('sha256', key).update(`${DISCOVERY_NAMESPACE}:${e164}`).digest('hex');
}

/**
 * Normalise then digest, in one step, for the two callers that only ever want the digest:
 * the discovery lookup and the column that backs it.
 */
function phoneDiscoveryHash(raw) {
  const e164 = toE164(raw);
  return e164 ? discoveryDigest(e164) : null;
}

/** Normalise a caller-supplied list, drop what cannot be resolved, de-duplicate, and cap. */
function normalizePhoneList(list, limit) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  for (const entry of list) {
    if (seen.size >= limit) break;
    const e164 = toE164(entry);
    if (e164) seen.add(e164);
  }
  return [...seen];
}

module.exports = {
  toE164,
  discoveryDigest,
  phoneDiscoveryHash,
  normalizePhoneList,
  DISCOVERY_NAMESPACE,
  MIN_E164_DIGITS,
  MAX_E164_DIGITS,
};
