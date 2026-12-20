'use strict';
// The endpoint reports on the key itself.

const KEY_STATUS_URL = 'https://besttime.app/api/v1/keys/';

// The plan's terms, as the code recorded them, because the endpoint above reports none of
// them.
const STATED_PLAN = Object.freeze({
  costLineId: 'besttime-subscription',
  newVenuesPerMonth: 100,
  cycle: 'calendar_month',
});

// Field names worth passing on if BestTime ever adds them. Matched against the
// NAME only; the value is still screened for key material below.
const REPORTABLE_NAME = /(plan|package|subscription|tier|credit|quota|allowance|limit|remaining|used|usage|venue|reset|renew|cycle|period|expire)/i;
// Echoed identity, never passed on, whatever the pattern above says.
const NEVER_PRINT_NAME = /(api_key|key_private|key_public|restricted_website|email|token|secret|password)/i;
// The key's health and the two counters are read by name, so they are not
// listed a second time among the other fields.
const KNOWN_FIELDS = new Set(['status', 'active', 'valid', 'credits_forecast', 'credits_query']);

// The key BESTTIME_API_KEY names, the variable scripts/ml/bestTimeService.js reads, so
// this reports on the same key the hourly collector uses.
function configuredKey() {
  const raw = typeof process.env.BESTTIME_API_KEY === 'string' ? process.env.BESTTIME_API_KEY.trim() : '';
  return raw || null;
}

// Undoes every escape a URL, a form or JSON can apply, so an encoded key cannot pass the check.
function decodeEscapes(text) {
  let cur = text;
  for (let pass = 0; pass < 4; pass++) {
    // %XX, and \uXXXX / \xXX left as literal text inside a parsed string.
    const next = cur
      .replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

function stillEncoded(decodedText) {
  return /%[0-9a-f]{2}|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}/i.test(decodedText);
}

// A run of sixteen or more hex characters with at least one letter in it, the
// shape of a key's body. Digits alone are an id or a count, not a key.
function hasHexKeyRun(text) {
  const runs = text.match(/[0-9a-f]{16,}/g) || [];
  return runs.some((r) => /[a-f]/.test(r));
}
function keyCheckForms(text) {
  const forms = new Set([text]);
  const unescaped = text.replace(/\\\//g, '/');
  for (const t of [text, unescaped]) {
    forms.add(t);
    const decoded = decodeEscapes(t);
    forms.add(decoded);
    forms.add(decoded.replace(/\+/g, ' '));
  }
  return [...forms].map((t) => t.toLowerCase());
}

function containsConfiguredSecret(text, secrets = []) {
  if (typeof text !== 'string' || !text) return false;
  const forms = keyCheckForms(text);
  return secrets.some((s) => {
    if (typeof s !== 'string' || s.length < 8) return false;
    const whole = s.toLowerCase();
    const body = whole.replace(/^(pri|pub)_/, '');
    return forms.some((t) => t.includes(whole) || (body.length >= 12 && t.includes(body)));
  });
}

const SECRET_WINDOW = 8;
function containsSecretWindow(text, secrets = []) {
  if (typeof text !== 'string' || text.length < SECRET_WINDOW) return false;
  const forms = keyCheckForms(text);
  return secrets.some((s) => {
    if (typeof s !== 'string' || s.length < 8) return false;
    const body = s.toLowerCase().replace(/^(pri|pub)_/, '');
    if (body.length < SECRET_WINDOW * 2) return false;
    for (let i = 0; i + SECRET_WINDOW <= body.length; i++) {
      const piece = body.slice(i, i + SECRET_WINDOW);
      if (forms.some((t) => t.includes(piece))) return true;
    }
    return false;
  });
}

// Both screens at once: key-shaped text, or any eight characters of a
// configured key's body. What every printed account value goes through.
function screenValue(value, secrets = []) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return containsKeyMaterial(value, secrets) || containsSecretWindow(String(text || ''), secrets);
}

function containsKeyMaterial(value, secrets = []) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return false;
  if (stillEncoded(decodeEscapes(text))) return true;
  const forms = keyCheckForms(text);
  if (forms.some((t) => /(pri|pub)[_\s-]?[0-9a-f]{4,}/.test(t) || hasHexKeyRun(t))) return true;
  return containsConfiguredSecret(text, secrets);
}

// The first day of next month, UTC, as YYYY-MM-DD.
function nextCalendarMonthStart(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return d.toISOString().slice(0, 10);
}

// The last day of this month, UTC, as YYYY-MM-DD: the day before the one above.
function calendarMonthEnd(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  return d.toISOString().slice(0, 10);
}

// Flattens the response into [path, value] pairs, dropping anything that is
// not a scalar (arrays and objects are walked, never passed on whole).
function flatten(value, prefix = '', out = []) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out.push([prefix, value]);
  }
  return out;
}

// An error code that is safe to show: the cause's code (ECONNRESET) or the error's name
// (TimeoutError).
function errorCode(err) {
  const raw = String((err && err.cause && err.cause.code) || (err && err.name) || '');
  return /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(raw) ? raw : 'unknown';
}

async function fetchKeyStatus(key, { timeoutMs = 10000 } = {}) {
  let response;
  try {
    response = await fetch(KEY_STATUS_URL + encodeURIComponent(key), {
      method: 'GET',
      // A 3xx comes back as an HTTP failure like any other.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { ok: false, kind: 'network', code: errorCode(err) };
  }
  if (!response || !response.ok) {
    return { ok: false, kind: 'http', httpStatus: response && Number.isInteger(response.status) ? response.status : null };
  }
  let body;
  try {
    body = await response.json();
  } catch {
    return { ok: false, kind: 'not_json' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, kind: 'not_json' };
  return { ok: true, body };
}

/**
 * A field whose name or value carries key material is marked withheld rather than passed
 * on, and the echoed keys never appear at all.
 */
function readKeyStatus(body, { secrets = [] } = {}) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const candidates = [];
  for (const [name, value] of flatten(b)) {
    if (KNOWN_FIELDS.has(name)) continue;
    if (NEVER_PRINT_NAME.test(name) || !REPORTABLE_NAME.test(name)) continue;
    if (value !== null && !['number', 'boolean', 'string'].includes(typeof value)) continue;
    // A name is printed too, so it gets the same two screens as a value.
    if (containsKeyMaterial(name, secrets) || containsSecretWindow(name, secrets)) continue;
    candidates.push({ name, value });
  }
  // A key split across fields can pass each field's own check, so the values that passed
  // are also joined and searched for the configured key (whole or its body).
  const flagged = candidates.map((c) => containsKeyMaterial(c.value, secrets)
    || containsSecretWindow(String(c.value), secrets));
  const passing = candidates.filter((_, i) => !flagged[i]).map((c) => String(c.value));
  const splitKey = passing.length > 1 && containsConfiguredSecret(passing.join(''), secrets);
  const reported = candidates.map(({ name, value }, i) => (
    flagged[i] || splitKey ? { name, withheld: true } : { name, value }
  ));
  let status = null;
  if (b.status !== undefined && b.status !== null) {
    // Screened whole, then shortened: shortening first let the start of a key
    // through under the cut.
    const full = String(b.status);
    status = screenValue(full, secrets) ? '[withheld]' : full.slice(0, 40);
  }
  return {
    healthy: b.status === 'OK' && b.valid === true && b.active === true,
    status,
    valid: typeof b.valid === 'boolean' ? b.valid : null,
    active: typeof b.active === 'boolean' ? b.active : null,
    creditsForecast: num(b.credits_forecast),
    creditsQuery: num(b.credits_query),
    reported,
  };
}

module.exports = {
  KEY_STATUS_URL,
  STATED_PLAN,
  configuredKey,
  fetchKeyStatus,
  readKeyStatus,
  containsKeyMaterial,
  screenValue,
  decodeEscapes,
  stillEncoded,
  nextCalendarMonthStart,
  calendarMonthEnd,
  errorCode,
  flatten,
};
