// Must be required BEFORE any other module in server.js so the SDK can auto-instrument
// HTTP/Express.
require('dotenv').config();
const Sentry = require('@sentry/node');

const SENTRY_ENVIRONMENT =
  process.env.RAILWAY_ENVIRONMENT || process.env.NODE_ENV || 'development';
// Railway injects the deploy's commit SHA. Locally it is undefined, which
// Sentry treats as "no release" — fine for development.
const SENTRY_RELEASE = process.env.RAILWAY_GIT_COMMIT_SHA || undefined;

// @sentry/node filters `query_string` against its credential deny-list but NOT
// `request.url`, which the SDK includes unconditionally.
const CRED_QUERY_KEYS = /^(token|code|key|secret|password|pass|auth|jwt|session|sig|signature|access_token|refresh_token|id_token)$/i;

// Strip the query string from a URL, keeping every credential-free parameter so the event
// still says which variant of a route failed.
function scrubUrl(raw) {
  if (typeof raw !== 'string' || raw === '') return raw;
  const cut = raw.indexOf('?');
  if (cut < 0) return raw;
  const path = raw.slice(0, cut);
  let params;
  try {
    params = new URLSearchParams(raw.slice(cut + 1));
  } catch (e) {
    return path;
  }
  for (const k of [...params.keys()]) {
    if (CRED_QUERY_KEYS.test(k)) params.set(k, '[Filtered]');
  }
  const rest = params.toString();
  return rest ? `${path}?${rest}` : path;
}

// Anything that looks like an address, anywhere in a string.
const EMAIL_SHAPE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A JWT, wherever it turns up: three dot-separated base64url runs.
const JWT_SHAPE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
// An admin access key (middleware/adminKeys.js): the prefix and its random part.
const ADMIN_KEY_SHAPE = /flk_admin_[A-Za-z0-9_-]{16,}/g;

function scrubText(s) {
  if (typeof s !== 'string') return s;
  return s.replace(ADMIN_KEY_SHAPE, '[admin key]').replace(JWT_SHAPE, '[jwt]').replace(EMAIL_SHAPE, '[email]');
}

// One pass over an event: the request URL, every breadcrumb message, the exception
// messages, and the top-level message.
function scrubEvent(event) {
  try {
    if (event.request) {
      if (event.request.url) event.request.url = scrubUrl(event.request.url);
      // Belt and braces: the SDK filters this already, and it costs one line
      // to not depend on that continuing to be true.
      delete event.request.query_string;
      delete event.request.cookies;
      delete event.request.data;
      // The bearer every signed-in request carries, a session token or an admin access
      // key.
      if (event.request.headers && typeof event.request.headers === 'object') {
        for (const name of Object.keys(event.request.headers)) {
          if (/^(authorization|proxy-authorization|cookie|x-api-key)$/i.test(name)) delete event.request.headers[name];
        }
      }
    }
    if (Array.isArray(event.breadcrumbs)) {
      for (const b of event.breadcrumbs) {
        if (b && typeof b.message === 'string') b.message = scrubText(b.message);
        if (b && b.data && typeof b.data.url === 'string') b.data.url = scrubUrl(b.data.url);
      }
    }
    if (event.message) event.message = scrubText(event.message);
    if (event.exception && Array.isArray(event.exception.values)) {
      for (const v of event.exception.values) {
        if (v && typeof v.value === 'string') v.value = scrubText(v.value);
      }
    }
  } catch (e) {
    // A scrubber that throws must not become a reason the event is dropped
    // silently OR sent unscrubbed. Dropping is the safe half of that choice.
    return null;
  }
  return event;
}

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: SENTRY_ENVIRONMENT,
    release: SENTRY_RELEASE,
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0.1),
    // Stated rather than left to the default, because the default is the thing
    // being relied on and a default can change under a minor version bump.
    sendDefaultPii: false,
    // Frame locals off. See note 2 above.
    includeLocalVariables: false,
    integrations: (defaults) => defaults.filter(
      (i) => i && i.name !== 'LocalVariables' && i.name !== 'Console'
    ),
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubEvent,
    beforeBreadcrumb: (crumb) => {
      if (!crumb) return crumb;
      if (typeof crumb.message === 'string') crumb.message = scrubText(crumb.message);
      if (crumb.data && typeof crumb.data.url === 'string') crumb.data.url = scrubUrl(crumb.data.url);
      return crumb;
    },
  });
  console.log(
    `Sentry initialized [environment=${SENTRY_ENVIRONMENT}` +
    (SENTRY_RELEASE ? `, release=${SENTRY_RELEASE.slice(0, 12)}` : '') + ']'
  );
} else {
  // One line, once per boot, so the absence is a fact in the Railway log rather than a
  // surprise during the first incident.
  console.log(
    'Sentry DISABLED: SENTRY_DSN is unset. One step turns it on — add SENTRY_DSN ' +
    'to the Railway service variables. No code change needed.'
  );
}

module.exports = { scrubUrl, scrubText, scrubEvent };
