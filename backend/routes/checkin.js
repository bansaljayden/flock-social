const express = require('express');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../config/database');
const { authenticate, TOKEN_ALGORITHMS, issuedTokenVersion, currentTokenVersion } = require('../middleware/auth');
const { validPlaceId, isKnownVenue } = require('../utils/places');
const { createUserBudget } = require('../utils/probeBudget');

const router = express.Router();

// Both rules moved to utils/places.js, which sockets/handlers.js also
// imports — the shape check and the known-venue query used to be copied in both
// files. Two deliberate deltas come with the shared version:
//   - it fails CLOSED, so a database error during the lookup answers 404
//     ("Unknown venue") instead of bubbling out as a 500. For a route whose
//     whole job is deciding whether to trust a tap, refusing is the right
//     answer to "cannot tell";
//   - it caches for five minutes in both directions, so a venue onboarded
//     seconds ago can take up to five minutes to accept taps. That is
//     acceptable here because NFC tags are programmed as part of onboarding,
//     not before it; utils/places.js exports clearKnownVenueCache() if the
//     onboarding path ever wants it immediate.

// Real tags are ones we programmed: their URL carries an HMAC of the place id under
// NFC_TAG_SECRET.
//
// Known limit, REPLAY: the signature has no time, nonce or device in it, so anyone who has
// seen a signed URL can use it from anywhere, for good. The tags in the field cannot be re-cut,
// so the real fixes are a secret per venue, or tags that compute a code per tap (NTAG 424 DNA
// SUN). Until then read 'nfc' as "was probably there", never as proof. The signature is never
// echoed back or logged.

// So a value under MIN_TAG_SECRET_LENGTH characters is treated exactly like an
// unset one: no tap verifies and no tag can be minted. It refuses LOUDLY, once
// per process and at boot in production (the end of this file), the way
// routes/revenuecat.js refuses a short secret of its own. Without the log line
// the only symptom would be every tap landing as 'nfc_unverified', which looks
// like broken tags rather than like a variable to fix. `openssl rand -hex 32`
// gives 64 characters and clears the floor with room to spare.
const MIN_TAG_SECRET_LENGTH = 32;

const announced = new Set();
function announceOnce(key, message) {
  if (announced.has(key)) return;
  announced.add(key);
  console.error(message);
}

// The one place that decides what "configured" means, so the verifier below and the
// minter at the end of this file cannot disagree about it.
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
    // Length mismatch (timingSafeEqual throws rather than returning false) or a
    // string that is not representable as bytes. Either way: not a real tag.
    return false;
  }
}

// Best-effort token decode without bouncing the request — used by the NFC tap routes,
// which must succeed for both authenticated and anonymous taps.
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

// If the user has any active flock at this venue, mark them as attended (drives the
// anti-flake reliability scoring).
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
             -- Only within the event window (checking in today must
             -- not pre-credit attendance for next week's flock — reliability
             -- scores were inflatable above 100%)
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

// One tap per person and venue in 30 minutes. A tap feeds public occupancy and the training
// export, so nobody may repeat it at will.
const TAP_DEDUPE_MS = 30 * 60 * 1000;
const tapCache = new Map(); // "u:<id>|place|nfc|any" or "ip:<addr>|place|..." -> last tap ms

// Where a tap without a signed-in session lands: the site named by PUBLIC_WEB_URL, else
// the production site itself (never the retired Vercel copy).
const anonRedirect = () => process.env.PUBLIC_WEB_URL || 'https://www.flockcorp.com';

// `venue:{placeId}` is not a private room. sockets/handlers.js `join_venue`
// accepts any place id string from any authenticated socket, with no
// relationship, membership or block check. So any logged-in account could
// subscribe to venues of its choosing and receive a live feed of exactly which
// user ids walked into them — a stalking primitive on an app whose users are
// 15-22, and one that ignored user_blocks entirely.
function emitVenueCheckin(io, placeId, createdAt) {
  io.to(`venue:${placeId}`).emit('venue_checkin', {
    venue_place_id: placeId,
    created_at: createdAt,
  });
}

// 'nfc' is the one source that proves somebody was at the door, and it is what
// routes/feedback.js VERIFIED_PRESENCE_SQL asks for. Deduped against any source,
// an app check-in, or an unsigned tag read, followed by a real tag tap within
// the window answered 'deduped' and wrote no 'nfc' row, so that person's crowd
// report then read as unverified. Signed taps keep their own key; anything else
// is still a duplicate of any earlier tap, a signed one included.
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

  // Expire what is actually stale, then evict oldest-first, matching crowd.js's
  // crowdCache.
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

// The dedupe above is per venue, so it says nothing about how many DISTINCT
// venues one account may check into. The manual POST has no known-venue gate at
// all (by design — see the route), so one account could spend the general
// limiter's 3,000 requests / 15 min writing ~3,000 rows for ~3,000 fabricated
// place ids, every one of them with a real user_id and therefore counted by
// routes/sensors.js and exported as ML training data.
const tapBudget = createUserBudget({ name: 'venue-checkin', hourly: 15, daily: 50 });

// The GET is the app's only unauthenticated INSERT besides guest RSVP. Its
// per-(ip, venue) dedupe bounds repeats at ONE venue, and the known-venue gate
// bounds WHICH venues — but ml_venues is a curated list of thousands, so one IP
// spending the general limiter's 3,000 requests / 15 min could still write on
// the order of a hundred thousand NULL-user rows a day into a table nobody is
// paying to store.
//
// Those rows are inert downstream today (routes/sensors.js counts
// COUNT(DISTINCT user_id) WHERE user_id IS NOT NULL, and feedback + venue
// reviews both join on user_id), so this is a storage and data-hygiene bound,
// not a bypass fix. The number is set for that: 60 distinct venues an hour is
// unreachable for an honest phone and comfortable even for a carrier-grade NAT
// with many Flock users behind it, while still turning "unbounded" into
// "bounded and small".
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
  // Never clear() to make room: that hands every tracked IP a fresh allowance
  // at a moment the flooder chooses.
  const byConsumption = [...anonTapBudget.entries()].sort((a, b) => a[1].length - b[1].length);
  for (const [k] of byConsumption) {
    if (anonTapBudget.size <= ANON_BUDGET_MAX_IPS) break;
    anonTapBudget.delete(k);
  }
}

// Give back one unit — used when a tap that consumed budget then failed to
// write, so a database blip does not cost the caller their allowance.
function refundAnonTap(ip) {
  const key = String(ip || 'unknown');
  const hits = anonTapBudget.get(key);
  if (hits && hits.length) hits.pop();
}

// Records a tap once. The Map stops simultaneous duplicates, and the conditional INSERT stops
// repeats after a restart. Anonymous taps have only the Map, and nothing public counts them.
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
    // A failure must not cost the caller their 30-minute window: forgetTap gives it back
    // on both paths.
    forgetTap(userId, placeId, ip, source);
    if (!userId) refundAnonTap(ip);
    throw insertErr;
  }

  const checked_in_at = row.created_at;

  // The live event fires only for an IDENTIFIED check-in, because the
  // number it increments in every viewer's browser is backed by
  // routes/sensors.js's `COUNT(DISTINCT user_id) ... WHERE user_id IS NOT NULL`.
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

// The tap body shared by GET /:placeId and POST /:placeId/tap. Anonymous is a
// first-class case on both: an NFC tap from a logged-out phone must work.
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

  // An anonymous tap is a phone sitting on the landing URL, so every anonymous answer —
  // including a deduped one — has to say where to send it.
  const redirect = userId ? {} : { redirect: anonRedirect() };

  if (result.status === 'deduped') {
    // A duplicate is a success, not an error: the tap happened, we just already know
    // about it.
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

// POST /api/checkin/:placeId/tap — NFC tap, correctly shaped
router.post('/:placeId/tap', async (req, res) => {
  try {
    await handleNfcTap(req, res);
  } catch (err) {
    console.error('NFC checkin error:', err);
    res.status(500).json({ error: 'Failed to record checkin' });
  }
});

// HEAD /api/checkin/:placeId — read-only, and it MUST be registered above the
// GET.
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

// GET /api/checkin/:placeId — NFC tap landing endpoint (legacy verb)
// Open to authenticated AND anonymous users. Records check-in either way.
router.get('/:placeId', async (req, res) => {
  try {
    await handleNfcTap(req, res);
  } catch (err) {
    console.error('NFC checkin error:', err);
    res.status(500).json({ error: 'Failed to record checkin' });
  }
});

// POST /api/checkin/:placeId — manual check-in from inside the app
router.post('/:placeId', authenticate, async (req, res) => {
  try {
    const { placeId } = req.params;
    if (!validPlaceId(placeId)) return res.status(400).json({ error: 'Invalid venue id' });

    // The client already self-limits to one check-in per venue per 2h in localStorage,
    // but a client-side gate is cosmetic until the server enforces it too.
    const result = await recordTap({
      userId: req.user.id,
      placeId,
      ip: req.ip,
      // Self-reported. Never 'nfc': routes/feedback.js and
      // routes/venueDashboard.js both treat 'nfc' as proof of physical
      // presence, and tapping a button in the app proves nothing.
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
// The tag signature, for the admin route that mints a tag URL
// (routes/admin.js). Null when there is no usable secret, unset or under
// MIN_TAG_SECRET_LENGTH, so a caller cannot mint a tag the verifier above
// would then refuse.
module.exports.nfcTagSig = (placeId) => {
  const secret = tagSecret();
  if (!secret) return null;
  return crypto.createHmac('sha256', secret).update(String(placeId)).digest('hex').slice(0, 32);
};

// Exposed for __tests__/unauthSurface.test.js and __tests__/checkinFlow.test.js
// only. Properties on the router keep server.js's
// `app.use('/api/checkin', checkinRoutes)` mount unchanged — an express Router
// is a function object, so this adds nothing to the request path.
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

// Say it at boot. tagSecret() names a short secret the first time anything
// asks for it, which on a quiet night can be hours after a deploy, and the
// deploy log is where somebody looks when a variable has just changed. So
// production asks once at require time, the way routes/emailWebhook.js names
// its own missing secret at boot. An unset secret stays quiet here: that is
// the degrade backend/.env.example documents, not a value somebody believes
// is working.
if (process.env.NODE_ENV === 'production') tagSecret();
