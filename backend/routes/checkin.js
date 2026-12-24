const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../config/database');
const { authenticate, TOKEN_ALGORITHMS, issuedTokenVersion, currentTokenVersion } = require('../middleware/auth');
const { validPlaceId, isKnownVenue } = require('../utils/places');
const { createUserBudget } = require('../utils/probeBudget');

const router = express.Router();

// The known-venue lookup (utils/places.js) answers 404 when the database fails and caches for five
// minutes.

// A tag's URL carries an HMAC of the place id, never logged. Known limit: it has no time or device
// in it, so whoever has seen one can use it from anywhere. 'nfc' means "was probably there", never
// proof. A tag that computes a code per tap (NTAG 424 DNA) would fix it.

// Shorter reads as unset: no tap verifies and no tag is minted. Logged once per process, or it
// would only look like broken tags.
const MIN_TAG_SECRET_LENGTH = 32;

const announced = new Set();
function announceOnce(key, message) {
  if (announced.has(key)) return;
  announced.add(key);
  console.error(message);
}

// For the verifier and the minter both.
function tagSecret() {
  const raw = process.env.NFC_TAG_SECRET;
  if (typeof raw !== 'string') return null;
  const length = raw.trim().length;
  if (!length) return null;
  if (length < MIN_TAG_SECRET_LENGTH) {
    announceOnce(
      `short-secret:${length}`,
      `[Checkin] NFC_TAG_SECRET is ${length} characters. Every tag shows its place id and a MAC of it in public, `
      + `so a secret under ${MIN_TAG_SECRET_LENGTH} characters can be worked out offline, and with it anyone can `
      + `sign a verified tap at any venue. It is treated as UNSET: every tap is recorded as nfc_unverified and no `
      + `tag can be minted. Set a long random value (openssl rand -hex 32) and re-cut every tag, since tags cut `
      + `under the old value will not verify.`
    );
    return null;
  }
  return raw;
}

function nfcSigValid(placeId, sig) {
  const secret = tagSecret();
  if (!secret || !sig || typeof sig !== 'string') return false;
  const expected = crypto.createHmac('sha256', secret).update(String(placeId)).digest('hex').slice(0, 32);
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    // timingSafeEqual throws on a length mismatch.
    return false;
  }
}

// Taps work signed in or not, so a bad token does not refuse one.
async function tryAuth(req) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return null;
    const token = header.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: TOKEN_ALGORITHMS });
    const result = await pool.query(
      'SELECT id, is_banned, token_version FROM users WHERE id = $1',
      [decoded.userId]
    );
    const row = result.rows[0];
    if (!row) return null;

    if (issuedTokenVersion(decoded) !== currentTokenVersion(row)) return null;
    if (row.is_banned) return null;

    return row.id;
  } catch {
    return null;
  }
}

// Attended feeds the reliability score.
async function markFlockAttendance(userId, placeId) {
  if (!userId || !placeId) return;
  try {
    // Attendance lives in its own column, which scoring reads.
    const r = await pool.query(
      `UPDATE flock_members SET attendance = 'attended'
       WHERE user_id = $1
         AND status = 'accepted'
         AND flock_id IN (
           SELECT id FROM flocks
           -- flocks has no venue_data column — referencing it made PostgreSQL
           -- reject the whole UPDATE, so attendance was never recorded
           WHERE venue_id = $2
             AND status NOT IN ('completed', 'cancelled')
             -- Only within the event window: checking in today must not credit attendance for next
             -- week's plan.
             AND event_time IS NOT NULL
             AND (NOW() AT TIME ZONE 'UTC') BETWEEN event_time - INTERVAL '3 hours' AND event_time + INTERVAL '12 hours'
         )`,
      [userId, placeId]
    );
    if (r.rowCount > 0) console.log(`[Checkin] attendance recorded for user ${userId} (${r.rowCount} flock[s])`);
  } catch (err) {
    // Non-fatal — never block the checkin, but the failure must be loud
    console.error('Flock attendance update FAILED:', err.message);
  }
}

// Taps feed public occupancy and the training export, so nobody may repeat one at will.
const TAP_DEDUPE_MS = 30 * 60 * 1000;
const tapCache = new Map(); // "u:<id>|place|nfc|any" or "ip:<addr>|place|..." -> last tap ms

// Where a tap with nobody signed in lands.
const anonRedirect = () => process.env.PUBLIC_WEB_URL || 'https://www.flockcorp.com';

// Any signed-in socket can join `venue:{placeId}`, so this never says who walked in.
function emitVenueCheckin(io, placeId, createdAt) {
  io.to(`venue:${placeId}`).emit('venue_checkin', {
    venue_place_id: placeId,
    created_at: createdAt,
  });
}

// Only 'nfc' proves presence (VERIFIED_PRESENCE_SQL in routes/feedback.js), so a signed tap has its
// own key and an earlier check-in never swallows it.
function tapKey(userId, placeId, ip, signed = false) {
  const who = userId ? `u:${userId}|${placeId}` : `ip:${ip}|${placeId}`;
  return `${who}|${signed ? 'nfc' : 'any'}`;
}

const TAP_CACHE_MAX = 10000;

function tapIsDuplicate(userId, placeId, ip, source) {
  const signed = source === 'nfc';
  const key = tapKey(userId, placeId, ip, signed);
  const now = Date.now();
  const recent = (k) => {
    const last = tapCache.get(k);
    return !!last && now - last < TAP_DEDUPE_MS;
  };
  if (recent(key) || (!signed && recent(tapKey(userId, placeId, ip, true)))) return true;

  // Expired first, then the oldest.
  tapCache.delete(key);
  tapCache.set(key, now);
  if (tapCache.size > TAP_CACHE_MAX) {
    for (const [k, ts] of tapCache) {
      if (now - ts >= TAP_DEDUPE_MS) tapCache.delete(k);
    }
    while (tapCache.size > TAP_CACHE_MAX) {
      tapCache.delete(tapCache.keys().next().value);
    }
  }
  return false;
}

// On the failure path the claim is given back.
function forgetTap(userId, placeId, ip, source) {
  tapCache.delete(tapKey(userId, placeId, ip, source === 'nfc'));
}

// The dedupe is per venue, so this bounds how many different venues one account can check into.
const tapBudget = createUserBudget({ name: 'venue-checkin', hourly: 15, daily: 50 });

// No account to charge, and the dedupe is per venue. Nothing downstream counts these rows.
const ANON_TAPS_PER_HOUR = 60;
const ANON_BUDGET_WINDOW_MS = 60 * 60 * 1000;
const ANON_BUDGET_MAX_IPS = 5000;
const anonTapBudget = new Map(); // ip -> number[] of tap times

function anonTapAllowed(ip) {
  const key = String(ip || 'unknown');
  const now = Date.now();

  const hits = (anonTapBudget.get(key) || []).filter((t) => now - t < ANON_BUDGET_WINDOW_MS);
  anonTapBudget.set(key, hits);
  if (hits.length >= ANON_TAPS_PER_HOUR) return false;

  hits.push(now);
  if (anonTapBudget.size > ANON_BUDGET_MAX_IPS) evictAnonTapBudget(now);
  return true;
}

function evictAnonTapBudget(now) {
  for (const [k, v] of anonTapBudget) {
    if (!v.length || now - v[v.length - 1] >= ANON_BUDGET_WINDOW_MS) anonTapBudget.delete(k);
  }
  if (anonTapBudget.size <= ANON_BUDGET_MAX_IPS) return;
  // Never cleared, which would hand every address a fresh allowance.
  const byConsumption = [...anonTapBudget.entries()].sort((a, b) => a[1].length - b[1].length);
  for (const [k] of byConsumption) {
    if (anonTapBudget.size <= ANON_BUDGET_MAX_IPS) break;
    anonTapBudget.delete(k);
  }
}

// For a tap that failed to write.
function refundAnonTap(ip) {
  const key = String(ip || 'unknown');
  const hits = anonTapBudget.get(key);
  if (hits && hits.length) hits.pop();
}

// The Map stops taps at once; the conditional INSERT stops repeats after a restart.
async function recordTap({ userId, placeId, ip, source, io }) {
  if (tapIsDuplicate(userId, placeId, ip, source)) return { status: 'deduped' };

  const allowed = userId ? tapBudget.allow(userId) : anonTapAllowed(ip);
  if (!allowed) {
    forgetTap(userId, placeId, ip, source); // a refused tap must not burn the window
    return { status: 'rate_limited' };
  }

  let row;
  try {
    if (userId) {
      // Conditional INSERT — one statement, one round trip.
      const q = await pool.query(
        `INSERT INTO venue_checkins (venue_place_id, user_id, checkin_source)
         SELECT $1::text, $2, $3::text
         WHERE NOT EXISTS (
           SELECT 1 FROM venue_checkins
           WHERE venue_place_id = $1::text
             AND user_id = $2
             AND created_at > NOW() - (INTERVAL '1 millisecond' * $4::double precision)
             AND ($3::text <> 'nfc' OR checkin_source = 'nfc')
         )
         RETURNING created_at`,
        [placeId, userId, source, TAP_DEDUPE_MS]
      );
      row = q.rows[0];
      if (!row) return { status: 'deduped' };
    } else {
      const q = await pool.query(
        `INSERT INTO venue_checkins (venue_place_id, user_id, checkin_source)
         VALUES ($1, NULL, $2)
         RETURNING created_at`,
        [placeId, source]
      );
      row = q.rows[0];
    }
    // A write that reports no row is a write we cannot describe.
    if (!row) throw new Error('venue_checkins insert returned no row');
  } catch (insertErr) {
    // A failure must not cost the caller their 30-minute window.
    forgetTap(userId, placeId, ip, source);
    if (!userId) refundAnonTap(ip);
    throw insertErr;
  }

  const checked_in_at = row.created_at;

  // Only for somebody signed in: the count it raises is over user ids (routes/sensors.js).
  if (io && userId) {
    try {
      emitVenueCheckin(io, placeId, checked_in_at);
    } catch (emitErr) {
      console.error('venue_checkin emit failed:', emitErr.message);
    }
  }

  if (userId) markFlockAttendance(userId, placeId).catch(() => {});

  return { status: 'recorded', checked_in_at };
}

// A tap from a phone with nobody signed in must work.
async function handleNfcTap(req, res) {
  res.set('Cache-Control', 'no-store');

  const { placeId } = req.params;
  if (!validPlaceId(placeId)) return res.status(400).json({ error: 'Invalid venue id' });
  if (!(await isKnownVenue(placeId))) return res.status(404).json({ error: 'Unknown venue' });

  const userId = await tryAuth(req);

  // The success screen printed the raw place id (ChIJ...)
  let venueName = null;
  try {
    const named = await pool.query(
      `SELECT COALESCE(
         (SELECT vp.business_name FROM venue_profiles vp
            JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
           WHERE vp.google_place_id = $1 AND vp.verified = true LIMIT 1),
         (SELECT name FROM ml_venues WHERE google_place_id = $1 LIMIT 1)
       ) AS name`,
      [placeId]
    );
    venueName = named.rows[0]?.name || null;
  } catch (err) {
    venueName = null;
  }

  const source = nfcSigValid(placeId, req.query.sig) ? 'nfc' : 'nfc_unverified';
  const result = await recordTap({
    userId,
    placeId,
    ip: req.ip,
    source,
    io: req.app.get('io'),
  });

  if (result.status === 'rate_limited') {
    return res.status(429).json({ error: 'Too many check-ins. Try again later.' });
  }

  // That phone is sitting on this URL, so every answer says where to send it.
  const redirect = userId ? {} : { redirect: anonRedirect() };

  if (result.status === 'deduped') {
    // Not an error: the tap happened.
    return res.json({
      ok: true,
      success: true,
      venue_place_id: placeId,
      venue_name: venueName,
      deduped: true,
      ...redirect,
    });
  }

  return res.json({
    success: true,
    venue_place_id: placeId,
    venue_name: venueName,
    checked_in_at: result.checked_in_at,
    ...redirect,
  });
}

router.post('/:placeId/tap', async (req, res) => {
  try {
    await handleNfcTap(req, res);
  } catch (err) {
    console.error('NFC checkin error:', err);
    res.status(500).json({ error: 'Failed to record checkin' });
  }
});

// Above the GET, or Express answers HEAD with it and records a tap.
router.head('/:placeId', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const { placeId } = req.params;
    if (!validPlaceId(placeId)) return res.sendStatus(400);
    if (!(await isKnownVenue(placeId))) return res.sendStatus(404);
    return res.sendStatus(200);
  } catch (err) {
    console.error('NFC checkin HEAD error:', err);
    res.sendStatus(500);
  }
});

// The URL on the NFC tags.
router.get('/:placeId', async (req, res) => {
  try {
    await handleNfcTap(req, res);
  } catch (err) {
    console.error('NFC checkin error:', err);
    res.status(500).json({ error: 'Failed to record checkin' });
  }
});

router.post('/:placeId', authenticate, async (req, res) => {
  try {
    const { placeId } = req.params;
    if (!validPlaceId(placeId)) return res.status(400).json({ error: 'Invalid venue id' });

    // The client limits itself too, which counts for nothing until this does.
    const result = await recordTap({
      userId: req.user.id,
      placeId,
      ip: req.ip,
      // Never 'nfc', which counts as having been there.
      source: 'manual',
      io: req.app.get('io'),
    });

    if (result.status === 'rate_limited') {
      return res.status(429).json({ error: 'Too many check-ins. Try again later.' });
    }
    if (result.status === 'deduped') {
      return res.json({ success: true, venue_place_id: placeId, deduped: true });
    }

    res.json({
      success: true,
      venue_place_id: placeId,
      checked_in_at: result.checked_in_at,
    });
  } catch (err) {
    console.error('Manual checkin error:', err);
    res.status(500).json({ error: 'Failed to record checkin' });
  }
});

module.exports = router;
// For the admin route that mints a tag URL. Null with no usable secret, so nobody mints a tag that
// would be refused.
module.exports.nfcTagSig = (placeId) => {
  const secret = tagSecret();
  if (!secret) return null;
  return crypto.createHmac('sha256', secret).update(String(placeId)).digest('hex').slice(0, 32);
};

module.exports.__test = {
  tryAuth,
  tapIsDuplicate,
  forgetTap,
  emitVenueCheckin,
  tapCache,
  validPlaceId,
  nfcSigValid,
  tagSecret,
  MIN_TAG_SECRET_LENGTH,
  recordTap,
  markFlockAttendance,
  tapBudget,
  anonTapAllowed,
  anonTapBudget,
  ANON_TAPS_PER_HOUR,
  TAP_DEDUPE_MS,
};

// At boot, where somebody looks after changing a variable. An unset secret stays quiet:
// backend/.env.example documents it.
if (process.env.NODE_ENV === 'production') tagSecret();
