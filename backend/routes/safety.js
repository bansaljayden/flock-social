const express = require('express');
const router = express.Router();
// authenticateAllowBanned: a ban must not take SOS away. The app still signs a banned account out
// at boot, so opening that screen to them is the app's job.
const { authenticate, authenticateAllowBanned } = require('../middleware/auth');
const pool = require('../config/database');
const { stripHtml } = require('../utils/sanitize');
// const resend = process.env.RESEND_API_KEY ?
const emailService = require('../services/emailService');
const { escapeHtml, isMailableAddress, maskAddress } = emailService;
const { suppressionReason, HARD_REASONS, EMERGENCY_CATEGORY } = require('../services/emailSuppression');
const { pushAlways, newerSosAlarmReached } = require('../services/pushHelper');
// services/pushHelper.js builds the same pushes from here when it has to send one again.
const { COARSE_FIX_METRES, accuracyPhrase, alarmPush, allClearPush } = require('../services/sosPushes');

// Short, because a subject reads "🚨 Emergency Alert from {name}".
function safeSubjectText(str) {
  return String(str == null ? '' : str).replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
}

// Plain "Flock": "Flock Safety" is another company, and this sender also carries mail that is no
// emergency.
const SAFETY_FROM = 'Flock <alerts@flockcorp.com>';

// What the do-not-mail list asks. Only POST /alert says 'emergency'.
async function sendAlertEmail(to, subject, htmlBody, { category = 'transactional', stillWanted } = {}) {
  const result = await emailService.sendEmail({
    to, subject, html: htmlBody, from: SAFETY_FROM, category, stillWanted,
  });
  if (result.skipped) {
    console.warn('[Safety] alert NOT sent to', maskAddress(to), ': RESEND_API_KEY is not set');
  } else if (!result.sent) {
    console.error('[Safety] alert NOT sent to', maskAddress(to), ':', result.error);
  }
  return result;
}

// `stopUrl` is the recipient's own stop link (emailService locationShareStopUrl).
async function sendShareEmail(to, subject, htmlBody, stopUrl) {
  const result = await emailService.sendEmail({
    to, subject, html: htmlBody, from: SAFETY_FROM, category: 'location_share',
    ...(stopUrl ? {
      headers: {
        'List-Unsubscribe': `<${stopUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    } : {}),
  });
  if (result.suppressed) {
    console.warn('[Safety] location share NOT sent to', maskAddress(to), ': the address is on the do-not-mail list');
  } else if (result.skipped) {
    console.warn('[Safety] location share NOT sent to', maskAddress(to), ': RESEND_API_KEY is not set');
  } else if (!result.sent) {
    console.error('[Safety] location share NOT sent to', maskAddress(to), ':', result.error);
  }
  return result;
}

// A bad type must cost an SOS its location, never the SOS: toFixed on a string would throw after
// the row is committed and before anything is sent.
function readCoords(latitude, longitude) {
  const lat = typeof latitude === 'number' ? latitude
    : (typeof latitude === 'string' && latitude.trim() !== '' ? Number(latitude) : NaN);
  const lng = typeof longitude === 'number' ? longitude
    : (typeof longitude === 'string' && longitude.trim() !== '' ? Number(longitude) : NaN);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

// Metres, or null. The email prints it, because a cell-tower fix looks as exact as GPS.
function readAccuracy(value) {
  const n = typeof value === 'number' ? value
    : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
  // Zero, a negative or over 100 km is a broken sensor, so it reads as not told.
  if (!Number.isFinite(n) || n <= 0 || n > 100000) return null;
  return n;
}

// `email_deliverable` false means the address is on the do-not-mail list. An SOS still goes to it,
// and only the person who typed it can fix it.
router.get('/contacts', authenticateAllowBanned, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM trusted_contacts WHERE user_id = $1 ORDER BY created_at DESC',
      [req.user.id]
    );
    const contacts = await Promise.all(result.rows.map(async (c) => ({
      ...c,
      email_deliverable: isMailableAddress(c.contact_email)
        ? !HARD_REASONS.has(await suppressionReason(c.contact_email))
        : false,
    })));
    res.json({ contacts });
  } catch (err) {
    console.error('[Safety] Get contacts error:', err);
    res.status(500).json({ error: 'Failed to load contacts' });
  }
});

const MAX_TRUSTED_CONTACTS = 5;
// services/moderationAlerts.js already refused all three for the operator-facing list.
const EMAIL_RE = emailService.MAILABLE_RE;

// Email is the only way an alert is delivered, so a contact needs one.
const FIELD_LIMITS = { name: 100, phone: 20, email: 254, relationship: 50 };

// Names the character that is the problem.
const PHONE_SHAPE_RE = /^\+?[\d ().-]+$/;
const MIN_PHONE_DIGITS = 4;

function phoneError(phone) {
  if (!PHONE_SHAPE_RE.test(phone)) {
    return 'A phone number can only contain digits, spaces, and + - ( ) .';
  }
  if ((phone.match(/\d/g) || []).length < MIN_PHONE_DIGITS) {
    return 'That phone number does not look right';
  }
  return null;
}

function readContactFields(body) {
  const name = typeof body.name === 'string' ? stripHtml(body.name).trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const relationship = typeof body.relationship === 'string' ? stripHtml(body.relationship).trim() : '';

  if (!name || !phone) return { error: 'Name and phone are required' };
  if (!email) return { error: 'An email address is required. Alerts are sent by email.' };
  // Length before shape, so the message names the real problem.
  if (email.length > FIELD_LIMITS.email) return { error: 'That email address is too long' };
  if (!isMailableAddress(email)) return { error: 'That email address does not look right. It has to be one address that can receive mail.' };
  if (name.length > FIELD_LIMITS.name) return { error: `Name must be ${FIELD_LIMITS.name} characters or fewer` };
  if (phone.length > FIELD_LIMITS.phone) return { error: `Phone number must be ${FIELD_LIMITS.phone} characters or fewer` };
  const phoneProblem = phoneError(phone);
  if (phoneProblem) return { error: phoneProblem };
  if (relationship.length > FIELD_LIMITS.relationship) return { error: `Relationship must be ${FIELD_LIMITS.relationship} characters or fewer` };

  return { name, phone, email, relationship: relationship || null };
}

// Nobody confirms that a contact agreed to this.
const MAX_CONTACT_WRITES_PER_HOUR = 20;
const CONTACT_WRITE_WINDOW_MS = 60 * 60 * 1000;
const CONTACT_WRITE_MAX_KEYS = 5000;
const contactWrites = new Map(); // userId -> { count, resetAt }

function windowFor(userId, now) {
  if (contactWrites.size > CONTACT_WRITE_MAX_KEYS) {
    for (const [k, v] of contactWrites) if (now >= v.resetAt) contactWrites.delete(k);
    while (contactWrites.size > CONTACT_WRITE_MAX_KEYS) {
      contactWrites.delete(contactWrites.keys().next().value);
    }
  }
  let entry = contactWrites.get(userId);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + CONTACT_WRITE_WINDOW_MS };
    contactWrites.set(userId, entry);
  }
  return entry;
}

function allowContactWrite(userId, now = Date.now()) {
  return windowFor(userId, now).count < MAX_CONTACT_WRITES_PER_HOUR;
}

// Charged WHERE the write lands, not where the request arrives.
function chargeContactWrite(userId) {
  windowFor(userId, Date.now()).count += 1;
}

function refuseContactWriteBurst(req, res) {
  if (allowContactWrite(req.user.id)) return false;
  res.status(429).json({
    error: 'You have changed your trusted contacts a lot in the last hour. Give it a while before changing them again.',
  });
  return true;
}

const PHONE_TAKEN = 'One of your other trusted contacts already has that phone number.';

router.post('/contacts', authenticate, async (req, res) => {
  try {
    if (refuseContactWriteBurst(req, res)) return;
    const fields = readContactFields(req.body);
    if (fields.error) return res.status(400).json({ error: fields.error });
    const { name, phone, email, relationship } = fields;

    // One transaction under a per-user lock, so adds at once cannot pass the cap.
    const client = await pool.connect();
    let contact;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('safety:' || $1::text))", [String(req.user.id)]);

      // The same number with another address is another person. A saved address that cannot take
      // mail reaches nobody, so it can still be repaired here.
      const held = await client.query(
        'SELECT contact_email FROM trusted_contacts WHERE user_id = $1 AND contact_phone = $2',
        [req.user.id, phone]
      );
      const heldEmail = held.rows[0]?.contact_email;
      if (isMailableAddress(heldEmail) && heldEmail.toLowerCase() !== email.toLowerCase()) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: PHONE_TAKEN });
      }

      // Counts the rows this write will not touch: would it add a sixth person?
      const count = await client.query(
        'SELECT COUNT(*)::int AS n FROM trusted_contacts WHERE user_id = $1 AND contact_phone IS DISTINCT FROM $2',
        [req.user.id, phone]
      );
      if (count.rows[0].n >= MAX_TRUSTED_CONTACTS) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `You can have up to ${MAX_TRUSTED_CONTACTS} trusted contacts` });
      }

      // A changed address resets email_set_at, so an earlier SOS's all-clear never goes to an
      // address that did not get the alarm. PUT /contacts/:id has the same CASE.
      const result = await client.query(
        `INSERT INTO trusted_contacts (user_id, contact_name, contact_phone, contact_email, relationship)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, contact_phone) DO UPDATE
           SET contact_name = EXCLUDED.contact_name,
               contact_email = EXCLUDED.contact_email,
               relationship = EXCLUDED.relationship,
               email_set_at = CASE WHEN trusted_contacts.contact_email IS DISTINCT FROM EXCLUDED.contact_email THEN NOW()
                                   ELSE COALESCE(trusted_contacts.email_set_at, trusted_contacts.created_at) END
         RETURNING *`,
        [req.user.id, name, phone, email, relationship]
      );
      contact = result.rows[0];

      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    // Reached only when the INSERT committed.
    chargeContactWrite(req.user.id);
    res.status(201).json({ contact });
  } catch (err) {
    console.error('[Safety] Add contact error:', err);
    res.status(500).json({ error: 'Failed to add contact' });
  }
});

const contactId = (raw) => {
  if (!/^\d{1,10}$/.test(String(raw))) return null;
  const id = parseInt(raw, 10);
  return id >= 1 && id <= 2147483647 ? id : null;
};

router.put('/contacts/:id', authenticate, async (req, res) => {
  try {
    if (refuseContactWriteBurst(req, res)) return;
    const id = contactId(req.params.id);
    if (id === null) return res.status(404).json({ error: 'Contact not found' });
    const fields = readContactFields(req.body);
    if (fields.error) return res.status(400).json({ error: fields.error });
    const { name, phone, email, relationship } = fields;
    // email_set_at moves only when the address does.
    const result = await pool.query(
      `UPDATE trusted_contacts
          SET contact_name = $1, contact_phone = $2, contact_email = $3::text, relationship = $4,
              email_set_at = CASE WHEN contact_email IS DISTINCT FROM $3::text THEN NOW()
                                  ELSE COALESCE(email_set_at, created_at) END
        WHERE id = $5 AND user_id = $6 RETURNING *`,
      [name, phone, email, relationship, id, req.user.id]
    );
    if (result.rowCount === 0) {
      // Nothing changed, so nothing new can be mailed: not charged.
      return res.status(404).json({ error: 'Contact not found' });
    }
    chargeContactWrite(req.user.id);
    res.json({ contact: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({
        error: PHONE_TAKEN,
      });
    }
    console.error('[Safety] Update contact error:', err);
    res.status(500).json({ error: 'Failed to update contact' });
  }
});

router.delete('/contacts/:id', authenticate, async (req, res) => {
  try {
    const id = contactId(req.params.id);
    if (id === null) return res.status(404).json({ error: 'Contact not found' });
    const result = await pool.query(
      'DELETE FROM trusted_contacts WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, req.user.id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Contact not found' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[Safety] Delete contact error:', err);
    res.status(500).json({ error: 'Failed to delete contact' });
  }
});

// Or taps at once would each mail every contact.
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const ALERT_FLOOR_MS = 60 * 1000;          // hard minimum between sends
const ESCALATION_WINDOW_MS = 15 * 60 * 1000;
const MAX_ESCALATIONS = 3;                 // delivered alerts per 15 min, ceiling
const MAX_ATTEMPTS_PER_WINDOW = 6;         // outer bound: any attempt, delivered or not
const ESCALATION_METERS = 250;             // "I have moved" threshold

const LOCATION_FOLLOWUP_WINDOW_MS = 60 * 1000;

// A location found late must not go out after "I'm OK": the app can take 30 s over the alert, 46 s
// over the fix and 30 s over sending it.
const STOOD_DOWN_CHASE_HOLD_MS = 120 * 1000;

// How long after a withdrawn alert this request is refused.
function standDownHoldMs(coords, includeLocation, withdrawnAlert, freshPress = false) {
  if (freshPress === true) return ALERT_FLOOR_MS;
  const hadNoLocation = withdrawnAlert.latitude == null && withdrawnAlert.longitude == null;
  const reachedContacts = (Number(withdrawnAlert.contacts_alerted) || 0) > 0;
  const bringsLocation = coords != null || includeLocation === true;
  return hadNoLocation && reachedContacts && bringsLocation ? STOOD_DOWN_CHASE_HOLD_MS : ALERT_FLOOR_MS;
}

// And it is asked whatever the newest alert is.
const STOOD_DOWN_CHASE_SOURCE_SQL = `SELECT id, latitude, longitude, withdrawn_at,
            COALESCE(contacts_alerted, 0) AS contacts_alerted,
            EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE 'UTC') - created_at)) * 1000 AS age_ms
       FROM emergency_alerts
      WHERE user_id = $1
        AND withdrawn_at IS NOT NULL
        AND latitude IS NULL AND longitude IS NULL
        AND COALESCE(contacts_alerted, 0) > 0
        AND created_at > (NOW() AT TIME ZONE 'UTC') - ($2::int * INTERVAL '1 millisecond')
      ORDER BY created_at DESC
      LIMIT 1`;

const CALL_911 = 'If you are in danger, call 911.';

// "I'm OK" waits for an alert still being mailed. The row says so itself, so it holds across a
// deploy: nobody is confirmed on it and it is younger than both tries of an email
// (services/emailService.js).
const SENDING_MAX_MS = 14000;
const SENDING_POLL_MS = 250;
const stillSending = (row) => !(Number(row.contacts_alerted) > 0) && Number(row.age_ms) < SENDING_MAX_MS;

// `unconfirmed`: the mail provider gave no answer, so they may be holding the alarm.
const contactOnRow = (c, confirmed) => ({
  name: String(c.contact_name || '').slice(0, 100),
  email: c.contact_email,
  ...(confirmed ? {} : { unconfirmed: true }),
});

// Haversine, only ever compared with ESCALATION_METERS.
function metresBetween(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function isEscalation(coords, previous) {
  if (!coords) return false;
  const hadLocation = previous.latitude != null && previous.longitude != null;
  if (!hadLocation) return true;
  return metresBetween(coords, { lat: Number(previous.latitude), lng: Number(previous.longitude) }) > ESCALATION_METERS;
}

// A later location adds to an alert only while it stands (withdrawn_at, migration 084). An older
// build does not name the alert it follows, so the hold after a stand-down is what stops it.
function escalationKind(previous) {
  const hadLocation = previous && previous.latitude != null && previous.longitude != null;
  return hadLocation ? 'moved' : 'location';
}

function isLocationFollowUp(coords, previous, ageMs) {
  if (!coords || !previous) return false;
  if (previous.withdrawn_at != null) return false;
  if (previous.latitude != null || previous.longitude != null) return false;
  return Number(ageMs) <= LOCATION_FOLLOWUP_WINDOW_MS;
}

const realNames = (names) => names.map((n) => String(n == null ? '' : n).trim()).filter(Boolean);

// "Mum" / "Mum and Dad" / "Mum, Dad and 2 others".
function nameList(names) {
  const list = realNames(names);
  if (list.length === 0) return 'your contacts';
  if (list.length <= 2) return list.join(' and ');
  return `${list[0]}, ${list[1]} and ${list.length - 2} other${list.length - 2 === 1 ? '' : 's'}`;
}

// "Mum has" / "Mum and Dad have".
function namePhrase(names) {
  const count = realNames(names).length;
  if (count === 0) return 'They have';
  return `${nameList(names)} ${count === 1 ? 'has' : 'have'}`;
}

function agoPhrase(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${Math.max(1, s)} second${s === 1 ? '' : 's'} ago`;
  const m = Math.round(s / 60);
  return `${m} minute${m === 1 ? '' : 's'} ago`;
}

// Settled one by one, so a dead address never costs another contact.

// The people on the sender's current plan, by socket and push (alertFlockMembers).
const SOS_FLOCK_WINDOW_HOURS = 12;

// The audience for BOTH directions of an SOS.
const SOS_FLOCK_AUDIENCE_SQL = `SELECT DISTINCT fm.user_id
       FROM flock_members fm
       JOIN flocks f ON f.id = fm.flock_id
       JOIN flock_members me
         ON me.flock_id = f.id AND me.user_id = $1 AND me.status = 'accepted'
      WHERE fm.status = 'accepted'
        AND fm.user_id <> $1
        AND f.status = 'confirmed'
        AND f.event_time IS NOT NULL
        AND f.event_time BETWEEN (NOW() AT TIME ZONE 'UTC') - ($2::int * INTERVAL '1 hour')
                            AND (NOW() AT TIME ZONE 'UTC') + ($2::int * INTERVAL '1 hour')
        AND COALESCE((SELECT is_banned FROM users u WHERE u.id = fm.user_id), FALSE) = FALSE
        AND NOT EXISTS (
          SELECT 1 FROM user_blocks b
          WHERE (b.blocker_id = $1 AND b.blocked_id = fm.user_id)
             OR (b.blocker_id = fm.user_id AND b.blocked_id = $1)
        )`;

// Only for a location follow-up: the ids its alert recorded (migration 063).
async function alertFlockMembers(io, user, coords, contactsAlerted, alertId = null, leg = {}) {
  const followed = Array.isArray(leg.audienceIds)
    ? leg.audienceIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  const members = followed.length > 0
    ? await pool.query(SOS_STAND_DOWN_SNAPSHOT_SQL, [user.id, followed])
    : await pool.query(SOS_FLOCK_AUDIENCE_SQL, [user.id, SOS_FLOCK_WINDOW_HOURS]);

  // the newest alarm that still stands, or the all-clear when none does.
  const audience = members.rows.map((row) => Number(row.user_id));
  // The alarm's own time, read from the database clock ("Which alarm a stand-down calls off", above
  // notifyFlockStandDown).
  let toldMs = null;
  if (alertId) {
    const recorded = await pool.query(
      `UPDATE emergency_alerts SET flock_recipient_ids = $1::int[]
        WHERE id = $2 AND withdrawn_at IS NULL
      RETURNING id,
                FLOOR(EXTRACT(EPOCH FROM GREATEST(
                  clock_timestamp(),
                  (SELECT MAX(w.withdrawn_at) FROM emergency_alerts w WHERE w.user_id = emergency_alerts.user_id)
                    AT TIME ZONE 'UTC' + INTERVAL '1 millisecond'
                )) * 1000)::bigint AS told_ms`,
      [audience, alertId]
    );
    if (recorded.rows.length === 0) {
      const state = await pool.query('SELECT withdrawn_at FROM emergency_alerts WHERE id = $1', [alertId]);
      if (state.rows[0] && state.rows[0].withdrawn_at != null) {
        console.log(`[Safety] SOS ${alertId} from user ${user.id} was stood down before the flock heard it, so the flock is not told.`);
        return { notified: 0, recipientIds: [], withdrawn: true };
      }
    } else {
      toldMs = Number(recorded.rows[0].told_ms);
    }
  }

  if (members.rows.length === 0) return { notified: 0, recipientIds: [] };

  const { title, body, data: payload } = alarmPush({
    senderId: user.id,
    name: user.name,
    coords,
    fixMetres: coords ? readAccuracy(leg.fixMetres) : null,
    contactsAlerted,
    at: new Date(Number.isFinite(toldMs) && toldMs > 0 ? toldMs : Date.now()).toISOString(),
  });

  for (const row of members.rows) {
    // The socket first: an open app should not wait for the notification tray.
    if (io) io.to(`user:${row.user_id}`).emit('safety_alert', payload);
  }

  // `alertId` is for the server only, stripped before a device sees it. pushHelper uses it to drop
  // an alarm that has been stood down.
  const results = await Promise.allSettled(
    members.rows.map((row) => pushAlways(row.user_id, title, body, {
      ...payload,
      toUserId: String(row.user_id),
      ...(alertId ? { alertId: String(alertId) } : {}),
    }))
  );
  // Only a delivered push counts as reached.
  const notified = results.filter((r) => r.status === 'fulfilled' && r.value && (r.value.sent || 0) > 0).length;
  console.log(`[Safety] SOS from user ${user.id} reached ${notified} of ${members.rows.length} flock members in the app.`);
  // Written on the alert row by the caller.
  return { notified, recipientIds: members.rows.map((row) => Number(row.user_id)) };
}

// On the alert's row, so the all-clear goes to exactly those people (migration 063).
function recordFlockRecipients(alertId, leg) {
  // A leg that stood itself down told nobody, and the row already says so.
  if (!alertId || !leg || leg.withdrawn || !Array.isArray(leg.recipientIds)) return null;
  return pool.query('UPDATE emergency_alerts SET flock_recipient_ids = $1::int[] WHERE id = $2', [leg.recipientIds, alertId]);
}

// Exactly those people, less anyone banned or blocked since.
const SOS_STAND_DOWN_SNAPSHOT_SQL = `SELECT DISTINCT u.id AS user_id
       FROM users u
      WHERE u.id = ANY($2::int[])
        AND u.id <> $1
        AND COALESCE(u.is_banned, FALSE) = FALSE
        AND NOT EXISTS (
          SELECT 1 FROM user_blocks b
          WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
             OR (b.blocker_id = u.id AND b.blocked_id = $1)
        )`;

// The app closes an alarm only when its `at` is no later than the all-clear's (standDownCovers in
// frontend/src/services/pushNavigation.js), so both stamps come from Postgres's clock.

// `stoodDownAt` is the stand-down's withdrawn_at in epoch milliseconds.
async function notifyFlockStandDown(io, user, hoursSinceAlert = 0, recipientIds = null, stoodDownAt = null) {
  // `recipientIds` is what the alarm recorded (migration 063).
  const snapshot = Array.isArray(recipientIds)
    ? recipientIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  const windowHours = SOS_FLOCK_WINDOW_HOURS + Math.max(0, Math.ceil(Number(hoursSinceAlert) || 0));
  if (Array.isArray(recipientIds) && snapshot.length === 0) return { notified: 0 };
  const members = Array.isArray(recipientIds)
    ? await pool.query(SOS_STAND_DOWN_SNAPSHOT_SQL, [user.id, snapshot])
    : await pool.query(SOS_FLOCK_AUDIENCE_SQL, [user.id, windowHours]);
  if (members.rows.length === 0) return { notified: 0 };

  const stamped = Number(stoodDownAt);
  const { title, body, data: payload } = allClearPush({
    senderId: user.id,
    name: user.name,
    at: new Date(Number.isFinite(stamped) && stamped > 0 ? stamped : Date.now()).toISOString(),
  });
  // Nobody a newer alarm has reached is told this person is OK.
  const superseded = await Promise.all(
    members.rows.map((row) => newerSosAlarmReached(row.user_id, payload))
  );
  members.rows.forEach((row, i) => {
    if (io && !superseded[i]) io.to(`user:${row.user_id}`).emit('safety_alert_cancelled', payload);
  });
  // Rings through quiet hours: the alarm already woke them, and they may have put the phone down to
  // go and help.
  const results = await Promise.allSettled(
    members.rows.map((row) => pushAlways(row.user_id, title, body, { ...payload, toUserId: String(row.user_id) }))
  );
  const notified = results.filter((r) => r.status === 'fulfilled' && r.value && (r.value.sent || 0) > 0).length;
  console.log(`[Safety] Stand-down from user ${user.id} reached ${notified} of ${members.rows.length} flock members.`);
  return { notified };
}

router.post('/alert', authenticateAllowBanned, async (req, res) => {
  try {
    const { latitude, longitude, accuracy, includeLocation, timezone, followUpTo } = req.body;

    // Parsed once, up front, before anything is committed or sent.
    const coords = includeLocation === false ? null : readCoords(latitude, longitude);
    const fixMetres = coords ? readAccuracy(accuracy) : null;
    // Anything else reads as "not a follow-up", so the tag can never cost a delivery.
    const followUpId = /^[1-9]\d{0,9}$/.test(String(followUpTo ?? '')) && Number(followUpTo) <= 2147483647
      ? Number(followUpTo)
      : null;
    const freshPress = req.body.fresh === true;

    const client = await pool.connect();
    let contacts;
    let userName;
    let alertId;
    let updateKind = null; // 'moved' | 'location'
    let updateAgeMs = 0;
    let original = null;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('safety:' || $1::text))", [String(req.user.id)]);

      // Nothing is claimed and nothing is sent.
      if (followUpId !== null) {
        const target = await client.query(
          `SELECT id, created_at, withdrawn_at, flock_recipient_ids
             FROM emergency_alerts
            WHERE id = $1 AND user_id = $2`,
          [followUpId, req.user.id]
        );
        const followed = target.rows[0] || null;
        if (followed && followed.withdrawn_at != null) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: `You said you are OK, so your location was not sent. If you need help again, send a new alert. ${CALL_911}`,
            withdrawn: true,
          });
        }
        original = followed;
      }

      // The latest attempt of any kind, and how many delivered ones are in the escalation window.
      const recent = await client.query(
        `SELECT id,
                created_at,
                withdrawn_at,
                flock_recipient_ids,
                latitude,
                longitude,
                COALESCE(contacts_alerted, 0) AS contacts_alerted,
                EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE 'UTC') - created_at)) * 1000 AS age_ms,
                (SELECT COUNT(*)::int FROM emergency_alerts e2
                  WHERE e2.user_id = $1
                    AND COALESCE(e2.contacts_alerted, 0) > 0
                    AND e2.created_at > (NOW() AT TIME ZONE 'UTC') - ($2::int || ' milliseconds')::interval) AS delivered_in_window,
                (SELECT COUNT(*)::int FROM emergency_alerts e3
                  WHERE e3.user_id = $1
                    AND e3.created_at > (NOW() AT TIME ZONE 'UTC') - ($2::int || ' milliseconds')::interval) AS attempts_in_window
         FROM emergency_alerts
         WHERE user_id = $1
         ORDER BY created_at DESC LIMIT 1`,
        [req.user.id, ESCALATION_WINDOW_MS]
      );

      const last = recent.rows[0] || null;
      if (last) {
        const ageMs = Number(last.age_ms) || 0;
        const delivered = last.contacts_alerted > 0;
        const withdrawn = last.withdrawn_at != null;

        // For a while after a stand-down nothing untagged goes out.
        let leftMs = withdrawn ? standDownHoldMs(coords, includeLocation, last, freshPress) - ageMs : 0;
        if (followUpId === null && freshPress !== true && (coords != null || includeLocation === true)) {
          const chased = (await client.query(STOOD_DOWN_CHASE_SOURCE_SQL, [req.user.id, STOOD_DOWN_CHASE_HOLD_MS])).rows[0];
          if (chased && chased.withdrawn_at != null) {
            leftMs = Math.max(leftMs,
              standDownHoldMs(coords, includeLocation, chased, freshPress) - (Number(chased.age_ms) || 0));
          }
        }
        if (leftMs > 0) {
          await client.query('ROLLBACK');
          const secsLeft = Math.max(1, Math.ceil(leftMs / 1000));
          const capped = Number(last.attempts_in_window) >= MAX_ATTEMPTS_PER_WINDOW;
          return res.status(429).json({
            error: capped
              ? `You said you are OK a moment ago, so this was not sent, and you have sent several alerts in the last few minutes. Give it a moment before the next one. ${CALL_911}`
              : `You said you are OK a moment ago, so this was not sent. You can send a new alert in ${secsLeft} second${secsLeft === 1 ? '' : 's'}. ${CALL_911}`,
            withdrawn: true,
          });
        }

        // The floor's one exemption (see isLocationFollowUp).
        const locationFollowUp = isLocationFollowUp(coords, last, ageMs);
        if (locationFollowUp) {
          updateKind = 'location';
          updateAgeMs = ageMs;
          if (!original) original = last;
        }

        // Only while it can still be mailed, so a server that stopped halfway does not hold the
        // next press back.
        if (stillSending(last) && !locationFollowUp) {
          await client.query('ROLLBACK');
          return res.status(429).json({
            error: `An alert is already going out. Give it a moment before trying again. ${CALL_911}`,
            sending: true,
          });
        }

        if (delivered && ageMs < ALERT_COOLDOWN_MS && !withdrawn) {
          const sentAgo = agoPhrase(ageMs);
          const reached = `${last.contacts_alerted} contact${last.contacts_alerted === 1 ? '' : 's'}`;

          // The first alert went out but could not say where, so its follow-up is let through.
          if (ageMs < ALERT_FLOOR_MS && !locationFollowUp) {
            await client.query('ROLLBACK');
            return res.status(429).json({
              error: `Your alert went out to ${reached} ${sentAgo}. Hang on a moment before sending another. ${CALL_911}`,
              alreadySent: true,
              contactsAlerted: last.contacts_alerted,
            });
          }

          const escalating = isEscalation(coords, last);
          if (!escalating || Number(last.delivered_in_window) >= MAX_ESCALATIONS) {
            await client.query('ROLLBACK');
            const minsLeft = Math.max(1, Math.ceil((ALERT_COOLDOWN_MS - ageMs) / 60000));
            return res.status(429).json({
              error: escalating
                ? `Your alert went out to ${reached} ${sentAgo}, and you have sent several updates already. You can send another in ${minsLeft} minute${minsLeft > 1 ? 's' : ''}. ${CALL_911}`
                : `Your alert already went out to ${reached} ${sentAgo}. You can send another in ${minsLeft} minute${minsLeft > 1 ? 's' : ''}, or straight away if you move somewhere new. ${CALL_911}`,
              alreadySent: true,
              contactsAlerted: last.contacts_alerted,
            });
          }
          // Escalation allowed: fall through and send the updated location.
          updateKind = escalationKind(last);
          updateAgeMs = ageMs;
        }

        // The escalation cap counts only DELIVERED alerts, so it does not bite there.
        if (Number(last.attempts_in_window) >= MAX_ATTEMPTS_PER_WINDOW) {
          await client.query('ROLLBACK');
          return res.status(429).json({
            error: `You have sent several alerts in the last few minutes. Give it a moment before the next one. ${CALL_911}`,
          });
        }
      }

      // A contact removed since is not sent the location.
      contacts = original
        ? await client.query(
          `SELECT * FROM trusted_contacts
            WHERE user_id = $1 AND COALESCE(email_set_at, created_at) <= $2
            ORDER BY created_at ASC`,
          [req.user.id, original.created_at]
        )
        : await client.query(
          'SELECT * FROM trusted_contacts WHERE user_id = $1 ORDER BY created_at ASC',
          [req.user.id]
        );
      if (contacts.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: original
            ? `None of the contacts your first alert went to are still on your list, so this location was not sent. ${CALL_911}`
            : `You have no trusted contacts set up, so there is nobody to alert. ${CALL_911}`,
        });
      }

      if (!contacts.rows.some((c) => isMailableAddress(c.contact_email))) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `None of your trusted contacts have an email address that can receive mail, so the alert cannot reach anyone. Add an email to a contact under You, then SOS and safety. ${CALL_911}`,
          unreachableContacts: true,
        });
      }

      const user = await client.query('SELECT name FROM users WHERE id = $1', [req.user.id]);
      userName = user.rows[0]?.name || 'A Flock user';

      // On the row, unconfirmed, from the start, so a restart does not forget who may hold the
      // alarm.
      const mailing = contacts.rows
        .filter((c) => isMailableAddress(c.contact_email))
        .map((c) => contactOnRow(c, false));
      const claim = await client.query(
        // clock_timestamp(): NOW() is when the transaction began, before the wait for the lock.
        `INSERT INTO emergency_alerts (user_id, latitude, longitude, contacts_alerted, flock_recipient_ids, contact_recipients, created_at)
         VALUES ($1, $2, $3, 0, '{}'::int[], $4::jsonb, clock_timestamp() AT TIME ZONE 'UTC') RETURNING id`,
        [req.user.id, coords?.lat ?? null, coords?.lng ?? null, JSON.stringify(mailing)]
      );
      alertId = claim.rows[0].id;

      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    const tz = timezone || 'UTC';
    let time;
    try {
      time = new Date().toLocaleString('en-US', { timeZone: tz, timeZoneName: 'short' });
    } catch {
      time = `${new Date().toLocaleString('en-US', { timeZone: 'UTC' })} UTC`;
    }

    const safeName = escapeHtml(userName);

    // The slot is claimed; now send and record what ACTUALLY happened.
    const alerts = [];
    let emailsSent = 0;

    // All at once, so a slow or failed send holds nobody else back.
    const withEmail = contacts.rows.filter((c) => isMailableAddress(c.contact_email));

    // coords is already numeric and in range, so nothing user-controlled reaches this HTML.
    const coarse = fixMetres !== null && fixMetres > COARSE_FIX_METRES;
    const accuracyLine = fixMetres === null
      ? ''
      : (coarse
        ? `<p style="color:#b45309;font-size:13px;margin:8px 0 0">This position is approximate. The phone put it within ${accuracyPhrase(fixMetres)}, so treat it as the area to search rather than the spot.</p>`
        : `<p style="color:#6b7280;font-size:13px;margin:4px 0 0">Accurate to ${accuracyPhrase(fixMetres)}.</p>`);
    const locationBlock = coords
      ? `<p style="margin:12px 0"><a href="https://maps.google.com/?q=${coords.lat},${coords.lng}" style="display:inline-block;padding:12px 24px;background:#dc2626;color:white;text-decoration:none;border-radius:8px;font-weight:bold">${coarse ? 'View Area on Map' : 'View Location on Map'}</a></p>
         <p style="color:#6b7280;font-size:13px">Coordinates: ${coords.lat.toFixed(6)}, ${coords.lng.toFixed(6)}</p>
         ${accuracyLine}`
      : '<p style="color:#6b7280">Location was not available.</p>';

    // The count is settled before the fan-out starts, so it costs nothing to say.
    const updateLine = updateKind
      ? `<p style="font-size:14px;color:#b45309;margin:0 0 10px"><strong>This is an update to the alert sent ${agoPhrase(updateAgeMs)}.</strong> ${updateKind === 'moved' ? 'Their location has changed; the map below is the newest position.' : 'Their location is now available; the first alert had none.'}</p>`
      : '';
    const mailboxes = new Set(withEmail.map((c) => addressKey(c.contact_email))).size;
    const alsoLine = mailboxes > 1
      ? `<p style="color:#6b7280;font-size:13px">You are one of ${mailboxes} people ${safeName} asked us to alert.</p>`
      : `<p style="color:#6b7280;font-size:13px">You are the only contact ${safeName} asked us to alert.</p>`;

    const htmlBody = `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:20px">
        <div style="background:#fee2e2;border-radius:12px;padding:20px;text-align:center;margin-bottom:20px">
          <h1 style="color:#dc2626;margin:0 0 8px;font-size:24px">Emergency Alert</h1>
          <p style="color:#991b1b;margin:0;font-size:16px"><strong>${safeName}</strong> needs help</p>
        </div>
        <p style="font-size:15px;color:#1e293b">${safeName} has triggered an emergency alert on the <strong>Flock</strong> app and may need your assistance.</p>
        ${updateLine}
        ${locationBlock}
        ${alsoLine}
        <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
        <p style="color:#6b7280;font-size:12px">Alert sent at ${time}</p>
        <p style="color:#9ca3af;font-size:11px">This is an automated safety alert from the Flock app. If this is an emergency, call your local emergency number. Replying to this message does not reach ${safeName}.</p>
      </div>`;

    for (const c of contacts.rows) {
      if (!isMailableAddress(c.contact_email)) {
        // Which contact and why, because the person reading this is the one who can fix it.
        alerts.push({
          contactName: c.contact_name,
          email: c.contact_email || null,
          sent: false,
          reason: c.contact_email ? 'that address cannot receive mail' : 'no email',
        });
      }
    }

    const unconfirmed = [];
    // Two contacts can share one address. It gets one email, and how it went stands for both.
    const mailed = new Map();
    const mailOnce = (c) => {
      const key = addressKey(c.contact_email);
      if (!mailed.has(key)) {
        mailed.set(key, sendAlertEmail(
          c.contact_email,
          `🚨 ${updateKind ? 'Update: ' : ''}Emergency Alert from ${safeSubjectText(userName)}`,
          htmlBody,
          // The one send in Flock that the do-not-mail list does not get a vote on.
          { category: EMERGENCY_CATEGORY }
        ));
      }
      return mailed.get(key);
    };
    const settled = await Promise.allSettled(withEmail.map(mailOnce));
    // Whether or not they are still on the list by then (migration 063).
    const recipients = [];
    settled.forEach((outcome, i) => {
      const c = withEmail[i];
      const result = outcome.status === 'fulfilled' ? outcome.value : null;
      const sent = result?.sent === true;
      // No answer is not a no: the provider may have taken the email and lost its reply.
      const unsure = !sent && !(result?.refused || result?.skipped);
      if (outcome.status === 'rejected') {
        console.error('[Safety] Alert email threw for', maskAddress(c.contact_email), outcome.reason?.message);
      }
      alerts.push({
        contactName: c.contact_name, email: c.contact_email, sent, ...(unsure ? { unconfirmed: true } : {}),
      });
      if (sent) emailsSent++;
      if (unsure) unconfirmed.push(c.contact_name);
      if (sent || unsure) recipients.push(contactOnRow(c, sent));
    });

    // Record what actually happened on the row we already claimed.
    if (emailsSent > 0) {
      const recordCount = () => pool.query(
        'UPDATE emergency_alerts SET contacts_alerted = $1, contact_recipients = $3::jsonb WHERE id = $2',
        [emailsSent, alertId, JSON.stringify(recipients)]
      );
      await recordCount().catch(() => recordCount()).catch((e) => console.error(
        `[Safety] alert ${alertId} was DELIVERED to ${emailsSent} contact(s) but the count could not be recorded: ${e.message}. The cooldown for this user is not armed.`
      ));
    } else {
      // Somebody told their SOS failed must be able to try again.
      await pool.query(
        `UPDATE emergency_alerts
         SET created_at = NOW() - ($1::int || ' milliseconds')::interval,
             contact_recipients = $3::jsonb
         WHERE id = $2`,
        [ALERT_FLOOR_MS + 1000, alertId, JSON.stringify(recipients)]
      ).catch((e) => console.error('[Safety] Failed to release alert claim:', e.message));
    }

    // Best effort; the live audience is the fallback.
    const flockLeg = {
      fixMetres,
      audienceIds: original && Array.isArray(original.flock_recipient_ids) ? original.flock_recipient_ids : null,
    };
    alertFlockMembers(req.app.get('io'), req.user, coords, emailsSent, alertId, flockLeg)
      .then((leg) => recordFlockRecipients(alertId, leg))
      .catch((err) => console.error(
        `[Safety] SOS from user ${req.user.id}: the flock leg failed (${err.message}). `
        + 'The trusted-contact emails are unaffected.'
      ));

    if (emailsSent === 0) {
      // Nobody is known to have been reached — say so loudly, and the retry path is open now.
      return res.status(502).json({
        success: false,
        error: unconfirmed.length > 0
          ? `We cannot tell whether your alert reached ${nameList(unconfirmed)}. ${CALL_911} You can try again right away.`
          : `Your alert could not be delivered to any contact. ${CALL_911} You can try again right away.`,
        canRetry: true,
        // The app's "I'm OK" control reads these two.
        contactsAlerted: 0,
        contactsUnconfirmed: unconfirmed.length,
        alertId,
        alerts,
      });
    }

    // The app shows this as it stands, so it says who was and was not reached.
    const notReached = contacts.rows.length - emailsSent - unconfirmed.length;
    const parts = [`${namePhrase(alerts.filter((a) => a.sent).map((a) => a.contactName))} been told`];
    if (unconfirmed.length > 0) parts.push(`We could not confirm it reached ${nameList(unconfirmed)}`);
    if (notReached > 0) parts.push(`${notReached} contact${notReached > 1 ? 's' : ''} could not be reached`);

    res.json({
      success: true,
      message: parts.join('. '),
      contactsAlerted: emailsSent,
      // So the location sent later names this alert, and is refused after "I'm OK".
      alertId,
      alerts,
    });

  } catch (err) {
    // The outcome is unknown, so it names 911 and says to try again.
    console.error('[Safety] Alert error:', err);
    res.status(500).json({
      error: `Something went wrong on our end and we cannot tell whether your alert went out. ${CALL_911} Try again in a moment.`,
      canRetry: true,
    });
  }
});

const CANCEL_WINDOW_MS = 6 * 60 * 60 * 1000;
const MAX_CANCELS_PER_WINDOW = 3;
const CANCEL_METER_WINDOW_MS = 15 * 60 * 1000;
const CANCEL_METER_MAX_KEYS = 5000;
// So attempts are counted separately and never refunded.
const MAX_CANCEL_ATTEMPTS_PER_WINDOW = 12;
const cancelWrites = new Map(); // userId -> { count, attempts, resetAt }

// Check-then-charge, and charged BEFORE the sends rather than after.
function allowCancel(userId, now = Date.now()) {
  if (cancelWrites.size > CANCEL_METER_MAX_KEYS) {
    for (const [k, v] of cancelWrites) if (now >= v.resetAt) cancelWrites.delete(k);
    while (cancelWrites.size > CANCEL_METER_MAX_KEYS) {
      cancelWrites.delete(cancelWrites.keys().next().value);
    }
  }
  let entry = cancelWrites.get(userId);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, attempts: 0, resetAt: now + CANCEL_METER_WINDOW_MS };
    cancelWrites.set(userId, entry);
  }
  if (entry.count >= MAX_CANCELS_PER_WINDOW) return false;
  // Never given back, so a stand-down whose sends always fail is not free forever.
  if ((entry.attempts || 0) >= MAX_CANCEL_ATTEMPTS_PER_WINDOW) return false;
  entry.count += 1;
  entry.attempts = (entry.attempts || 0) + 1;
  return true;
}

// Reached: an email accepted or perhaps accepted, or the flock push addressed anybody. On emails
// alone, a mail outage would leave the alarm on flockmates' phones.
function reachedAnybody(row) {
  return (Number(row.contacts_alerted) || 0) > 0
    || (Array.isArray(row.contact_recipients) && row.contact_recipients.length > 0)
    || (Array.isArray(row.flock_recipient_ids) && row.flock_recipient_ids.length > 0);
}

const addressKey = (email) => String(email).trim().toLowerCase();

function giveBackCancel(userId) {
  const entry = cancelWrites.get(userId);
  if (entry && entry.count > 0) entry.count -= 1;
}

const STAND_DOWN_COLUMNS = `id, created_at, withdrawn_at, contacts_alerted, flock_recipient_ids, contact_recipients,
                EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE 'UTC') - created_at)) * 1000 AS age_ms,
                FLOOR(EXTRACT(EPOCH FROM (withdrawn_at AT TIME ZONE 'UTC')) * 1000)::bigint AS withdrawn_ms`;

// One all-clear each, however many alerts reached them. A row from before the snapshot (NULL,
// migration 064) falls back to the live audience and the contacts of that time (`legacyCutoff`).
function standDownCoverage(found, marked = []) {
  const fresh = new Map((marked || []).map((r) => [Number(r.id), r]));
  const rows = (found || []).map((was) => ({ was, now: fresh.get(Number(was.id)) || was }));
  const reached = rows.filter(({ now }) => reachedAnybody(now));
  let covered = reached.filter(({ was }) => was.withdrawn_at == null);
  if (covered.length === 0) {
    const stamp = ({ was }) => (was.withdrawn_at == null ? NaN : new Date(was.withdrawn_at).getTime());
    const latest = Math.max(...reached.map(stamp).filter(Number.isFinite));
    covered = Number.isFinite(latest) ? reached.filter((r) => stamp(r) === latest) : reached;
  }

  let flockIds = [];
  for (const { now } of covered) {
    // NULL is a row from before migration 064; an array, even an empty one, is who was told.
    const snapshot = Array.isArray(now.flock_recipient_ids) ? now.flock_recipient_ids : null;
    if (snapshot === null) { flockIds = null; break; }
    for (const id of snapshot) {
      const n = Number(id);
      if (Number.isInteger(n) && n > 0 && !flockIds.includes(n)) flockIds.push(n);
    }
  }

  const contacts = [];
  // Named by an "I'm OK" that was itself repeated, and told by the first one already.
  const alreadyTold = new Map();
  const seen = new Map();
  const add = (c) => {
    if (!c || !isMailableAddress(c.email)) return;
    const key = addressKey(c.email);
    const known = seen.get(key);
    if (known) {
      // One confirmed alarm is enough to speak of it as received.
      if (c.unconfirmed !== true) delete known.unconfirmed;
      return;
    }
    const contact = { contact_name: String(c.name || 'Your contact').slice(0, 100), contact_email: c.email };
    if (c.unconfirmed === true) contact.unconfirmed = true;
    seen.set(key, contact);
    contacts.push(contact);
  };
  let legacyCutoff = null;
  for (const { was, now } of covered) {
    // An empty list means no contact got the alarm, so nobody gets an all-clear.
    if (!Array.isArray(now.contact_recipients)) {
      if (legacyCutoff === null) legacyCutoff = now.created_at;
      continue;
    }
    now.contact_recipients.forEach((c) => {
      if (was.withdrawn_at != null && c && c.told === true) alreadyTold.set(addressKey(c.email), c.name);
      else add(c);
    });
  }
  // Anybody an earlier "I'm OK" missed still holds that alarm.
  const owed = reached.filter(({ was }) => was.withdrawn_at != null).map(({ now }) => ({
    id: now.id, contacts: (now.contact_recipients || []).filter((c) => c && c.told !== true),
  })).filter((row) => row.contacts.length > 0);
  owed.forEach((row) => row.contacts.forEach(add));

  const oldest = covered.length > 0 ? covered[covered.length - 1].now.created_at : null;
  // Read as epoch milliseconds: the column is naive and the driver would read it in this process's
  // zone. A repeat gives the first stand-down's time.
  const stamps = covered.map(({ now }) => Number(now.withdrawn_ms)).filter((n) => Number.isFinite(n) && n > 0);
  const stoodDownAt = stamps.length > 0 ? Math.max(...stamps) : null;
  const ids = [...new Set([...covered.map(({ now }) => Number(now.id)), ...owed.map((row) => Number(row.id))])];
  return {
    alerts: covered.length, flockIds, contacts, alreadyTold: [...alreadyTold.values()], legacyCutoff, oldestAt: oldest, stoodDownAt, ids,
  };
}

router.post('/alert/cancel', authenticateAllowBanned, async (req, res) => {
  let counted = false;
  try {
    const { timezone } = req.body || {};

    // The /alert claim's lock, so a follow-up is either covered here or refused after. Written
    // before any all-clear goes out and kept if they fail: it is the person's word.
    const client = await pool.connect();
    let found;
    let marked = [];
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('safety:' || $1::text))", [String(req.user.id)]);
      // So a flock leg still writing who it rang finishes first.
      found = await client.query(
        `SELECT ${STAND_DOWN_COLUMNS}
           FROM emergency_alerts
          WHERE user_id = $1
            AND created_at > (NOW() AT TIME ZONE 'UTC') - ($2::int || ' milliseconds')::interval
          ORDER BY created_at DESC
          FOR UPDATE`,
        [req.user.id, CANCEL_WINDOW_MS]
      );
      const reached = found.rows.some(reachedAnybody);
      if (reached && !allowCancel(req.user.id)) {
        await client.query('ROLLBACK');
        return res.status(429).json({
          error: 'You have already told your contacts you are OK a few times just now. Give it a few minutes.',
        });
      }
      counted = reached;

      // Marked too, since its push may still be on its way. Only withdrawn_at: the cooldown reads
      // the other columns, and this must never block the next SOS.
      const ids = found.rows.map((r) => Number(r.id)).filter((id) => Number.isInteger(id) && id > 0);
      if (ids.length > 0) {
        const withdrawn = await client.query(
          `UPDATE emergency_alerts
              SET withdrawn_at = statement_timestamp()
            WHERE user_id = $1 AND id = ANY($2::int[]) AND withdrawn_at IS NULL
          RETURNING ${STAND_DOWN_COLUMNS}`,
          [req.user.id, ids]
        );
        marked = withdrawn.rows;
      }
      await client.query('COMMIT');
      if (!reached) {
        return res.status(400).json({
          error: 'You have not sent an alert that reached anyone recently, so there is nothing to stand down.',
          nothingToCancel: true,
        });
      }
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    const cover = standDownCoverage(found.rows, marked);

    // A contact added afterwards never got the alarm.
    const hoursSinceAlert = (Date.now() - new Date(cover.oldestAt).getTime()) / 3600000;
    // Null when an alert predates the snapshot, so the live audience is asked.
    const flockIds = cover.flockIds;
    const flockCount = Array.isArray(flockIds) ? flockIds.length : 0;
    // Or a retry would put "needs help" back after "is OK". pushHelper also drops an alarm that was
    // stood down, for one queued after this.
    pool.query(
      `DELETE FROM push_outbox WHERE data->>'type' = 'safety_alert' AND data->>'fromUserId' = $1`,
      [String(req.user.id)]
    ).catch((outboxErr) => console.error('[Safety] Could not withdraw queued SOS pushes:', outboxErr?.message));
    notifyFlockStandDown(req.app.get('io'), req.user, hoursSinceAlert, flockIds, cover.stoodDownAt).catch((fanErr) => {
      console.error('[Safety] Flock stand-down fan-out failed:', fanErr?.message);
    });

    // The contacts recorded on each row, one removed since included. A row from before migration
    // 063 uses the list as it was then.
    let { contacts: withEmail, ids: coveredIds, alreadyTold } = cover;
    const alertIds = found.rows.map((r) => Number(r.id));
    let now = found;
    // One read that fails is not the end of an all-clear, so this clock ends the wait too.
    const waitEnds = Date.now() + SENDING_MAX_MS;
    while (now.rows.some(stillSending) && Date.now() < waitEnds) {
      await new Promise((resolve) => setTimeout(resolve, SENDING_POLL_MS));
      now = await pool.query(
        `SELECT ${STAND_DOWN_COLUMNS} FROM emergency_alerts WHERE user_id = $1 AND id = ANY($2::int[]) ORDER BY created_at DESC`,
        [req.user.id, alertIds]
      ).catch(() => now);
    }
    if (now !== found) {
      if (!now.rows.some(reachedAnybody)) {
        giveBackCancel(req.user.id);
        return res.status(400).json({
          error: 'Your alert did not reach anyone, so there is nothing to stand down.',
          nothingToCancel: true,
        });
      }
      ({ contacts: withEmail, ids: coveredIds, alreadyTold } = standDownCoverage(found.rows, now.rows));
    }
    if (cover.legacyCutoff !== null) {
      const contacts = await pool.query(
        `SELECT contact_name, contact_email
           FROM trusted_contacts
          WHERE user_id = $1 AND COALESCE(email_set_at, created_at) <= $2
          ORDER BY created_at ASC`,
        [req.user.id, cover.legacyCutoff]
      );
      const named = new Set(withEmail.map((c) => addressKey(c.contact_email)));
      for (const c of contacts.rows) {
        if (!isMailableAddress(c.contact_email)) continue;
        const key = addressKey(c.contact_email);
        if (named.has(key)) continue;
        named.add(key);
        withEmail.push(c);
      }
    }
    if (withEmail.length === 0 && alreadyTold.length > 0) {
      // The same "I'm OK" sent twice, the first answer having been lost on the way to the phone.
      giveBackCancel(req.user.id);
      return res.json({
        success: true,
        message: `${namePhrase(alreadyTold)} been told you are OK`,
        contactsToldCount: alreadyTold.length,
        contactsMissed: 0,
        flockStoodDown: flockCount > 0,
      });
    }
    if (withEmail.length === 0) {
      // The flock leg above has already gone out.
      if (flockCount > 0) {
        return res.json({
          success: true,
          message: 'The people on your plan have been told you are OK. None of your contacts could be reached here, so call them.',
          contactsToldCount: 0,
          flockStoodDown: true,
        });
      }
      return res.status(400).json({
        error: 'None of the contacts who received that alert are still on your list with a working email, so we cannot reach them here. Call them.',
        unreachableContacts: true,
      });
    }

    const user = await pool.query('SELECT name FROM users WHERE id = $1', [req.user.id]);
    const userName = user.rows[0]?.name || 'A Flock user';
    const safeName = escapeHtml(userName);
    const tz = timezone || 'UTC';
    let time;
    try { time = new Date().toLocaleString('en-US', { timeZone: tz, timeZoneName: 'short' }); }
    catch { time = `${new Date().toLocaleString('en-US', { timeZone: 'UTC' })} UTC`; }

    const htmlBody = (unconfirmed) => `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:20px">
        <div style="background:#dcfce7;border-radius:12px;padding:20px;text-align:center;margin-bottom:20px">
          <h1 style="color:#15803d;margin:0 0 8px;font-size:24px">All Clear</h1>
          <p style="color:#166534;margin:0;font-size:16px"><strong>${safeName}</strong> says they are OK</p>
        </div>
        <p style="font-size:15px;color:#1e293b">${unconfirmed
    ? `${safeName} sent an emergency alert earlier, and we could not confirm that it reached you. They have withdrawn it and say they are safe.`
    : `${safeName} has withdrawn the emergency alert you were sent earlier and says they are safe.`} Nothing further is needed, unless you have an alert sent after ${time}.</p>
        <p style="font-size:15px;color:#1e293b">This came from ${safeName}'s own phone, not from us. If you are not satisfied that they are safe, contact them directly.</p>
        <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
        <p style="color:#6b7280;font-size:12px">Stood down at ${time}</p>
        <p style="color:#9ca3af;font-size:11px">This is an automated safety message from the Flock app. Replying to this message does not reach ${safeName}.</p>
      </div>`;

    // An all-clear that lands on a live alarm is worse than none.
    const noNewerAlarm = async () => (await pool.query(
      'SELECT 1 FROM emergency_alerts WHERE user_id = $1 AND id > $2 LIMIT 1',
      [req.user.id, Math.max(...alertIds)]
    )).rows.length === 0;

    // The do-not-mail list does not stop this: a trusted contact never subscribed to anything.
    const settled = await Promise.allSettled(
      withEmail.map((c) => sendAlertEmail(
        c.contact_email,
        `${safeSubjectText(userName)} is OK`,
        htmlBody(c.unconfirmed === true),
        { category: EMERGENCY_CATEGORY, stillWanted: noNewerAlarm }
      ))
    );

    const told = [];
    const missed = [];
    const toldKeys = [];
    settled.forEach((outcome, i) => {
      const c = withEmail[i];
      if (outcome.status === 'rejected') {
        console.error('[Safety] Stand-down email threw for', maskAddress(c.contact_email), outcome.reason?.message);
      }
      if (outcome.status === 'fulfilled' && outcome.value?.sent === true) {
        told.push(c.contact_name);
        toldKeys.push(addressKey(c.contact_email));
      } else {
        missed.push(c.contact_name);
      }
    });
    // Who has been told goes on the rows, so anybody this did not reach is owed it by the next one.
    await pool.query(
      `UPDATE emergency_alerts
          SET contact_recipients = (
                SELECT jsonb_agg(c || jsonb_build_object('told',
                         COALESCE((c->>'told')::boolean, FALSE) OR LOWER(TRIM(c->>'email')) = ANY($3::text[])))
                  FROM jsonb_array_elements(contact_recipients) c)
        WHERE user_id = $1 AND id = ANY($2::int[]) AND contact_recipients <> '[]'::jsonb`,
      [req.user.id, coveredIds, toldKeys]
    ).catch((e) => console.error('[Safety] Could not record who was told:', e.message));

    // Best-effort and never awaited by the response.
    if (told.length === 0) {
      // An attempt that reached nobody has not withdrawn anything.
      giveBackCancel(req.user.id);
      return res.status(502).json({
        success: false,
        error: flockCount > 0
          ? 'The people on your plan have been told you are OK, but we could not tell any of your contacts. They still have your alert. Call them.'
          : 'We could not tell any of your contacts that you are OK. They still have your alert. Call them.',
        canRetry: true,
        flockStoodDown: flockCount > 0,
      });
    }

    const parts = [`${namePhrase(told)} been told you are OK`];
    if (missed.length > 0) parts.push(`We could not confirm it reached ${nameList(missed)}, so call them`);

    res.json({
      success: true,
      message: parts.join('. '),
      contactsToldCount: told.length,
      // The app keeps "I'm OK" on screen for these, and the next press goes to them alone.
      contactsMissed: missed.length,
      flockStoodDown: flockCount > 0,
    });

    return undefined;
  } catch (err) {
    console.error('[Safety] Alert cancel error:', err);
    // Ours to fail, so not one of the person's tries.
    if (counted) giveBackCancel(req.user.id);
    res.status(500).json({
      error: 'Something went wrong and we could not tell your contacts you are OK. They still have your alert. Try again, or call them.',
      canRetry: true,
    });
  }
});

// 10 minutes between sends. SOS has its own route and no such limit.
const shareCooldowns = new Map();
const SHARE_COOLDOWN_MS = 10 * 60 * 1000;
const SHARE_COOLDOWN_MAX = 5000;
router.post('/share-location', authenticate, async (req, res) => {
  // Puts the ten-minute wait back as it was. A share that sent nothing must not start one.
  let giveBackWait = () => {};
  try {
    const { latitude, longitude, timezone } = req.body;
    // Without a location there is nothing to share. 0 is a real coordinate.
    const coords = readCoords(latitude, longitude);
    if (!coords) {
      return res.status(400).json({ error: 'Location required' });
    }

    const now = Date.now();
    const last = shareCooldowns.get(req.user.id) || 0;
    if (now - last < SHARE_COOLDOWN_MS) {
      return res.status(429).json({ error: 'You shared your location a moment ago. Give it a few minutes.' });
    }
    shareCooldowns.set(req.user.id, now);
    giveBackWait = () => shareCooldowns.set(req.user.id, last);
    // Expired first, then the oldest.
    if (shareCooldowns.size > SHARE_COOLDOWN_MAX) {
      for (const [k, ts] of shareCooldowns) {
        if (now - ts >= SHARE_COOLDOWN_MS) shareCooldowns.delete(k);
      }
      while (shareCooldowns.size > SHARE_COOLDOWN_MAX) {
        shareCooldowns.delete(shareCooldowns.keys().next().value);
      }
    }

    const contacts = await pool.query(
      'SELECT * FROM trusted_contacts WHERE user_id = $1 ORDER BY created_at ASC LIMIT 5',
      [req.user.id]
    );
    if (contacts.rows.length === 0) {
      giveBackWait();
      return res.status(400).json({ error: 'No trusted contacts set up' });
    }
    if (!contacts.rows.some((c) => isMailableAddress(c.contact_email))) {
      giveBackWait();
      return res.status(400).json({
        error: 'None of your trusted contacts have an email address that can receive mail, so there is nowhere to send this. Add an email to a contact under You, then SOS and safety.',
        unreachableContacts: true,
      });
    }

    const user = await pool.query('SELECT name FROM users WHERE id = $1', [req.user.id]);
    const userName = user.rows[0]?.name || 'A Flock user';
    const safeName = escapeHtml(userName);
    const tz = timezone || 'UTC';
    let time;
    try { time = new Date().toLocaleString('en-US', { timeZone: tz, timeZoneName: 'short' }); }
    catch { time = `${new Date().toLocaleString('en-US', { timeZone: 'UTC' })} UTC`; }

    // One body each, because each has its own stop link. The footer says who added them, which
    // nothing else tells them, and that an SOS is not stopped by it.
    const shareBody = (stopUrl) => {
      const stop = stopUrl
        ? `<a href="${escapeHtml(stopUrl)}" style="color:#6b7280">Stop location emails to this address</a>.`
        : 'Reply to this message and we will stop location emails to this address.';
      return `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:20px">
        <div style="background:#e0f2fe;border-radius:12px;padding:20px;text-align:center;margin-bottom:20px">
          <h1 style="color:#0369a1;margin:0 0 8px;font-size:22px">Location Shared</h1>
          <p style="color:#0c4a6e;margin:0;font-size:15px"><strong>${safeName}</strong> shared their location</p>
        </div>
        <p style="font-size:15px;color:#1e293b">${safeName} wants you to know where they are right now.</p>
        <p style="margin:12px 0"><a href="https://maps.google.com/?q=${coords.lat},${coords.lng}" style="display:inline-block;padding:12px 24px;background:#0369a1;color:white;text-decoration:none;border-radius:8px;font-weight:bold">View Location on Map</a></p>
        <p style="color:#6b7280;font-size:13px">Coordinates: ${coords.lat.toFixed(6)}, ${coords.lng.toFixed(6)}</p>
        <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
        <p style="color:#6b7280;font-size:12px">Shared at ${time}</p>
        <p style="color:#9ca3af;font-size:11px">${safeName} added you as a trusted contact on Flock, so Flock emails you when they share their location. This is an automated message from the Flock app. Replying to it does not reach ${safeName}.</p>
        <p style="color:#9ca3af;font-size:11px">${stop} SOS alerts from ${safeName} still reach you.</p>
      </div>`;
    };

    let emailsSent = 0;
    let emailsSkipped = 0;
    // Refused because this person asked for these to stop, not a failure.
    let emailsStopped = 0;

    // async, so a throw while building one link rejects one send.
    const withEmail = contacts.rows.filter((c) => isMailableAddress(c.contact_email));
    emailsSkipped = contacts.rows.length - withEmail.length;
    const subject = `📍 ${safeSubjectText(userName)} shared their location with you`;
    const settled = await Promise.allSettled(
      withEmail.map(async (c) => {
        const stopUrl = emailService.locationShareStopUrl(c.contact_email);
        return sendShareEmail(c.contact_email, subject, shareBody(stopUrl), stopUrl);
      })
    );
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled' && outcome.value?.sent) emailsSent++;
      else if (outcome.status === 'fulfilled' && outcome.value?.suppressed) emailsStopped++;
      else if (outcome.status === 'rejected') console.error('[Safety] Share email threw:', outcome.reason?.message);
    }

    if (emailsSent === 0 && withEmail.length > 0 && emailsStopped === withEmail.length) {
      giveBackWait();
      return res.status(409).json({
        success: false,
        error: "None of your trusted contacts get location emails from Flock right now. Add another contact, or send them your location yourself.",
        canRetry: false,
      });
    }
    if (emailsSent === 0) {
      giveBackWait();
      return res.status(502).json({
        success: false,
        error: 'Your location could not be sent to any contact. Try again in a moment.',
        canRetry: true,
      });
    }

    const parts = [`Location shared with ${emailsSent} contact${emailsSent > 1 ? 's' : ''}`];
    const emailsFailed = withEmail.length - emailsSent;
    if (emailsFailed > 0) parts.push(`${emailsFailed} contact${emailsFailed > 1 ? 's' : ''} could not be reached`);
    if (emailsSkipped > 0) parts.push(`${emailsSkipped} skipped (no usable email address)`);

    res.json({
      success: true,
      message: parts.join(', '),
      contactsShared: emailsSent,
      notReached: emailsFailed + emailsSkipped,
    });
  } catch (err) {
    console.error('[Safety] Share location error:', err);
    giveBackWait();
    res.status(500).json({ error: "Your location was not sent, because something went wrong on our end. Try again in a moment." });
  }
});

module.exports = router;
// Exposed for __tests__/safetySecurity.test.js and __tests__/safetyFlow.test.js.
module.exports.__test = {
  alertFlockMembers,
  notifyFlockStandDown,
  SOS_FLOCK_WINDOW_HOURS,
  readCoords,
  EMAIL_RE,
  MAX_TRUSTED_CONTACTS,
  readContactFields,
  // A limit wider than its column would be a 500.
  FIELD_LIMITS,
  phoneError,
  escapeHtml,
  safeSubjectText,
  metresBetween,
  isEscalation,
  escalationKind,
  isLocationFollowUp,
  SOS_STAND_DOWN_SNAPSHOT_SQL,
  reachedAnybody,
  standDownCoverage,
  namePhrase,
  readAccuracy,
  accuracyPhrase,
  COARSE_FIX_METRES,
  CANCEL_WINDOW_MS,
  MAX_CANCELS_PER_WINDOW,
  MAX_CANCEL_ATTEMPTS_PER_WINDOW,
  resetCancels: () => cancelWrites.clear(),
  ALERT_COOLDOWN_MS,
  ALERT_FLOOR_MS,
  LOCATION_FOLLOWUP_WINDOW_MS,
  STOOD_DOWN_CHASE_HOLD_MS,
  standDownHoldMs,
  MAX_ESCALATIONS,
  MAX_ATTEMPTS_PER_WINDOW,
  ESCALATION_METERS,
  MAX_CONTACT_WRITES_PER_HOUR,
  resetContactWrites: () => contactWrites.clear(),
};
