// Meanwhile the alarms with the most user-visible consequences reached nobody at all.
const pool = require('../config/database');
// Held as a module object, not destructured: tests replace sendEmail on the
// module, and a destructured copy would keep calling the original.
const emailService = require('./emailService');

const LEGS = ['email', 'push'];

// A push body is a lock-screen line, not an email. Anything longer is cut by
// the phone anyway, and cutting it here keeps the ellipsis in a sane place.
const PUSH_TITLE_MAX = 60;
const PUSH_BODY_MAX = 180;

function alertAddresses() {
  return String(process.env.MODERATION_ALERT_EMAIL || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.includes('@'));
}

// The same variable server.js reads to grant role='admin' at boot, so "who
// gets an ops push" and "who can open the admin dashboard" cannot drift apart.
function adminUserIds() {
  return String(process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function clamp(text, max) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

async function claimToday(key) {
  const claim = await pool.query(
    `INSERT INTO ops_alert_ledger (alert_key, sent_on)
     VALUES ($1, CURRENT_DATE)
     ON CONFLICT (alert_key, sent_on) DO NOTHING
     RETURNING sent_on`,
    [key]
  );
  return claim.rows.length > 0;
}

async function releaseToday(key) {
  await pool
    .query('DELETE FROM ops_alert_ledger WHERE alert_key = $1 AND sent_on = CURRENT_DATE', [key])
    .catch(() => {});
}

// emailService.sendEmail fails SOFT: a refused or failed send comes back as { sent: false
// } rather than a throw.
async function sendEmailLeg(to, subject, text) {
  try {
    const r = await emailService.sendEmail({ to, subject, text });
    // Strict: only an answer that says the mail left counts. A skipped send
    // (no key, a suppressed address) is not a delivery either.
    if (!r || r.sent !== true) return { ok: false, error: (r && (r.error || r.reason)) || (r && r.skipped ? 'no email key' : 'not sent') };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function pushReached(r) {
  if (!r) return false;
  if (Number(r.sent) > 0) return true;
  if (r.settled) return true;
  return r.skipped === true && r.reason === 'quiet-held';
}

async function sendPushLeg(ids, key, title, body) {
  let pushHelper;
  try {
    // Lazy: pushHelper loads firebaseService, and firebaseService raises its
    // own alarm through this file, so a top-level require would be a cycle.
    // eslint-disable-next-line global-require
    pushHelper = require('./pushHelper');
  } catch (err) {
    return { ok: false, error: `pushHelper failed to load: ${err.message}` };
  }
  const results = await Promise.allSettled(
    ids.map((id) => pushHelper.pushAlways(id, title, body, { type: 'ops_alert', alert: key }))
  );
  const reached = results.filter((r) => r.status === 'fulfilled' && pushReached(r.value)).length;
  if (reached > 0) return { ok: true, reached };
  const why = results.map((r) => (r.status === 'rejected'
    ? (r.reason && r.reason.message) || 'rejected'
    : (r.value && r.value.reason) || 'nothing delivered'));
  return { ok: false, error: [...new Set(why)].join(', ') };
}

/** Tell a person, at most once per `key` per calendar day. */
async function opsAlert({ key, subject, text, push, legs = LEGS, tag = '[ops-alert]' } = {}) {
  try {
    if (typeof key !== 'string' || !key) return { skipped: 'no-key' };
    const wanted = Array.isArray(legs) ? legs.filter((l) => LEGS.includes(l)) : LEGS;
    const to = wanted.includes('email') ? alertAddresses() : [];
    const admins = wanted.includes('push') ? adminUserIds() : [];
    if (to.length === 0 && admins.length === 0) {
      // Doing nothing quietly here would recreate the original bug one layer up: a
      // watchdog that looks armed and reaches nobody.
      const need = wanted.map((l) => (l === 'email' ? 'MODERATION_ALERT_EMAIL' : 'ADMIN_USER_IDS')).join(' or ');
      console.error(`${tag} ${subject}, and ${need} is unset; nobody was told.`);
      return { skipped: 'no-recipient' };
    }

    if (!(await claimToday(key))) return { skipped: 'already-sent-today' };

    const pushTitle = clamp((push && push.title) || subject, PUSH_TITLE_MAX);
    // The lock screen has room for what broke, not for what to do about it.
    // When the email leg is going out too, the push says where the rest is.
    const pointer = to.length ? ' The alert email has the details.' : '';
    const firstLine = String(text || '').split('\n').find((l) => l.trim()) || subject;
    const pushBody = clamp((push && push.body) || firstLine, PUSH_BODY_MAX - pointer.length) + pointer;

    const [emailOut, pushOut] = await Promise.all([
      to.length ? sendEmailLeg(to[0], subject, text) : null,
      admins.length ? sendPushLeg(admins, key, pushTitle, pushBody) : null,
    ]);

    const reached = [];
    if (emailOut && emailOut.ok) reached.push('email');
    if (pushOut && pushOut.ok) reached.push('push');
    if (emailOut && !emailOut.ok) console.error(`${tag} alert email failed: ${emailOut.error}`);
    if (pushOut && !pushOut.ok) console.error(`${tag} alert push reached no admin device: ${pushOut.error}`);

    if (reached.length === 0) {
      await releaseToday(key);
      console.error(`${tag} ${subject}, and the alert was NOT delivered. The next run will try again.`);
      return { failed: true };
    }
    console.error(`${tag} ${subject}. Alert sent by ${reached.join(' and ')}.`);
    return { sent: true, legs: reached };
  } catch (err) {
    console.error(`${tag} alert failed:`, err && err.message ? err.message : err);
    return { failed: true };
  }
}

module.exports = {
  opsAlert,
  alertAddresses,
  adminUserIds,
  pushReached,
  PUSH_TITLE_MAX,
  PUSH_BODY_MAX,
};
