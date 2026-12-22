const { randomUUID } = require('node:crypto');
// See baseWebUrl below — this is the half that matters.
const { upstreamSignal } = require('../utils/upstream');
const suppression = require('./emailSuppression');
// Read from the suppression module rather than spelled again here, so the two files
// cannot come to disagree about which string means "emergency".
const EMERGENCY_CATEGORY = suppression.EMERGENCY_CATEGORY;
// Address-keyed unsubscribe tokens, for the mail that is not keyed on a row
// somebody owns. See the header of that file for why the waitlist needed one.
const { mintUnsubscribeToken } = require('./emailUnsubscribe');

// The hosts we are willing to put in an email.
const PROD_WEB_URL = 'https://www.flockcorp.com';
// The custom domain is the address the app itself uses (frontend/src/services/api.js).
const PROD_API_URL = 'https://api.flockcorp.com';

// If it ever stops being routed in Cloudflare, this constant and routes/users.js change
// together.
const DEFAULT_REPLY_TO = 'social@flockcorp.com';

// True for anything that would produce a dead or downgraded link: a non-https scheme, a
// loopback / link-local / .local host, or junk that does not parse.
function isUnmailableBase(value) {
  if (typeof value !== 'string' || !value.trim()) return true;
  let u;
  try {
    u = new URL(value.trim());
  } catch {
    return true;
  }
  if (u.protocol !== 'https:') return true;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;

  // An IPv6 literal is the only host that can contain a colon.
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('::ffff:')) return true;      // IPv4-mapped; we never mail one
    if (/^fe[89ab]/.test(host)) return true;          // fe80::/10 link-local
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return true; // fc00::/7 unique-local
    return false;
  }

  if (host === '0.0.0.0') return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

// Can this address receive mail — one definition, for everything that sends.
const MAILABLE_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]{2,}$/;
const MAX_ADDRESS_LENGTH = 254; // RFC 5321 §4.5.3.1

function isMailableAddress(addr) {
  if (typeof addr !== 'string') return false;
  const t = addr.trim();
  if (!t || t.length > MAX_ADDRESS_LENGTH) return false;
  if (!MAILABLE_RE.test(t)) return false;
  // Reserved names that never resolve, so nothing sent to one can arrive.
  if (/\.(invalid|test|example|localhost)$/i.test(t)) return false;
  return true;
}

// A subject IS a header, so a CR or LF in one is header injection, and an unbounded one
// is a truncated line in somebody's inbox list.
const MAX_SUBJECT_LENGTH = 200;
function safeSubjectLine(s) {
  return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_SUBJECT_LENGTH);
}

// Railway keeps stderr, and nobody consented to that.
function maskAddress(to) {
  if (Array.isArray(to)) return to.map(maskAddress).join(', ');
  if (typeof to !== 'string' || !to.trim()) return '(no address)';
  const t = to.trim();
  const at = t.lastIndexOf('@');
  if (at <= 0) return '(address hidden)';
  return `${t[0]}${'*'.repeat(5)}@${t.slice(at + 1)}`;
}

// The HTML-escaper the three email sinks each had a copy of. Escaping (rather
// than stripping) is what keeps "O'Brien & Sons" rendering as itself while
// `<a href="http://evil">` cannot become a link in a message sent to somebody's
// mother.
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pickBase(envValue, fallback, label) {
  if (isUnmailableBase(envValue)) {
    if (envValue) {
      console.warn(`[email] ${label} is not a public https URL ("${envValue}"), so ${fallback} is being mailed instead`);
    }
    return fallback;
  }
  return envValue.trim().replace(/\/+$/, '');
}

// Where a human lands. PUBLIC_WEB_URL is the same variable the invite links and
// the NFC redirect already use.
function baseWebUrl() {
  return pickBase(process.env.PUBLIC_WEB_URL, PROD_WEB_URL, 'PUBLIC_WEB_URL');
}

// Where the links that the API itself answers point: the unsubscribe and the venue digest
// opt-out.
function baseApiUrl() {
  return pickBase(process.env.PUBLIC_API_URL, PROD_API_URL, 'PUBLIC_API_URL');
}

let client = null;
let clientKey = null;
function resendClient() {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  if (!client || clientKey !== key) {
    const { Resend } = require('resend');
    client = new Resend(key);
    clientKey = key;
  }
  return client;
}

// Reset point for tests that swap the `resend` module.
function resetClient() {
  client = null;
  clientKey = null;
}

function safeHeaders(headers) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return null;
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) continue;
    if (value == null || typeof value === 'object' || typeof value === 'function') continue;
    const clean = String(value).replace(/[\r\n]+/g, ' ').trim();
    if (clean) out[name] = clean;
  }
  return Object.keys(out).length ? out : null;
}

// The email alarm, and why this module needed one of its own.
const CONSECUTIVE_FAILURES_BEFORE_ALARM = 5;

function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

// condition key -> the UTC day it last spoke, so each condition says its piece once a
// day.
const alarmSaid = new Map();
const ALARM_KEYS_MAX = 2000;

function raiseEmailAlarm(key, message, extra) {
  try {
    const day = utcDay();
    if (alarmSaid.get(key) === day) {
      // A page that reached no phone gets another chance from the next raise.
      pageEmailAlarm(key, extra);
      return false;
    }
    // Bounded, and swept STALE-FIRST rather than cleared.
    if (alarmSaid.size > ALARM_KEYS_MAX) {
      for (const [k, v] of alarmSaid) if (v !== day) alarmSaid.delete(k);
      let over = alarmSaid.size - ALARM_KEYS_MAX;
      if (over > 0) {
        for (const k of alarmSaid.keys()) {
          alarmSaid.delete(k);
          if (--over <= 0) break;
        }
      }
    }
    alarmSaid.set(key, day);
    // One token, so a single grep over the Railway log finds every email
    // failure whatever raised it, the way 'MONEY' already works for spend.
    console.error(`🛡️ EMAIL: ${message}`);
    try {
      // Lazily required and fully guarded: a build without @sentry/node, and
      // every test that never loads it, must be unaffected. instrument.js
      // makes this a no-op while SENTRY_DSN is unset, which it is on the
      // production service today, so the console line above is the half that
      // actually lands until that variable is set.
      const Sentry = require('@sentry/node');
      if (Sentry && typeof Sentry.captureMessage === 'function') {
        Sentry.captureMessage(`EMAIL: ${message}`, {
          level: 'error',
          tags: { email_alarm: key },
          extra: { day, ...extra },
        });
      }
    } catch (err) {
      // No Sentry in this build. The console line stands on its own.
    }
    pageEmailAlarm(key, extra);
    return true;
  } catch (err) {
    return false;
  }
}

// This alarm cannot be mailed, because email is the thing that failed, so it goes to the
// admins' phones as a push through services/opsAlert.js and nowhere else.
const EMAIL_ALARM_PUSH = {
  failing: (extra) => ({
    title: 'Flock email is failing',
    body: `The last ${Number(extra && extra.consecutiveFailures) || CONSECUTIVE_FAILURES_BEFORE_ALARM} emails all failed, so verification, password reset and SOS emails are not arriving. Check the Resend key and the sending domain.`,
  }),
  'no-key': () => ({
    title: 'Flock email is off',
    body: 'RESEND_API_KEY is not set on the server, so no email is being sent, including SOS alerts to trusted contacts.',
  }),
  cap: (extra) => ({
    title: 'An email was held back',
    body: `A ${String((extra && extra.category) || 'transactional').slice(0, 40)} email hit the per-address daily cap. The Railway log has the details under EMAIL.`,
  }),
  // The purpose is a phrase from this codebase, never an address.
  'locked-out': (extra) => {
    const purpose = extra && typeof extra.purpose === 'string' ? extra.purpose.trim().slice(0, 60) : '';
    const what = purpose ? purpose[0].toUpperCase() + purpose.slice(1) : 'An account email';
    return {
      title: 'Someone cannot get their email',
      // One push per address (the note above this table), so the body says so: a phone
      // that stays quiet tomorrow means nothing new, not a fixed address.
      body: `${what} was refused because the address is on the do-not-mail list, so it cannot get a verification or password reset email either. One push per address.`,
    };
  },
  'emergency-loop': () => ({
    title: 'Emergency emails are repeating',
    body: 'One address has been sent many emergency emails in 24 hours. Check the SOS cooldown. The Railway log has the details under EMAIL.',
  }),
};

// condition class -> { day, nextTryAt }.
const alarmPaged = new Map();
const PAGE_RETRY_MS = 10 * 60 * 1000;

function pageEmailAlarm(key, extra) {
  try {
    const kind = String(key).split(':')[0];
    if (kind !== 'locked-out') {
      pageEmailAlarmKind(kind, extra, '');
      return;
    }
    // The address half of a locked-out key, which never leaves this process
    // except as the lookup for its own do-not-mail row.
    const address = String(key).slice(kind.length + 1);
    const state = alarmPaged.get(kind);
    // Today's push already reached somebody, so nothing can page until
    // tomorrow and the read below would be wasted.
    if (state && state.day === utcDay()) return;
    // The mark is read BEFORE the shared retry gate is taken.
    Promise.resolve(suppression.lockoutAlarmSent(address)).then((told) => {
      if (!told) pageEmailAlarmKind(kind, extra, address);
    }).catch(() => {});
  } catch (err) {
    // The alarm is allowed to say nothing; it is not allowed to stop a send.
  }
}

function pageEmailAlarmKind(kind, extra, address) {
  try {
    const day = utcDay();
    const now = Date.now();
    const state = alarmPaged.get(kind) || { day: null, nextTryAt: 0 };
    if (state.day === day) return;
    // An attempt in flight, or one that reached nobody a moment ago.
    if (now < state.nextTryAt) return;
    state.nextTryAt = now + PAGE_RETRY_MS;
    alarmPaged.set(kind, state);
    const words = EMAIL_ALARM_PUSH[kind]
      ? EMAIL_ALARM_PUSH[kind](extra)
      : { title: 'Flock email alarm', body: 'An email alarm was raised. The Railway log has the details under EMAIL.' };
    // Lazy: opsAlert requires this module for its own email leg.
    const { opsAlert } = require('./opsAlert');
    Promise.resolve(opsAlert({
      key: `email_${kind}`,
      subject: words.title,
      text: words.body,
      push: words,
      legs: ['push'],
      tag: '[email-alarm]',
    })).then((out) => {
      if (out && (out.sent || out.skipped === 'already-sent-today')) state.day = day;
      // Today's push already sent may have named a different one, so that leaves the mark
      // unset and this address has its turn on a later day.
      if (address && out && out.sent) return suppression.markLockoutAlarmSent(address);
      return null;
    }).catch(() => {});
  } catch (err) {
    // The alarm is allowed to say nothing; it is not allowed to stop a send.
  }
}

// What an ops surface can read to answer "is email working right now".
const health = {
  day: null,
  attempted: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
  suppressed: 0,
  capped: 0,
  consecutiveFailures: 0,
  lastSentAt: null,
  lastFailureAt: null,
  lastError: null,
};

function rollHealthDay() {
  const day = utcDay();
  if (health.day === day) return;
  health.day = day;
  health.attempted = 0;
  health.sent = 0;
  health.failed = 0;
  health.skipped = 0;
  health.suppressed = 0;
  health.capped = 0;
}

function emailHealthStatus() {
  return {
    ...health,
    keyConfigured: Boolean(process.env.RESEND_API_KEY),
    // How many distinct conditions the alarm is currently holding a "said this already
    // today" note for.
    alarmKeys: alarmSaid.size,
    alarmKeysMax: ALARM_KEYS_MAX,
  };
}

function resetEmailHealth() {
  alarmSaid.clear();
  alarmPaged.clear();
  health.day = null;
  health.attempted = 0;
  health.sent = 0;
  health.failed = 0;
  health.skipped = 0;
  health.suppressed = 0;
  health.capped = 0;
  health.consecutiveFailures = 0;
  health.lastSentAt = null;
  health.lastFailureAt = null;
  health.lastError = null;
}

// Every caller has a throttle of its own. This bounds a loop that spans two of them, or a caller
// added later with none.
const PER_RECIPIENT_DAILY_CAP = 300;
// The provider's limit is per second, so one second is enough for a "too many at once".
const EMERGENCY_RETRY_WAIT_MS = 1000;
const RECIPIENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const recipientCounts = new Map(); // `${category}\n${address}` -> { count, resetAt }

// Returns { allowed, count, cap }.
function claimRecipientBudget(recipient, category) {
  const key = `${category}\n${recipient.toLowerCase()}`;
  const now = Date.now();
  if (recipientCounts.size > 5000) {
    for (const [k, v] of recipientCounts) if (now > v.resetAt) recipientCounts.delete(k);
  }
  let entry = recipientCounts.get(key);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + RECIPIENT_WINDOW_MS };
    recipientCounts.set(key, entry);
  }
  const cap = PER_RECIPIENT_DAILY_CAP;
  if (category !== EMERGENCY_CATEGORY && entry.count >= cap) {
    return { allowed: false, count: entry.count, cap };
  }
  entry.count += 1;
  return { allowed: true, count: entry.count, cap };
}

function resetRecipientBudget() {
  recipientCounts.clear();
}

// Sanitised for the same reason the subject is: this is a body, not a header, but a null
// byte or a lone CR in it is a message some MTAs reject outright.
function safeTextBody(text) {
  if (typeof text !== 'string') return undefined;
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim();
  return clean ? clean : undefined;
}

// A last-resort text part, derived from the HTML when the caller passed none.
const BLOCK_TAGS = 'address|article|aside|blockquote|br|div|dl|dt|dd|fieldset|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul';

function deriveTextFromHtml(html) {
  if (typeof html !== 'string' || !html.trim()) return undefined;
  let s = html;
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  // Keep the destination of a link next to its label.
  s = s.replace(/<a\b[^>]*href\s*=\s*["']?(https?:\/\/[^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href, label) => `${label} ( ${href} )`);
  s = s.replace(new RegExp(`<(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi'), '\n');
  s = s.replace(new RegExp(`</(?:${BLOCK_TAGS})\\s*>`, 'gi'), '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#0*34;/g, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    // Ampersand LAST, so `&amp;lt;` does not become a `<` that was never in the
    // original. Same ordering rule escapeHtml applies in reverse.
    .replace(/&amp;/gi, '&');
  s = s.replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return safeTextBody(s);
}

// Returns { sent } | { sent: false, skipped } | { sent: false, error }, with `refused` when the
// email is known not to have gone. `stillWanted` is asked before each try, and no answer is a no.
async function sendEmail({ to, subject, html, text, replyTo, from = 'Flock <social@flockcorp.com>', headers, category = 'transactional', purpose, stillWanted }) {
  if (!isMailableAddress(to)) {
    console.error('[email] refusing a recipient that is not one deliverable address:', maskAddress(to));
    return { sent: false, error: 'invalid recipient', refused: true };
  }
  const recipient = to.trim();
  rollHealthDay();
  health.attempted += 1;

  // The do-not-mail list, consulted HERE rather than in each caller, because a
  // suppression list every sender has to remember to check is a suppression list.
  const allowed = await suppression.checkSendAllowed(recipient, category);
  if (allowed.blocked) {
    health.suppressed += 1;
    console.warn('[email] suppressed, not sending to', maskAddress(recipient), `(${allowed.reason})`);
    if (!suppression.OPTIONAL_CATEGORIES.has(category)) {
      raiseEmailAlarm(
        `locked-out:${recipient.toLowerCase()}`,
        `${maskAddress(recipient)} is on the do-not-mail list (${allowed.reason}) and a ${category} message${purpose ? ` (${purpose})` : ''} was just refused for it. `
        + 'If that address owns a Flock account, its owner cannot verify their email and cannot reset their password, and there is no self-service way back. '
        + 'Clearing the row in email_suppressions is the only fix.',
        { reason: allowed.reason, category, purpose }
      );
    }
    return { sent: false, suppressed: true, reason: allowed.reason, refused: true };
  }

  const budget = claimRecipientBudget(recipient, category);
  if (!budget.allowed) {
    const message = `${maskAddress(recipient)} has already been mailed ${budget.cap} ${category} messages in 24 hours. `
      + 'That is a send loop, not a busy day. Nothing further in this category goes to this address until the window rolls.';
    health.capped += 1;
    console.error(`[email] REFUSING to send: ${message}`);
    raiseEmailAlarm(`cap:${category}`, message, { category, cap: budget.cap });
    return { sent: false, error: 'per-recipient daily cap', refused: true };
  }
  // The emergency path is not capped, so a loop on it would otherwise be invisible.
  if (category === EMERGENCY_CATEGORY && budget.count > PER_RECIPIENT_DAILY_CAP) {
    raiseEmailAlarm(
      `emergency-loop:${recipient.toLowerCase()}`,
      `${maskAddress(recipient)} has been sent ${budget.count} emergency messages in 24 hours. `
      + 'These are deliberately not capped so an SOS alert and its stand-down can never be swallowed, so this is being reported rather than refused. '
      + 'Check the alert cooldown in routes/safety.js.',
      { count: budget.count }
    );
  }
  const safeSubject = safeSubjectLine(subject);
  // A caller's own text part wins.
  const safeText = safeTextBody(text) || deriveTextFromHtml(html);
  const safeFrom = String(from == null ? '' : from).replace(/[\r\n]+/g, ' ').trim();
  // A parent replying to "your child raised an alarm" is the worst place in this product
  // to discover that.
  const safeReplyTo = String(replyTo == null ? DEFAULT_REPLY_TO : replyTo).replace(/[\r\n]+/g, ' ').trim();
  const extraHeaders = safeHeaders(headers);
  const shown = maskAddress(recipient);

  let resend;
  try {
    resend = resendClient();
  } catch (err) {
    console.error('[email] Resend client could not be built:', err.message);
    noteSendFailure(err.message);
    return { sent: false, error: err.message, refused: true };
  }
  if (!resend) {
    health.skipped += 1;
    console.warn('[email] RESEND_API_KEY not set, skipping email to', shown);
    // In development this is the ordinary state and the warn above is right.
    if (process.env.NODE_ENV === 'production') {
      raiseEmailAlarm(
        'no-key',
        'RESEND_API_KEY is not set on this deployment, so NOTHING is being mailed: no signup verification, no password reset, '
        + 'no SOS alert to a trusted contact and no stand-down. Nothing in the app looks broken while this is true. '
        + 'Set the variable in the Railway service.',
        { attempted: health.attempted }
      );
    }
    return { sent: false, skipped: true };
  }
  const message = {
    from: safeFrom,
    to: recipient,
    subject: safeSubject,
    html,
    ...(safeReplyTo ? { replyTo: safeReplyTo } : {}),
    ...(safeText ? { text: safeText } : {}),
    ...(extraHeaders ? { headers: extraHeaders } : {}),
  };
  // An SOS and its all-clear get a second try. Both carry one key, so the provider sends one email
  // even when the first try was accepted and only its answer was lost.
  const tries = category === EMERGENCY_CATEGORY ? ['email', 'emailRetry'] : ['email'];
  const idempotencyKey = tries.length > 1 ? randomUUID() : null;
  let unanswered = false;
  let failure = 'send failed';
  for (const [i, deadline] of tries.entries()) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, EMERGENCY_RETRY_WAIT_MS));
    if (stillWanted && !(await stillWanted().catch(() => false))) {
      console.warn('[email] no longer wanted, not sending to', shown);
      return { sent: false, error: 'no longer wanted', ...(unanswered ? {} : { refused: true }) };
    }
    let status = null;
    try {
      const { data, error } = await resend.emails.send(
        message,
        { signal: upstreamSignal(deadline), ...(idempotencyKey ? { idempotencyKey } : {}) }
      );
      if (!error) {
        console.log('[email] sent to', shown, 'id:', data?.id);
        health.sent += 1;
        health.consecutiveFailures = 0;
        health.lastSentAt = Date.now();
        return { sent: true, id: data?.id };
      }
      console.error('[email] Resend error for', shown, JSON.stringify(error));
      failure = error.message || 'send failed';
      status = error.statusCode;
    } catch (err) {
      console.error('[email] send failed for', shown, err.message);
      failure = err.message;
    }
    // Only a 4xx is an answer, and "too many at once" (429) or "still working on it" (409) says
    // nothing about the try before it.
    const answeredNo = Number.isInteger(status) && status >= 400 && status < 500;
    if (!answeredNo) unanswered = true;
    if (answeredNo && status !== 429 && status !== 409) {
      unanswered = false;
      break;
    }
  }
  noteSendFailure(failure);
  return { sent: false, error: failure, ...(unanswered ? {} : { refused: true }) };
}

// A single failed send is weather: one mailbox refused it, one request timed out.
function noteSendFailure(message) {
  health.failed += 1;
  health.consecutiveFailures += 1;
  health.lastFailureAt = Date.now();
  health.lastError = typeof message === 'string' ? message.slice(0, 300) : String(message);
  if (health.consecutiveFailures < CONSECUTIVE_FAILURES_BEFORE_ALARM) return;
  raiseEmailAlarm(
    'failing',
    `the last ${health.consecutiveFailures} outbound emails all failed. Nothing is reaching anybody: not a verification link, not a password reset, `
    + `not an SOS alert. The provider's last words were "${health.lastError}". `
    + 'Check the Resend API key, the flockcorp.com sending domain, and whether the Resend account is in good standing.',
    { consecutiveFailures: health.consecutiveFailures, lastError: health.lastError, sentToday: health.sent }
  );
}

// Where a verification link points: a page on the WEB app, with the token in the
// fragment, whose button is the only thing that spends it (POST /api/auth/verify-email).
// A venue sign-up's link says so, for a device that opens it without the sign-up's storage.
function verificationLink(token, { venue = false } = {}) {
  return `${baseWebUrl()}/verify-email#token=${encodeURIComponent(token)}${venue === true ? '&venue=1' : ''}`;
}

// Where a reset link points.
function passwordResetLink(token) {
  return `${baseWebUrl()}/reset-password#token=${encodeURIComponent(token)}`;
}

// A link in one of these messages is about to become a clickable href in somebody's
// inbox.
function isMailableLink(link) {
  return typeof link === 'string' && !isUnmailableBase(link);
}

// The TTL numbers are interpolated into body copy unescaped, which is fine for a number
// and is "expires in undefined hours" for anything else.
function ttlNumber(value, fallback) {
  // Number(Symbol) THROWS, and this helper sits inside senders whose contract is
  // "settles, never rejects" — so only the types Number can actually read are offered to
  // it.
  const n = (typeof value === 'number' || typeof value === 'string') ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function sendVerificationEmail({ to, name, link, hours }) {
  if (!isMailableLink(link)) {
    console.error('[email] refusing to mail a verification link that is not a public https URL, to', maskAddress(to));
    return { sent: false, error: 'invalid link' };
  }
  const safeName = escapeHtml(name || 'there');
  const safeLink = escapeHtml(link);
  const safeHours = ttlNumber(hours, 24);
  return sendEmail({
    to,
    subject: 'Confirm your email for Flock',
    purpose: 'a verification email',
    text: [
      'Confirm your email',
      '',
      `Hi ${name || 'there'}, someone created a Flock account with this address. Confirm it and the account is yours.`,
      '',
      link,
      '',
      `This link works once and expires in ${safeHours} hours.`,
      '',
      'If you did not sign up, ignore this. Without a confirmation the account cannot add friends, join plans, or store payment handles, and it will stay that way.',
      '',
      'The Flock Team',
    ].join('\n'),
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 24px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <img src="${baseWebUrl()}/flock-logo.png" alt="Flock" width="64" height="64" style="border-radius: 16px;" />
        </div>
        <h1 style="font-size: 24px; font-weight: 700; color: #0d2847; margin-bottom: 16px;">Confirm your email</h1>
        <p style="font-size: 16px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          Hi ${safeName}, someone created a Flock account with this address. Confirm it and the account is yours.
        </p>
        <p style="margin: 0 0 24px;">
          <a href="${safeLink}" style="display: inline-block; background: #0d2847; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 10px; font-size: 16px; font-weight: 600;">Confirm my email</a>
        </p>
        <p style="font-size: 14px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          This link works once and expires in ${safeHours} hours. If the button does nothing, paste this into your browser:<br />
          <span style="word-break: break-all; color: #2b6cb0;">${safeLink}</span>
        </p>
        <p style="font-size: 14px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          If you did not sign up, ignore this. Without a confirmation the account cannot add friends, join plans, or store payment handles, and it will stay that way.
        </p>
        <p style="font-size: 14px; color: #a0aec0;">The Flock Team</p>
      </div>
    `,
  });
}

async function sendPasswordResetEmail({ to, name, link, minutes }) {
  if (!isMailableLink(link)) {
    console.error('[email] refusing to mail a reset link that is not a public https URL, to', maskAddress(to));
    return { sent: false, error: 'invalid link' };
  }
  const safeName = escapeHtml(name || 'there');
  const safeLink = escapeHtml(link);
  const safeMinutes = ttlNumber(minutes, 60);
  return sendEmail({
    to,
    subject: 'Reset your Flock password',
    purpose: 'a password reset email',
    text: [
      'Reset your password',
      '',
      `Hi ${name || 'there'}, someone asked to reset the password on the Flock account for this address. Set a new one here.`,
      '',
      link,
      '',
      `This link works once and expires in ${safeMinutes} minutes.`,
      '',
      'If you did not ask for this, you can ignore it. Your password has not changed, and nobody can change it without this link. Setting a new password signs the account out everywhere.',
      '',
      'The Flock Team',
    ].join('\n'),
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 24px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <img src="${baseWebUrl()}/flock-logo.png" alt="Flock" width="64" height="64" style="border-radius: 16px;" />
        </div>
        <h1 style="font-size: 24px; font-weight: 700; color: #0d2847; margin-bottom: 16px;">Reset your password</h1>
        <p style="font-size: 16px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          Hi ${safeName}, someone asked to reset the password on the Flock account for this address. Set a new one here.
        </p>
        <p style="margin: 0 0 24px;">
          <a href="${safeLink}" style="display: inline-block; background: #0d2847; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 10px; font-size: 16px; font-weight: 600;">Set a new password</a>
        </p>
        <p style="font-size: 14px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          This link works once and expires in ${safeMinutes} minutes. If the button does nothing, paste this into your browser:<br />
          <span style="word-break: break-all; color: #2b6cb0;">${safeLink}</span>
        </p>
        <p style="font-size: 14px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          If you did not ask for this, you can ignore it. Your password has not changed, and nobody can change it without this link. Setting a new password signs the account out everywhere.
        </p>
        <p style="font-size: 14px; color: #a0aec0;">The Flock Team</p>
      </div>
    `,
  });
}

// The other half of the neutral answer.
async function sendPasswordResetOAuthEmail({ to, name, provider }) {
  const safeName = escapeHtml(name || 'there');
  const safeProvider = escapeHtml(provider === 'apple' ? 'Apple' : 'Google');
  return sendEmail({
    to,
    subject: 'About your Flock sign-in',
    purpose: 'a sign-in help email',
    text: [
      'There is no password to reset',
      '',
      `Hi ${name || 'there'}, someone asked to reset a Flock password for this address. This account signs in with ${provider === 'apple' ? 'Apple' : 'Google'}, so it has never had a password. Open Flock and tap Continue with ${provider === 'apple' ? 'Apple' : 'Google'}.`,
      '',
      `${baseWebUrl()}/app`,
      '',
      'Nothing about the account has changed. If this was not you, you can ignore it.',
      '',
      'The Flock Team',
    ].join('\n'),
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 24px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <img src="${baseWebUrl()}/flock-logo.png" alt="Flock" width="64" height="64" style="border-radius: 16px;" />
        </div>
        <h1 style="font-size: 24px; font-weight: 700; color: #0d2847; margin-bottom: 16px;">There is no password to reset</h1>
        <p style="font-size: 16px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          Hi ${safeName}, someone asked to reset a Flock password for this address. This account signs in with ${safeProvider}, so it has never had a password. Open Flock and tap Continue with ${safeProvider}.
        </p>
        <p style="margin: 0 0 24px;">
          <a href="${baseWebUrl()}/app" style="display: inline-block; background: #0d2847; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 10px; font-size: 16px; font-weight: 600;">Open Flock</a>
        </p>
        <p style="font-size: 14px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          Nothing about the account has changed. If this was not you, you can ignore it.
        </p>
        <p style="font-size: 14px; color: #a0aec0;">The Flock Team</p>
      </div>
    `,
  });
}

// The waitlist confirmation renders no user-supplied value: the address typed on the public site is
// only the recipient, and sendEmail refuses one that could carry markup (isMailableAddress).
const SENDER_POSTAL = 'Flock Social LLC, 2610 Long Ridge Dr, Hellertown, PA 18055';

function unsubscribeUrl(address) {
  const token = mintUnsubscribeToken(address);
  if (!token) return null;
  return `${baseApiUrl()}/api/unsubscribe?token=${encodeURIComponent(token)}`;
}

// The stop link in the share-my-location email (routes/safety.js).
function locationShareStopUrl(address) {
  const token = mintUnsubscribeToken(address);
  if (!token) return null;
  return `${baseApiUrl()}/api/unsubscribe/location-share?token=${encodeURIComponent(token)}`;
}

// The stop link in the email that stands in for a notification
// (services/noDeviceEmail.js).
function activityStopUrl(address) {
  const token = mintUnsubscribeToken(address);
  if (!token) return null;
  return `${baseApiUrl()}/api/unsubscribe/activity?token=${encodeURIComponent(token)}`;
}

async function sendWaitlistConfirmation({ to }) {
  const optOut = unsubscribeUrl(typeof to === 'string' ? to.trim() : '');
  const optOutHtml = optOut
    ? `<a href="${escapeHtml(optOut)}" style="color: #a0aec0;">Stop these emails</a>.`
    : 'Reply to this message and we will take you off the list.';
  const optOutText = optOut
    ? `Stop these emails: ${optOut}`
    : 'Reply to this message and we will take you off the list.';
  return sendEmail({
    to,
    category: 'marketing',
    subject: "You're on the Flock waitlist",
    ...(optOut ? {
      headers: {
        'List-Unsubscribe': `<${optOut}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    } : {}),
    text: [
      "You're on the list.",
      '',
      "Thanks for signing up for early access to Flock. We're building the app that replaces the broken group chat planning process with something that actually works.",
      '',
      "We'll let you know as soon as it's ready.",
      '',
      'The Flock Team',
      '',
      `You are getting this because this address was entered on the Flock waitlist at ${baseWebUrl()}.`,
      optOutText,
      SENDER_POSTAL,
    ].join('\n'),
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 24px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <img src="${baseWebUrl()}/flock-logo.png" alt="Flock" width="64" height="64" style="border-radius: 16px;" />
        </div>
        <h1 style="font-size: 24px; font-weight: 700; color: #0d2847; margin-bottom: 16px;">You're on the list.</h1>
        <p style="font-size: 16px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          Thanks for signing up for early access to Flock. We're building the app that replaces the broken group chat planning process with something that actually works.
        </p>
        <p style="font-size: 16px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          We'll let you know as soon as it's ready.
        </p>
        <p style="font-size: 14px; color: #a0aec0;">The Flock Team</p>
        <p style="font-size: 13px; color: #a0aec0; margin-top: 32px; line-height: 1.6;">
          You are getting this because this address was entered on the Flock waitlist. ${optOutHtml}<br />${escapeHtml(SENDER_POSTAL)}
        </p>
      </div>
    `,
  });
}

// The other half of the waitlist promise.
const APP_STORE_LISTING_URL = 'https://apps.apple.com/app/id6781442127';
function waitlistLaunchUrl() {
  return process.env.APP_STORE_URL || APP_STORE_LISTING_URL;
}

async function sendWaitlistLaunchEmail({ to }) {
  const getUrl = waitlistLaunchUrl();
  const optOut = unsubscribeUrl(typeof to === 'string' ? to.trim() : '');
  const optOutHtml = optOut
    ? `<a href="${escapeHtml(optOut)}" style="color: #a0aec0;">Stop these emails</a>.`
    : 'Reply to this message and we will take you off the list.';
  const optOutText = optOut
    ? `Stop these emails: ${optOut}`
    : 'Reply to this message and we will take you off the list.';
  return sendEmail({
    to,
    category: 'marketing',
    subject: 'Flock is on the App Store',
    ...(optOut ? {
      headers: {
        'List-Unsubscribe': `<${optOut}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    } : {}),
    text: [
      "You're off the waitlist.",
      '',
      'Flock is on the App Store now, free on iPhone. Start a flock, vote on where to go, and see how busy places are before you leave. Thanks for signing up early.',
      '',
      `Get Flock on the App Store: ${getUrl}`,
      '',
      'The Flock Team',
      '',
      `You are getting this because this address joined the Flock waitlist at ${baseWebUrl()}.`,
      optOutText,
      SENDER_POSTAL,
    ].join('\n'),
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 24px;">
        <div style="text-align: center; margin-bottom: 32px;">
          <img src="${baseWebUrl()}/flock-logo.png" alt="Flock" width="64" height="64" style="border-radius: 16px;" />
        </div>
        <h1 style="font-size: 24px; font-weight: 700; color: #0d2847; margin-bottom: 16px;">You're off the waitlist.</h1>
        <p style="font-size: 16px; color: #4a5568; line-height: 1.6; margin-bottom: 24px;">
          Flock is on the App Store now, free on iPhone. Start a flock, vote on where to go, and see how busy places are before you leave. Thanks for signing up early.
        </p>
        <div style="text-align: center; margin-bottom: 32px;">
          <a href="${escapeHtml(getUrl)}" style="display: inline-block; background: #0d2847; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 16px; padding: 14px 28px; border-radius: 12px;">Get Flock on the App Store</a>
        </div>
        <p style="font-size: 14px; color: #718096; line-height: 1.6;">The Flock Team</p>
        <p style="font-size: 12px; color: #a0aec0; line-height: 1.6; margin-top: 32px;">
          You are getting this because this address joined the Flock waitlist at ${baseWebUrl()}. ${optOutHtml}<br />${escapeHtml(SENDER_POSTAL)}
        </p>
      </div>
    `,
  });
}

module.exports = {
  sendEmail,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendPasswordResetOAuthEmail,
  sendWaitlistConfirmation,
  sendWaitlistLaunchEmail,
  waitlistLaunchUrl,
  verificationLink,
  passwordResetLink,
  baseWebUrl,
  baseApiUrl,
  isUnmailableBase,
  resetClient,
  PROD_WEB_URL,
  PROD_API_URL,
  // The shared vocabulary every sender needs.
  isMailableAddress,
  MAILABLE_RE,
  safeSubjectLine,
  safeHeaders,
  safeTextBody,
  maskAddress,
  unsubscribeUrl,
  locationShareStopUrl,
  activityStopUrl,
  PER_RECIPIENT_DAILY_CAP,
  resetRecipientBudget,
  escapeHtml,
  deriveTextFromHtml,
  DEFAULT_REPLY_TO,
  // The alarm and what it counts.
  emailHealthStatus,
  resetEmailHealth,
  CONSECUTIVE_FAILURES_BEFORE_ALARM,
  // Exported for the same reason resetEmailHealth is: the dedupe map's growth
  // bound is a property of THIS function, and a test that reimplemented the
  // keying would be measuring a different map from the one the alarm uses. It
  // is not called from anywhere in the app; every alarm is raised inside
  // sendEmail.
  raiseEmailAlarm,
};
