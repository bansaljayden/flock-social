// Resend's delivery webhook: bounces and complaints go on the do-not-mail list.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { suppress } = require('../services/emailSuppression');
const { maskAddress } = require('../services/emailService');
const receiptInbox = require('../services/receiptInbox');

// `whsec_`, then the base64 of 24 random bytes.
const MIN_SECRET_BYTES = 24;
// Padded or not.
const STANDARD_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
// A random 24-byte key has about 23 different bytes.
const MIN_DISTINCT_SECRET_BYTES = 12;
const SECRET_NOT_SET = 'is not set';
// Svix's own recommendation.
const TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

// { key }, or { key: null, problem }.
function webhookSecret() {
  const raw = process.env.RESEND_WEBHOOK_SECRET;
  // Never key material, and Node's decoder skips it.
  const compact = typeof raw === 'string' ? raw.replace(/\s+/g, '') : '';
  if (!compact) return { key: null, problem: SECRET_NOT_SET };
  // What a value pasted from a message or a .env file most often carries.
  const unwrapped = compact.replace(/^(['"])(.+)\1$/, '$2').replace(/\.+$/, '');
  const value = unwrapped.startsWith('whsec_') ? unwrapped.slice('whsec_'.length) : unwrapped;
  const fitsGroups = value.endsWith('=') ? value.length % 4 === 0 : value.length % 4 !== 1;
  if (!STANDARD_BASE64.test(value) || !fitsGroups) {
    return {
      key: null,
      problem: 'is set but is not whsec_ followed by standard base64 (an upper-case or doubled prefix, the '
        + 'URL-safe alphabet, or a pasted NAME=value line all look like this)',
    };
  }
  const key = Buffer.from(value, 'base64');
  if (key.length < MIN_SECRET_BYTES) {
    return {
      key: null,
      problem: `is set but decodes to ${key.length} byte${key.length === 1 ? '' : 's'}, `
        + `and a Resend signing secret is at least ${MIN_SECRET_BYTES}`,
    };
  }
  if (new Set(key).size < MIN_DISTINCT_SECRET_BYTES) {
    return {
      key: null,
      problem: 'is set but repeats a short pattern, which is a typed placeholder and not a generated secret',
    };
  }
  return { key, problem: null };
}

// Once per process: at boot in production, else on the first event it refuses.
let warnedAboutSecret = false;
function warnAboutUnusableSecret(problem) {
  if (warnedAboutSecret) return;
  warnedAboutSecret = true;
  console.error(
    `🛡️ EMAIL: RESEND_WEBHOOK_SECRET ${problem}, so POST /api/email-events refuses every delivery event and no `
    + 'hard bounce or spam complaint will ever be recorded. Copy the value out of the Resend dashboard webhook '
    + 'page exactly as shown, whsec_ included, with no quotes around it.'
  );
}

function timingSafeEqualStr(a, b) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// The header can list several, so a secret can rotate; all are checked.
function signatureMatches(header, key, id, timestamp, rawBody) {
  if (typeof header !== 'string' || !header.trim()) return false;
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest('base64');
  for (const part of header.trim().split(/\s+/)) {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) continue;
    if (timingSafeEqualStr(value, expected)) return true;
  }
  return false;
}

function timestampFresh(timestamp, nowSeconds) {
  const t = Number(timestamp);
  if (!Number.isFinite(t)) return false;
  return Math.abs(nowSeconds - t) <= TIMESTAMP_TOLERANCE_SECONDS;
}

// A permanent failure is the only bounce worth remembering.
function isPermanentBounce(data) {
  const bounce = data && data.bounce;
  const type = typeof bounce === 'string' ? bounce : (bounce && bounce.type);
  return typeof type === 'string' && type.toLowerCase() === 'permanent';
}

// Every address on a bounced message bounced.
function recipientsOf(data) {
  if (!data) return [];
  const raw = Array.isArray(data.to) ? data.to : [data.to];
  return raw.filter((a) => typeof a === 'string' && a.includes('@'));
}

router.post('/', async (req, res) => {
  const { key, problem } = webhookSecret();
  if (!key) {
    if (problem !== SECRET_NOT_SET) warnAboutUnusableSecret(problem);
    console.error(
      `[emailWebhook] RESEND_WEBHOOK_SECRET ${problem === SECRET_NOT_SET ? problem : 'is set but is not a usable signing secret'}, `
      + 'so this delivery event was refused and no bounce was recorded.'
    );
    return res.status(503).json({ error: 'Webhook not configured' });
  }

  const id = req.get('svix-id');
  const timestamp = req.get('svix-timestamp');
  const signature = req.get('svix-signature');
  if (!id || !timestamp || !signature) {
    return res.status(400).json({ error: 'Missing signature headers' });
  }
  if (!timestampFresh(timestamp, Math.floor(Date.now() / 1000))) {
    return res.status(400).json({ error: 'Stale signature' });
  }

  // The caller's mistake, so not a 500, which would count as a fault. req.is() is null with no
  // body.
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Expected an application/json body' });
  }

  // No raw bytes: server.js has put this route behind the wrong parser.
  const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : null;
  if (rawBody === null) {
    console.error('[emailWebhook] a JSON request arrived with no raw body. The route is mounted without its raw-body parser in server.js.');
    return res.status(500).json({ error: 'Server error' });
  }
  if (!signatureMatches(signature, key, id, timestamp, rawBody)) {
    console.warn('[emailWebhook] signature did not verify; event ignored.');
    return res.status(401).json({ error: 'Bad signature' });
  }

  try {
    const event = req.body && typeof req.body === 'object' ? req.body : {};
    const type = typeof event.type === 'string' ? event.type : '';
    const data = event.data && typeof event.data === 'object' ? event.data : {};

    // A received email is a receipt or nothing.
    if (type === 'email.received') {
      const out = await receiptInbox.handleReceived(data);
      if (out.retry) return res.status(500).json({ error: 'Could not read the received email' });
      return res.status(200).json({ ok: true });
    }

    let reason = null;
    let detail = null;
    if (type === 'email.complained') {
      reason = 'complaint';
      detail = 'spam complaint';
    } else if (type === 'email.bounced' && isPermanentBounce(data)) {
      reason = 'bounce';
      const bounce = data.bounce;
      detail = bounce && typeof bounce.subType === 'string' ? `permanent bounce: ${bounce.subType}` : 'permanent bounce';
    }

    // Delivered, opened, soft bounce and the like.
    if (!reason) return res.status(200).json({ ok: true });

    // A 200 stops the retries, so only once the row is written. A second suppression does nothing.
    let allWritten = true;
    for (const address of recipientsOf(data)) {
      const ok = await suppress(address, reason, detail);
      if (ok) {
        console.warn(`[emailWebhook] ${reason} recorded for ${maskAddress(address)}; Flock will not mail it again.`);
      } else {
        allWritten = false;
        console.error(`[emailWebhook] could not record ${reason} for ${maskAddress(address)}; asking for redelivery.`);
      }
    }
    if (!allWritten) return res.status(500).json({ error: 'Could not record the suppression' });
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[emailWebhook] event handling failed:', err.message);
    return res.status(500).json({ error: 'Server error' });
  }
});

// Every warning in this file is written on the request path, which assumes a request.
if (process.env.NODE_ENV === 'production') {
  const { key, problem } = webhookSecret();
  if (!key && problem === SECRET_NOT_SET) {
    console.error(
      '🛡️ EMAIL: RESEND_WEBHOOK_SECRET is not set, so POST /api/email-events refuses every delivery event. '
      + 'No hard bounce and no spam complaint will ever be recorded, email_suppressions stays empty, and Flock keeps '
      + 'mailing addresses that no longer exist. Create the webhook in the Resend dashboard, point it at '
      + '/api/email-events, subscribe it to email.bounced and email.complained (and email.received for the receipts '
      + 'the owner\'s Gmail forwards), and copy its whsec_ secret here.'
    );
  } else if (!key) {
    warnAboutUnusableSecret(problem);
  }
}

module.exports = router;
// So the money hub's setup step judges the secret as the route does.
module.exports.secretStatus = () => {
  const { key, problem } = webhookSecret();
  return { usable: !!key, notSet: problem === SECRET_NOT_SET, problem };
};
module.exports.__testing = { signatureMatches, isPermanentBounce, recipientsOf, timestampFresh, webhookSecret };
