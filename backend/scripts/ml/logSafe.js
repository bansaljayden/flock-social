// A failure is logged as a fixed label, our own error message, or an error code.

// BestTime's known answers, reduced to what they mean.
const FAILURE_REASONS = [
  [/could not forecast/i, 'found, but BestTime has too little visitor data to forecast it'],
  [/could not find|not found|no venue/i, 'BestTime could not match a venue to that name and address'],
];
const UNRECOGNISED_REASON = 'reason not recognised';

function labelFor(message) {
  if (typeof message !== 'string' || !message) return UNRECOGNISED_REASON;
  for (const [pattern, label] of FAILURE_REASONS) {
    if (pattern.test(message)) return label;
  }
  return UNRECOGNISED_REASON;
}

// A failure body (bounded text, possibly cut) to its label.
function failureReason(text) {
  if (typeof text !== 'string' || !text) return null;
  let probe = text;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.message === 'string') probe = parsed.message;
  } catch { /* a cut or non-JSON body is matched as it stands */ }
  return labelFor(probe);
}

// The configured keys, whole and without their pri_/pub_ prefix.
function configuredSecrets() {
  const out = [];
  for (const k of [process.env.BESTTIME_API_KEY, process.env.BESTTIME_API_KEY_PUBLIC]) {
    if (typeof k !== 'string' || k.length < 8) continue;
    out.push(k);
    const body = k.replace(/^(pri|pub)_/i, '');
    if (body.length >= 12 && body !== k) out.push(body);
  }
  return out;
}

// Key-shaped text: a pri_/pub_ prefix, a configured key whole or by its body, or a long
// mixed hex run (a key's body without its prefix).
function keyShaped(text, secretsGiven) {
  if (typeof text !== 'string' || !text) return false;
  const { decodeEscapes, stillEncoded } = require('../../services/besttimeAccount');
  const decoded = decodeEscapes(text);
  // Still encoded after every decoding pass: nothing a real name looks like,
  // and exactly how a key would be buried past the decoder's limit.
  if (stillEncoded(decoded)) return true;
  const forms = [...new Set([text, decoded, decoded.replace(/\+/g, ' ')])]
    .map((t) => t.toLowerCase());
  const secrets = (secretsGiven === undefined ? configuredSecrets() : secretsGiven).map((s) => s.toLowerCase());
  // pri_/pub_ followed by hex, not "pub" alone: "Three Mugs Pub & Restaurant"
  // is a venue, not a key.
  return forms.some((t) => /(pri|pub)_[0-9a-f]{4,}/.test(t)
    || secrets.some((s) => t.includes(s))
    || (t.match(/[0-9a-f]{16,}/g) || []).some((r) => /[a-f]/.test(r)));
}

// A value that came back in a response and is worth printing (a venue's
// name), printed only if nothing in it looks like a key.
function safeText(value, secrets) {
  const text = value === undefined || value === null ? '' : String(value);
  return keyShaped(text, secrets) ? '[withheld]' : text;
}

// A caught error, as one printable line.
function describeError(err, secrets) {
  if (!err) return 'unknown error';
  if (err instanceof SyntaxError) return 'the response was not valid JSON';
  let text = typeof err.message === 'string' && err.message ? err.message : 'unknown error';
  // Node's fetch puts the whole URL in its own message for a URL it cannot
  // parse ("Failed to parse URL from https://...?api_key_private=...").
  if (/api_key|https?:\/\/\S*\?/i.test(text)) {
    text = `${err.name || 'Error'} naming a request URL (withheld)`;
  } else if (/(pri|pub)[_%]/i.test(text) || (secrets === undefined ? configuredSecrets() : secrets).some((s) => text.includes(s))) {
    // Key-shaped, or a configured key whole or by its body, however it got in
    // (a URL with the key in its path has no "?").
    text = `${err.name || 'Error'} carrying key material (withheld)`;
  }
  const code = typeof err.code === 'string' ? err.code
    : (err.cause && typeof err.cause.code === 'string' ? err.cause.code : null);
  return code && !text.includes(code) ? `${text} (${code})` : text;
}

function describeDbError(err, secrets) {
  if (!err) return 'unknown database error';
  const code = typeof err.code === 'string' ? err.code : null;
  if (code && code.startsWith('22')) return `data exception ${code}: a value from the response did not fit its column`;
  return describeError(err, secrets);
}

module.exports = {
  labelFor, failureReason, describeError, describeDbError, safeText, UNRECOGNISED_REASON,
};
