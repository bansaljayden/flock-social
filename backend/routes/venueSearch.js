const express = require('express');
const pool = require('../config/database');
const { query, validationResult } = require('express-validator');
const { rejectInvalid } = require('../validators/shape');
const { authenticate } = require('../middleware/auth');
const { upstreamSignal } = require('../utils/upstream');
const { isPlaceIdShaped } = require('../utils/places');
// A validated IANA name or null, read as the card reads it.
const { placeTimeZone } = require('../utils/venueZone');
// One row per place in a search answer.
const { dedupeSearchRows } = require('../utils/searchRowDedupe');
// Google requires the credit to be drawn with the photo.
const { photoCredit } = require('../utils/placePhotoCredit');
// One pool for every paid Places fetch. allowGlobalPlacesCall is for a caller with no account:
// here, the photo proxy.
const {
  allowPlacesSearch, allowGlobalPlacesCall, placesRetryAfter, globalPlacesRetryAfter,
  PER_USER_HOURLY, GLOBAL_DAILY,
} = require('../utils/placesBudget');
const { recordPlacesResult } = require('../utils/placesHealth');
const {
  waitPhrase, refusalBody, retryAfterSeconds, resetsAtISO,
  msUntilUtcMidnight, msUntilUtcMonthStart,
} = require('../utils/retryAfter');
// One raw answer per venue, shared with routes/crowd.js. The charge and the response shape are
// here.
const {
  willCostUpstreamCall, fetchPlaceDetails,
  // For the heal of a dead photo name (healDeadPhoto).
  photosLookupWillCost, fetchPlacePhotos,
} = require('../services/placeDetailsCache');
// One free IDs-only search. The match rule is in that file.
const { lookupPoiPlace, normalizePoiName } = require('../services/poiPlaceResolver');
const { placesOnFlockNear } = require('../services/venuesOnFlock');
const { nightsNear } = require('../services/nightsNear');
const { listedNightsAt, listedPlace, nightsOfOwners } = require('../services/listedNights');
const { upcomingVenueEvents } = require('../services/upcomingVenueEvents');
const { venueEventIsOver21, viewerKnownOver21 } = require('../utils/over21');
const { activeDealsForVenues, leadDeals } = require('../utils/venueDeals');
const { priceLevelToNum } = require('../utils/priceLevel');
// The photo cache and the photo money, both durable, both in Postgres.
const {
  PHOTO_CACHE_TTL_MS, photoCacheKey, readStoredPhoto, writeStoredPhoto,
  chargePhotoFetch, refundPhotoFetch, photoSpendStatus,
} = require('../services/photoStore');

const router = express.Router();

const API_KEY = process.env.GOOGLE_PLACES_API_KEY;

// The two limits on the UNAUTHENTICATED photo proxy, and which job each one has.
const photoIpHits = new Map();
// A person sees a few dozen venue cards, and after that they are free hits.
const PHOTO_MISS_PER_IP_HOURLY = 100;
function allowPhotoFetch(req) {
  const now = Date.now();
  const ip = req.ip || 'unknown';
  const hits = (photoIpHits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (hits.length >= PHOTO_MISS_PER_IP_HOURLY) return false;
  hits.push(now);
  photoIpHits.set(ip, hits);
  if (photoIpHits.size > 5000) prunePhotoIpHits(now, ip);
  return true;
}

// How long this address waits, in milliseconds.
function photoFetchRetryMs(req) {
  const now = Date.now();
  const hits = (photoIpHits.get(req.ip || 'unknown') || []).filter((t) => now - t < 3600_000);
  if (hits.length < PHOTO_MISS_PER_IP_HOURLY) return 0;
  return Math.max(1, hits[hits.length - PHOTO_MISS_PER_IP_HOURLY] + 3600_000 - now);
}

function prunePhotoIpHits(now, keepIp) {
  for (const [k, v] of photoIpHits) {
    const live = v.filter((t) => now - t < 3600_000);
    if (live.length === 0) photoIpHits.delete(k);
    else if (live.length !== v.length) photoIpHits.set(k, live);
  }
  if (photoIpHits.size <= 5000) return;
  const bySpend = [...photoIpHits.entries()].sort((a, b) => a[1].length - b[1].length);
  for (const [k] of bySpend) {
    if (photoIpHits.size <= 4500) break;
    if (k === keepIp) continue;
    photoIpHits.delete(k);
  }
}

// Photos are the largest line in our Google bill, and this is what stands between a card and a
// billed call.
const PHOTO_CACHE_TTL = PHOTO_CACHE_TTL_MS;
const MAX_PHOTO_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_SINGLE_PHOTO_BYTES = 2 * 1024 * 1024;
// Ten percent of headroom means that scan runs once per ~3 MB of new photos instead.
const PHOTO_CACHE_LOW_WATER = Math.floor(MAX_PHOTO_CACHE_BYTES * 0.9);
const photoCache = new Map();
let photoCacheBytes = 0;

function touchPhotoCache(cacheKey, entry) {
  photoCache.delete(cacheKey);
  photoCache.set(cacheKey, entry);
}

function storePhoto(cacheKey, entry) {
  if (entry.buffer.length > MAX_SINGLE_PHOTO_BYTES) return;
  const existing = photoCache.get(cacheKey);
  if (existing) photoCacheBytes -= existing.buffer.length;
  photoCache.delete(cacheKey);
  photoCache.set(cacheKey, entry);
  photoCacheBytes += entry.buffer.length;

  if (photoCacheBytes <= MAX_PHOTO_CACHE_BYTES) return;
  const now = Date.now();
  for (const [k, v] of photoCache) {
    if (k === cacheKey || now - v.ts <= PHOTO_CACHE_TTL) continue;
    photoCache.delete(k);
    photoCacheBytes -= v.buffer.length;
  }
  if (photoCacheBytes <= MAX_PHOTO_CACHE_BYTES) return;
  while (photoCacheBytes > PHOTO_CACHE_LOW_WATER && photoCache.size > 1) {
    const oldest = photoCache.keys().next().value;
    if (oldest === cacheKey) break;
    photoCacheBytes -= photoCache.get(oldest).buffer.length;
    photoCache.delete(oldest);
  }
}

function dropPhotoEntry(cacheKey) {
  const entry = photoCache.get(cacheKey);
  if (!entry) return false;
  photoCache.delete(cacheKey);
  photoCacheBytes -= entry.buffer.length;
  return true;
}

// One L1 read, for GET /photo and for healDeadPhoto alike: the entry, or null.
function readPhotoMemory(cacheKey) {
  const cached = photoCache.get(cacheKey);
  if (!cached) return null;
  if (Date.now() - cached.ts < PHOTO_CACHE_TTL) {
    touchPhotoCache(cacheKey, cached);
    return cached;
  }
  dropPhotoEntry(cacheKey);
  return null;
}

// server.js runs this hourly beside prunePhotoStore(): Google's terms require the deletion.
function prunePhotoMemory(now = Date.now()) {
  let dropped = 0;
  for (const [k, v] of photoCache) {
    if (now - v.ts <= PHOTO_CACHE_TTL) continue;
    photoCache.delete(k);
    photoCacheBytes -= v.buffer.length;
    dropped += 1;
  }
  if (dropped > 0) console.log(`[Photo Proxy] expired ${dropped} cached photos from memory`);
  return dropped;
}

// The details flight lives in services/placeDetailsCache.js, where routes/crowd.js can share it.
const inflight = new Map();      // search: cacheKey -> Promise<descriptor>
const photoInflight = new Map(); // photo cacheKey -> Promise<descriptor>

// A name google rejects is remembered, because asking again costs money.
const DEAD_PHOTO_REF_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_DEAD_PHOTO_REFS = 5000;
const deadPhotoRefs = new Map(); // photoCacheKey(ref, 0) -> ts
const deadPhotoKey = (photoRef) => photoCacheKey(photoRef, 0);

function rememberDeadPhotoRef(photoRef) {
  const key = deadPhotoKey(photoRef);
  deadPhotoRefs.delete(key);
  deadPhotoRefs.set(key, Date.now());
  while (deadPhotoRefs.size > MAX_DEAD_PHOTO_REFS) {
    deadPhotoRefs.delete(deadPhotoRefs.keys().next().value);
  }
}

function isDeadPhotoRef(photoRef) {
  const ts = deadPhotoRefs.get(deadPhotoKey(photoRef));
  if (ts === undefined) return false;
  if (Date.now() - ts > DEAD_PHOTO_REF_TTL_MS) {
    deadPhotoRefs.delete(deadPhotoKey(photoRef));
    return false;
  }
  return true;
}

const PHOTO_GONE = { status: 404, gone: true, error: 'That photo is no longer available.' };

// Saved photo URLs outlive the Google name inside them. A dead name is replaced from the place's
// current ones; that lookup is $0 at Google and still charged to our own gates.
const HEALED_PLACE_TTL_MS = DEAD_PHOTO_REF_TTL_MS;
const HEAL_RETRY_TTL_MS = 60 * 60 * 1000;
const MAX_HEALED_PLACES = 5000;
// Places (New) lists at most ten photos for a place, so ten skips cover them all.
const MAX_HEAL_SKIPS = 10;
// placeId -> { keys: { 160, 400 } | null, until, faults, skips, keepUntil }.
const healedPlaces = new Map();
const healingKeys = new Set(); // cache keys of the flights healing right now

// Null when it is not shaped like a place id, so nothing else is looked up.
function placeIdOfPhotoRef(photoRef) {
  const m = /^places\/([^/]+)\/photos\//.exec(String(photoRef || ''));
  return m && isPlaceIdShaped(m[1]) ? m[1] : null;
}

// The place's entry, its hold over or not, until the entry itself expires.
function healedEntry(placeId) {
  const entry = healedPlaces.get(placeId);
  if (!entry) return null;
  if (Date.now() >= entry.keepUntil) {
    healedPlaces.delete(placeId);
    return null;
  }
  return entry;
}

// The place's entry while it holds the place, or null.
function readHealedPlace(placeId) {
  const entry = healedEntry(placeId);
  return entry && Date.now() < entry.until ? entry : null;
}

// Carries its fault streak unless told otherwise, and its skips always.
function rememberHealedPlace(placeId, keys, ttlMs = HEALED_PLACE_TTL_MS, faults = faultStreak(placeId)) {
  const now = Date.now();
  const until = now + ttlMs;
  const skips = liveSkips(healedEntry(placeId), now);
  healedPlaces.delete(placeId);
  healedPlaces.set(placeId, {
    keys,
    until,
    faults,
    skips,
    keepUntil: keepUntilFor(until, faults, skips, now),
  });
  while (healedPlaces.size > MAX_HEALED_PLACES) {
    healedPlaces.delete(healedPlaces.keys().next().value);
  }
}

function keepUntilFor(until, faults, skips, now) {
  return Math.max(until, faults > 0 ? now + HEALED_PLACE_TTL_MS : 0, ...skips.map((skip) => skip.until));
}

function liveSkips(entry, now = Date.now()) {
  return entry && entry.skips ? entry.skips.filter((skip) => now < skip.until) : [];
}

// Kept on the entry, never shared.
function skipForADay(entry, index) {
  const now = Date.now();
  entry.skips = [...liveSkips(entry, now).filter((skip) => skip.index !== index), { index, until: now + HEALED_PLACE_TTL_MS }]
    .slice(-MAX_HEAL_SKIPS);
  entry.keepUntil = keepUntilFor(entry.until, entry.faults, entry.skips, now);
}

// The positions in a place's photo list its entry skips today.
function skippedPositions(placeId) {
  return new Set(liveSkips(healedEntry(placeId)).map((skip) => skip.index));
}

function faultStreak(placeId) {
  const entry = healedEntry(placeId);
  return entry ? entry.faults : 0;
}

// How long a refusal of ours holds a place: its own wait, from an hour to a day.
function refusalHoldMs(retryMs) {
  return Math.min(HEALED_PLACE_TTL_MS, Math.max(HEAL_RETRY_TTL_MS, retryMs));
}

// How long the n-th Google fault in a row holds a place: 1h, 2h, 4h, up to a day.
function faultHoldMs(faults) {
  return Math.min(HEALED_PLACE_TTL_MS, HEAL_RETRY_TTL_MS * 2 ** Math.max(0, faults - 1));
}

// Google refused the photo this place heals to: forget it, keep the day.
function forgetHealedPhoto(placeId) {
  const entry = healedEntry(placeId);
  if (entry) entry.keys = null;
}

// Never one that is healing itself: it may be the waiter, or waiting on it.
function joinableFlight(cacheKey) {
  return healingKeys.has(cacheKey) ? null : (photoInflight.get(cacheKey) || null);
}

// For the log. A 400 has error.message; anything else is still worth a glance.
async function googleErrorText(res) {
  try {
    if (typeof res.text !== 'function') return '';
    const text = String(await res.text()).replace(/\s+/g, ' ').trim();
    return text.slice(0, 200);
  } catch {
    return '';
  }
}

function googleSaysNameIsBad(status, text) {
  if (status === 404) return true;
  if (status !== 400) return false;
  const t = String(text || '');
  if (!t) return false;
  if (/api key|apikey|quota|billing|permission|unauthenticated|rate limit|too many/i.test(t)) return false;
  return /photo|resource|name|not found|invalid/i.test(t);
}

// It goes into a URL with our key, and the URL parser reads each of these as a way out of the path.
const PHOTO_REF_RE = /^places\/[^/?#\\%\s\x00-\x1f\x7f]{1,128}\/photos\/[^/?#\\%\s\x00-\x1f\x7f]{1,2048}$/;
function isPhotoRefShaped(ref) {
  if (typeof ref !== 'string' || !PHOTO_REF_RE.test(ref)) return false;
  const segments = ref.split('/');
  return !segments.includes('..') && !segments.includes('.');
}

// The app shows this as it is, so it names no environment variable. 500, because services/api.js
// replaces a 503's message with "try again".
const SEARCH_OFF = "Venue search is turned off right now. We're on it.";
const DETAILS_OFF = "Venue pages are turned off right now. We're on it.";
// No suggestion to retry: a retry gets the same answer.
const VENUE_GONE = 'This venue is no longer listed on Google, so its details cannot load.';
const PHOTOS_OFF = 'Venue photos are turned off right now. Retrying will not bring them back.';
const UPSTREAM_SICK = 'Venue search is not answering right now. Try again in a moment.';

// The window is an hour, so the sentence may not say seconds.
function placesRefusal(res, userId, copy, cost = 1) {
  const { leg, ms } = placesRetryAfter(userId, cost);
  if (leg === 'global-day') return res.status(429).json(refusalBody(res, ms, copy.day(waitPhrase(ms))));
  // Refused every time, so there is no "later" to name.
  if (leg === 'identity') return res.status(429).json({ error: copy.signedOut });
  return res.status(429).json(refusalBody(res, ms, copy.hour(waitPhrase(ms))));
}

// Through our server, so the browser never follows a cross-origin redirect.
router.get('/photo',
  query('ref').trim().isLength({ min: 1 }).withMessage('Photo ref is required')
    .bail()
    .custom(isPhotoRefShaped).withMessage('Photo ref is not a valid photo name'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      // So a log can tell "missing" from "not a photo name".
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      if (!API_KEY) return res.status(500).json({ error: PHOTOS_OFF });

      const photoRef = req.query.ref;
      const requested = parseInt(req.query.maxwidth) || 400;
      const maxWidth = requested <= 200 ? 160 : 400;
      // Google does not allow a photo name to be stored, and this key is.
      const cacheKey = photoCacheKey(photoRef, maxWidth);

      const heldTag = heldPhotoEtag(req.headers['if-none-match'], cacheKey);
      if (heldTag) {
        setPhotoCacheHeaders(res, heldTag);
        return res.status(304).end();
      }

      // Free, and the only tier that costs nothing at all to consult.
      const cached = readPhotoMemory(cacheKey);
      if (cached) return sendPhoto(res, cached, cacheKey);

      // One flight per key past L1: the database read, the gates and the Google call.
      const out = await photoFlight(photoRef, maxWidth, cacheKey, req, { heal: true });
      if (out.status !== 200) {
        if (out.retryMs) {
          res.set('Retry-After', String(retryAfterSeconds(out.retryMs)));
          return res.status(out.status).json({
            error: out.error,
            retryAfterSeconds: retryAfterSeconds(out.retryMs),
            resetsAt: resetsAtISO(out.retryMs),
          });
        }
        if (out.gone) res.set('Cache-Control', 'public, max-age=3600');
        return res.status(out.status).json({ error: out.error });
      }
      sendPhoto(res, out, cacheKey);
    } catch (err) {
      console.error('[Photo Proxy] Error:', err.message, '| ref:', req.query.ref?.slice(0, 60));
      res.status(500).json({ error: 'That photo could not be loaded. Try again in a moment.' });
    }
  }
);

// Never the upstream's type as it came: this is served from the API's origin.
const ALLOWED_PHOTO_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif',
]);
function photoContentType(raw) {
  // Parameters mean nothing on an image.
  const base = String(raw || '').split(';')[0].trim().toLowerCase();
  return ALLOWED_PHOTO_TYPES.has(base) ? base : 'image/jpeg';
}

// The validator, and why a revalidation never needs the bytes.
const PHOTO_ETAG_RE = /^(?:W\/)?"p1-([0-9a-f]{32})-([0-9a-z]{1,11})"$/;

function photoEtag(cacheKey, fetchedAtMs) {
  return `W/"p1-${cacheKey.slice(0, 32)}-${Math.floor(fetchedAtMs / 1000).toString(36)}"`;
}

function heldPhotoEtag(ifNoneMatch, cacheKey, now = Date.now()) {
  if (typeof ifNoneMatch !== 'string' || !ifNoneMatch || ifNoneMatch.length > 4096) return null;
  const keyPart = cacheKey.slice(0, 32);
  for (const raw of ifNoneMatch.split(',')) {
    const tag = raw.trim();
    const m = PHOTO_ETAG_RE.exec(tag);
    if (!m || m[1] !== keyPart) continue;
    const fetchedAtMs = parseInt(m[2], 36) * 1000;
    // Not one of ours, or old enough to be looked at again.
    if (!Number.isFinite(fetchedAtMs) || fetchedAtMs > now + 60 * 1000) continue;
    if (now - fetchedAtMs >= PHOTO_CACHE_TTL) continue;
    return tag.startsWith('W/') ? tag : `W/${tag}`;
  }
  return null;
}

// Everything a photo response says about caching, for the 200 and the 304 alike.
function setPhotoCacheHeaders(res, etag) {
  // Matched to PHOTO_CACHE_TTL, from the same constant, and marked immutable.
  res.set('Cache-Control', `public, max-age=${Math.floor(PHOTO_CACHE_TTL / 1000)}, immutable`);
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  if (etag) res.set('ETag', etag);
}

// Express's own body-hash ETag still turns an unchanged answer into a 304.
const HEALED_PHOTO_MAX_AGE_S = Math.floor(HEALED_PLACE_TTL_MS / 1000);
function setHealedPhotoHeaders(res) {
  res.set('Cache-Control', `public, max-age=${HEALED_PHOTO_MAX_AGE_S}`);
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
}

function sendPhoto(res, { buffer, contentType, ts, healed }, cacheKey) {
  res.set('Content-Type', photoContentType(contentType));
  res.set('X-Content-Type-Options', 'nosniff');
  if (healed) {
    setHealedPhotoHeaders(res);
  } else {
    // Express then hashes the body for its own ETag.
    setPhotoCacheHeaders(res, cacheKey && Number.isFinite(ts) ? photoEtag(cacheKey, ts) : null);
  }
  res.send(buffer);
}

function photoFlight(photoRef, maxWidth, cacheKey, req, opts) {
  let flight = photoInflight.get(cacheKey);
  if (!flight) {
    flight = fetchPhotoOnce(photoRef, maxWidth, cacheKey, req, opts);
    photoInflight.set(cacheKey, flight);
    flight.then(() => photoInflight.delete(cacheKey));
  }
  return flight;
}

// Never rejects, so every waiter gets the same answer. Only a real image is cached.
async function fetchPhotoOnce(photoRef, maxWidth, cacheKey, req, { heal = false } = {}) {
  try {
    // L2, the durable cache in Postgres.
    const stored = await readStoredPhoto(cacheKey);
    if (stored) {
      storePhoto(cacheKey, stored);
      // `ts` is when this copy was bought, carried so the ETag can say so.
      return { status: 200, buffer: stored.buffer, contentType: stored.contentType, ts: stored.ts };
    }

    // A name Google already refused today.
    if (isDeadPhotoRef(photoRef)) return heal ? healInFlight(cacheKey, photoRef, maxWidth, req) : PHOTO_GONE;

    // Per address and on misses only, so one script cannot spend everybody's budget.
    if (!allowPhotoFetch(req)) {
      const ms = photoFetchRetryMs(req);
      return {
        status: 429,
        retryMs: ms,
        error: `A lot of new photos have loaded from here in the last hour. New ones come back ${waitPhrase(ms)}. Photos already loaded keep showing.`,
      };
    }

    // The shared paid-Places ledger.
    if (!allowGlobalPlacesCall(1, { photo: true })) {
      // Everybody's ceiling, so it does not blame this address.
      const ms = globalPlacesRetryAfter(1).ms || msUntilUtcMidnight();
      return {
        status: 429,
        retryMs: ms,
        error: `Flock has reached its venue lookup limit for the day. New photos come back ${waitPhrase(ms)}. Photos already loaded keep showing.`,
      };
    }

    // Real fetches, counted in Postgres so deploys do not reset it.
    const charge = await chargePhotoFetch();
    if (!charge.allowed) {
      // day-burst resets at 00:00 UTC, month-budget on the 1st. ledger-unavailable is a database
      // fault, so a 503.
      if (charge.reason === 'ledger-unavailable') {
        return {
          status: 503,
          retryMs: 30_000,
          error: 'Photos are unavailable for a moment. Try again shortly.',
        };
      }
      const ms = charge.reason === 'month-budget' ? msUntilUtcMonthStart() : msUntilUtcMidnight();
      return {
        status: 429,
        retryMs: ms,
        error: `Flock has reached its photo budget for the ${charge.reason === 'month-budget' ? 'month' : 'day'}. New photos come back ${waitPhrase(ms)}. Photos already loaded keep showing.`,
      };
    }

    const metaUrl = `https://places.googleapis.com/v1/${photoRef}/media?maxWidthPx=${maxWidth}&key=${API_KEY}&skipHttpRedirect=true`;
    const PHOTOS = { leg: 'photos' };
    let metaRes;
    try {
      metaRes = await fetch(metaUrl, { signal: upstreamSignal('places') });
    } catch (err) {
      recordPlacesResult(false, 'unreachable', PHOTOS);
      throw err;
    }
    if (!metaRes.ok) {
      // With the length, because a rejected name is usually cut short.
      const why = await googleErrorText(metaRes);
      console.error('[Photo Proxy] Google API error:', metaRes.status, 'for ref:', photoRef.slice(0, 60),
        `(${photoRef.length} chars)`, why);
      if (googleSaysNameIsBad(metaRes.status, why)) {
        recordPlacesResult(true, null, PHOTOS);
        rememberDeadPhotoRef(photoRef);
        return heal ? healInFlight(cacheKey, photoRef, maxWidth, req) : PHOTO_GONE;
      }
      recordPlacesResult(false, `HTTP ${metaRes.status}`, PHOTOS);
      // Google refuses these before doing anything and bills nothing, so the charge goes back.
      if (metaRes.status === 429 || metaRes.status === 403) await refundPhotoFetch(charge.day);
      return { status: 502, error: 'That photo is not loading right now. Try again in a moment.' };
    }
    const meta = await metaRes.json();
    if (!meta.photoUri) {
      // A final answer, not a fault: `noImage` tells the heal so.
      recordPlacesResult(true, null, PHOTOS);
      console.error('[Photo Proxy] No photoUri in response for ref:', photoRef.slice(0, 60));
      return { status: 404, noImage: true, error: 'Photo not found' };
    }

    let imgRes;
    try {
      imgRes = await fetch(meta.photoUri, { signal: upstreamSignal('places') });
    } catch (err) {
      recordPlacesResult(false, 'photo CDN unreachable', PHOTOS);
      throw err;
    }
    if (!imgRes.ok) {
      recordPlacesResult(false, `photo CDN HTTP ${imgRes.status}`, PHOTOS);
      console.error('[Photo Proxy] CDN fetch failed:', imgRes.status, 'for ref:', photoRef.slice(0, 60));
      return { status: 502, error: 'That photo is not loading right now. Try again in a moment.' };
    }
    recordPlacesResult(true, null, PHOTOS);

    const buffer = Buffer.from(await imgRes.arrayBuffer());
    const contentType = imgRes.headers.get('content-type') || 'image/jpeg';

    // L1 is bounded in bytes; L2 outlives this container.
    const ts = Date.now();
    storePhoto(cacheKey, { buffer, contentType, ts });
    if (buffer.length <= MAX_SINGLE_PHOTO_BYTES) writeStoredPhoto(cacheKey, { buffer, contentType });

    return { status: 200, buffer, contentType, ts };
  } catch (err) {
    console.error('[Photo Proxy] Error:', err.message, '| ref:', photoRef.slice(0, 60));
    return { status: 500, error: 'That photo could not be loaded. Try again in a moment.' };
  }
}

// Marked, so it is cached for a day rather than as `immutable` for 30.
const healedAnswer = (e) => ({
  status: 200, buffer: e.buffer, contentType: e.contentType, ts: e.ts, healed: true,
});

async function healInFlight(cacheKey, photoRef, maxWidth, req) {
  healingKeys.add(cacheKey);
  try {
    return await healDeadPhoto(photoRef, maxWidth, req);
  } finally {
    healingKeys.delete(cacheKey);
  }
}

// L1, a purchase under way that is not healing, then L2.
async function heldHealedPhoto(keys, maxWidth) {
  for (const width of maxWidth === 160 ? [160, 400] : [400, 160]) {
    const key = keys[width];
    const mem = readPhotoMemory(key);
    if (mem) return healedAnswer(mem);
    const flight = joinableFlight(key);
    if (flight) {
      const out = await flight;
      if (out.status === 200) return healedAnswer(out);
      continue;
    }
    const stored = await readStoredPhoto(key);
    if (stored) {
      storePhoto(key, stored);
      return healedAnswer(stored);
    }
  }
  return null;
}

// Every heal buys the current photo at the card width.
const HEAL_WIDTH = 400;

// Joined when one is under way, else started without `heal`.
function healPurchase(photoRef, cacheKey, req) {
  if (healingKeys.has(cacheKey)) return null;
  return photoFlight(photoRef, HEAL_WIDTH, cacheKey, req);
}

// The same place's current first photo, or PHOTO_GONE.
async function healDeadPhoto(deadRef, maxWidth, req) {
  try {
    const placeId = placeIdOfPhotoRef(deadRef);
    if (!placeId) return PHOTO_GONE;

    // Healed already today: the current photo by its hash, no Google call.
    const healed = readHealedPlace(placeId);
    if (healed && healed.keys) {
      if (healed.keys[160] === photoCacheKey(deadRef, 160) || healed.keys[400] === photoCacheKey(deadRef, 400)) {
        forgetHealedPhoto(placeId);
      } else {
        const held = await heldHealedPhoto(healed.keys, maxWidth);
        if (held) return held;
      }
    }

    // The place's current photo names.
    if (photosLookupWillCost(placeId)) {
      // Looked up, or healed, within the day: the once-a-day rule stands.
      if (healed) return PHOTO_GONE;
      // Marked as the photo proxy's: the SKU is $0, and the cost panel prices unmarked units as
      // Place Details.
      if (!allowPhotoFetch(req) || !allowGlobalPlacesCall(1, { photo: true })) return PHOTO_GONE;
      rememberHealedPlace(placeId, null);
    }
    const out = await fetchPlacePhotos(placeId);
    if (!out.ok) return PHOTO_GONE;

    // Without changing the list, which may be a cache's own array.
    const skipped = skippedPositions(placeId);
    const index = out.photos.findIndex((photo, i) => {
      const name = photo && photo.name;
      return !skipped.has(i) && isPhotoRefShaped(name) && name !== deadRef && !isDeadPhotoRef(name);
    });
    if (index < 0) return PHOTO_GONE;
    const current = out.photos[index].name;

    // Hashes, never the name (see healedPlaces).
    const keys = { 160: photoCacheKey(current, 160), 400: photoCacheKey(current, 400) };
    const mem = readPhotoMemory(keys[maxWidth]) || readPhotoMemory(keys[HEAL_WIDTH]);
    if (!mem && healed && healed.keys) return PHOTO_GONE;
    // Bytes some other request bought end the place's fault streak.
    rememberHealedPlace(placeId, keys, HEALED_PLACE_TTL_MS, mem ? 0 : faultStreak(placeId));
    if (mem) return healedAnswer(mem);
    const purchase = healPurchase(current, keys[HEAL_WIDTH], req);
    const fresh = purchase ? await purchase : PHOTO_GONE;

    // The entry is this heal's to change only if it is still the one this heal wrote.
    const entry = healedEntry(placeId);
    const mine = entry && entry.keys === keys ? entry : null;
    if (fresh.status === 200) {
      if (mine && mine.faults) {
        mine.faults = 0;
        mine.keepUntil = mine.until;
      }
      return healedAnswer(fresh);
    }
    if (mine) {
      if (fresh.gone || fresh.noImage) {
        // Google refused the photo just chosen: forget it, keep the day.
        mine.keys = null;
        // "Photo not found" is final for the heal only (see healedPlaces).
        if (fresh.noImage) skipForADay(mine, index);
      } else if (Number.isFinite(fresh.retryMs)) {
        // A gate, the ledger or the budget refused it, and said when to come back.
        rememberHealedPlace(placeId, keys, refusalHoldMs(fresh.retryMs));
      } else {
        // A Google fault after a charged call: back off, longer each time.
        const faults = mine.faults + 1;
        rememberHealedPlace(placeId, keys, faultHoldMs(faults), faults);
      }
    }
    return PHOTO_GONE;
  } catch (err) {
    console.error('[Photo Proxy] heal failed:', err.message);
    return PHOTO_GONE;
  }
}

// Signed out: for the page a venue's QR code opens. An unverified claim's name is only the
// claimant's word, so those places go by our own lists, or by nothing. No Places call, and nothing
// about drinks.
const PUBLIC_EVENTS_MAX = 5;
const forAnybody = (events) => events.filter((e) => !venueEventIsOver21(e)).slice(0, PUBLIC_EVENTS_MAX).map(({ id, ...shown }) => shown);
const publicEvents = async (placeId) => {
  try {
    return forAnybody(await upcomingVenueEvents(placeId));
  } catch (err) {
    console.error('Venue public events error:', err);
    return [];
  }
};
const publicDeal = async (placeId) => {
  try {
    return leadDeals(await activeDealsForVenues([placeId], { userId: null })).get(placeId);
  } catch (err) {
    console.error('Venue public deal error:', err);
    return undefined;
  }
};
const DAYTIME_KINDS = new Set(['Cafe / Coffee', 'Dessert / Bakery', 'Museum / Gallery', 'Shop / Market']);
const AFTERNOON_KINDS = new Set(['Activity / Games', 'Sports / Outdoors', 'Studio / Classes', 'Event Space', 'Other']);
// Bakeries share their kind with ice cream and frozen yogurt, which people go to after dinner.
const BAKES = /\b(?:bak(?:e|es|ed|ing|ery|eries|ehouse|eshop)|bagels?|doughnuts?|donuts?|pastr(?:y|ies)|patisserie|bread)\b/i;
const hoursKind = (kind, name) => {
  if (kind === 'Dessert / Bakery' && !BAKES.test(name)) return 'afternoon';
  if (DAYTIME_KINDS.has(kind)) return 'daytime';
  if (kind === 'Restaurant') return 'dinner';
  return AFTERNOON_KINDS.has(kind) ? 'afternoon' : null;
};
router.get('/public-name/:placeId', async (req, res) => {
  // Never kept by a browser or a cache, found or not, so a check, a ban or a lost check shows at once.
  res.set('Cache-Control', 'no-store');
  const { placeId } = req.params;
  if (!isPlaceIdShaped(placeId)) return res.status(404).json({ error: 'Not found' });
  try {
    const { rows } = await pool.query(
      `SELECT vp.business_name, vp.category FROM venue_profiles vp
         JOIN users u ON u.id = vp.user_id AND u.is_banned IS NOT TRUE
        WHERE vp.google_place_id = $1 AND vp.verified = true
        ORDER BY vp.id DESC
        LIMIT 1`,
      [placeId],
    );
    const listed = rows.length === 0 && listedPlace(placeId);
    const name = String((listed ? listed.name : rows[0]?.business_name) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!name) return res.status(404).json({ error: 'Not found' });
    const hours = hoursKind(rows[0]?.category, name);
    const events = listed ? forAnybody(listedNightsAt(placeId)) : await publicEvents(placeId);
    const deal = listed ? undefined : await publicDeal(placeId);
    return res.json({
      name,
      ...(hours ? { [hours]: true } : {}),
      ...(events.length > 0 ? { events } : {}),
      ...(deal ? { deal } : {}),
    });
  } catch (err) {
    console.error('Venue public name error:', err);
    return res.status(500).json({ error: 'Could not load this venue' });
  }
});

// Signed out: what owners changed since the static lists were built.
router.get('/public-nights', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    return res.json({ places: await nightsOfOwners() });
  } catch (err) {
    console.error('Owners nights error:', err);
    return res.status(500).json({ error: 'Could not load these nights' });
  }
});

router.use(authenticate);

// What is on nearby in the coming week, for the Nest. The app rounds the point. No Places call.
// Drinks events only for somebody known to be 21.
router.get('/nights',
  [
    query('lat').isFloat({ min: -90, max: 90 }).withMessage('That spot is not on the map.'),
    query('lng').isFloat({ min: -180, max: 180 }).withMessage('That spot is not on the map.'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const at = { lat: Number(req.query.lat), lng: Number(req.query.lng) };
      if (!Number.isFinite(at.lat) || !Number.isFinite(at.lng)) return res.status(400).json({ error: 'That spot is not on the map.' });
      const over21 = await viewerKnownOver21(pool, req.user.id);
      return res.json({ nights: await nightsNear(at, { viewerId: req.user.id, over21 }) });
    } catch (err) {
      console.error('Nights near a point error:', err);
      return res.status(500).json({ error: 'Could not load what is on near you' });
    }
  });

// Each write costs a search unit, so one account cannot fill this in a day (a test holds the two
// numbers together).
const venueCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
const VENUE_CACHE_MAX = 750;
const VENUE_CACHE_LOW_WATER = Math.floor(VENUE_CACHE_MAX * 0.9);

function getCached(key) {
  const entry = venueCache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL) return entry.data;
  if (entry) venueCache.delete(key);
  return null;
}

function setCache(key, data) {
  // Delete first so a refreshed key moves to the END of insertion order.
  venueCache.delete(key);
  venueCache.set(key, { data, ts: Date.now() });
  if (venueCache.size > VENUE_CACHE_MAX) {
    const now = Date.now();
    for (const [k, v] of venueCache) {
      if (now - v.ts > CACHE_TTL) venueCache.delete(k);
    }
    // Down to a low-water mark: stopping at the ceiling would scan the whole cache on every write.
    while (venueCache.size > VENUE_CACHE_LOW_WATER) {
      venueCache.delete(venueCache.keys().next().value);
    }
  }
}

// Another size would be a second key and a second billed fetch for a photo already bought. If
// bigger is needed, change the 400.
function photoUrl(photoName, maxWidth = 400) {
  return `/api/venues/photo?ref=${encodeURIComponent(photoName)}&maxwidth=${maxWidth}`;
}

// The mask decides what Google bills. utcOffsetMinutes scores each result on the venue's clock.
const SEARCH_FIELD_MASK = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.rating',
  'places.userRatingCount', 'places.priceLevel', 'places.photos', 'places.types',
  'places.currentOpeningHours', 'places.location', 'places.utcOffsetMinutes',
  'places.timeZone',
].join(',');

const MAP_PLACES_OFF = 'Opening places from the map is turned off right now. Search still works.';
const MAP_PLACE_NOT_FOUND = 'Google has no listing for that spot, so it cannot open here. Try searching for it by name.';
const MAP_PLACE_SICK = 'That place did not open. Try tapping it again in a moment.';
router.get('/resolve-poi',
  [
    query('name').isString().withMessage('That place has no name to look up.'),
    query('lat').isFloat({ min: -90, max: 90 }).withMessage('That spot is not on the map.'),
    query('lng').isFloat({ min: -180, max: 180 }).withMessage('That spot is not on the map.'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      // A repeated parameter arrives as an array. Nothing malformed costs a unit.
      if (typeof req.query.lat !== 'string' || typeof req.query.lng !== 'string') {
        return res.status(400).json({ error: 'That spot is not on the map.' });
      }
      const name = normalizePoiName(req.query.name);
      if (!name) return res.status(400).json({ error: 'That place has no name to look up.' });
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      if (!API_KEY) {
        console.error('Map place lookup unavailable: GOOGLE_PLACES_API_KEY is unset');
        return res.status(500).json({ error: MAP_PLACES_OFF });
      }

      const out = await lookupPoiPlace({
        name, lat, lng, apiKey: API_KEY,
        charge: () => allowPlacesSearch(req.user.id),
      });
      if (out.refused) {
        return placesRefusal(res, req.user.id, {
          hour: (w) => `Flock looks up to ${PER_USER_HOURLY} places an hour, and this hour is used up. You can open places from the map again ${w}.`,
          day: (w) => `Flock has reached its venue lookup limit for the day. Places on the map open again ${w}.`,
          signedOut: 'Sign in again to open places from the map.',
        });
      }
      if (out.status === 200) return res.json({ place_id: out.placeId });
      if (out.status === 404) return res.status(404).json({ error: MAP_PLACE_NOT_FOUND });
      return res.status(out.status).json({ error: MAP_PLACE_SICK });
    } catch (err) {
      console.error('Map place lookup error:', err);
      res.status(500).json({ error: MAP_PLACE_SICK });
    }
  }
);

router.get('/search',
  [
    query('query').trim()
      .isLength({ min: 1 }).withMessage('Search query is required')
      .isLength({ max: 80 }).withMessage('That search is too long. Try just the name of the place.'),
    query('location').optional().trim(),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      if (!API_KEY) {
        console.error('Venue search unavailable: GOOGLE_PLACES_API_KEY is unset');
        return res.status(500).json({ error: SEARCH_OFF });
      }

      // Anything that is not a scalar string is a 400, before it costs anything.
      if (typeof req.query.query !== 'string') {
        return res.status(400).json({ error: 'That search did not arrive as one term. Type it again.' });
      }

      const searchQuery = req.query.query
        .normalize('NFKC')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (!searchQuery) {
        return res.status(400).json({ error: 'Search query is required' });
      }

      // Snapped to the cache key's own grid, about 1.1 km.
      let coarse = null;
      const rawLoc = req.query.location;
      if (typeof rawLoc === 'string' && rawLoc.length > 0 && rawLoc.length <= 64) {
        const parts = rawLoc.split(',');
        if (parts.length === 2) {
          const la = Number(parts[0]);
          const ln = Number(parts[1]);
          if (Number.isFinite(la) && Number.isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180) {
            coarse = { lat: Number(la.toFixed(2)), lng: Number(ln.toFixed(2)) };
          }
        }
      }
      const cacheKey = `search:${searchQuery}|${coarse ? `${coarse.lat.toFixed(2)},${coarse.lng.toFixed(2)}` : ''}`;
      const cached = getCached(cacheKey);
      if (cached) {
        return res.json(await withPlacesOnFlock(cached, searchQuery, coarse));
      }

      let flight = inflight.get(cacheKey);
      if (!flight) {
        // The window is a rolling hour, so the sentence says so.
        if (!allowPlacesSearch(req.user.id)) {
          return placesRefusal(res, req.user.id, {
            hour: (w) => `Flock searches up to ${PER_USER_HOURLY} venues an hour, and this hour is used up. You can search again ${w}.`,
            day: (w) => `Flock has reached its venue lookup limit for the day. Search comes back ${w}.`,
            signedOut: 'Sign in again to search venues.',
          });
        }
        flight = runTextSearch(searchQuery, coarse, cacheKey);
        inflight.set(cacheKey, flight);
        flight.then(() => inflight.delete(cacheKey));
      }
      const out = await flight;
      if (out.status !== 200) return res.status(out.status).json({ error: out.error });
      res.json(await withPlacesOnFlock(out.result, searchQuery, coarse));
    } catch (err) {
      // Reached only when THIS handler throws.
      console.error('Venue search error:', err);
      res.status(500).json({ error: 'Venue search hit a problem on our side. Try again in a moment.' });
    }
  }
);

const SHORT_QUERY_CHARACTERS = 5;
const isShortQuery = (q) => typeof q === 'string' && Array.from(q).length < SHORT_QUERY_CHARACTERS;

// One of Google's places as the row the app reads.
function searchRow(place) {
  let photo = null;
  let credit = null;
  if (place.photos && place.photos.length > 0) {
    photo = photoUrl(place.photos[0].name);
    credit = photoCredit(place.photos[0]);
  }

  return {
    place_id: place.id,
    name: place.displayName?.text || '',
    formatted_address: place.formattedAddress || '',
    rating: place.rating || null,
    user_ratings_total: place.userRatingCount || 0,
    price_level: priceLevelToNum(place.priceLevel),
    photo_url: photo,
    // Who took photo_url, for the credit Google requires beside it.
    photo_attribution: credit,
    types: place.types || [],
    opening_hours: place.currentOpeningHours || null,
    location: place.location || null,
    // The key POST /api/crowd/batch reads.
    utcOffsetMinutes: place.utcOffsetMinutes != null ? place.utcOffsetMinutes : null,
    // The key the batch reads, or null.
    timeZone: placeTimeZone(place),
  };
}

// The app's own two searches for what is around a person. Typed words get Google's answer alone.
const AROUND_ME_SEARCHES = new Set(['popular restaurants cafes bars fast food', 'fun activities for groups']);
// After Google's first ten, so they never lead, and within the twenty that get crowd levels.
const ON_FLOCK_AFTER = 10;
const LIST_LENGTH = 20;
async function withPlacesOnFlock(result, searchQuery, at) {
  if (!at || !AROUND_ME_SEARCHES.has(searchQuery)) return result;
  const rows = result.venues;
  const joining = await placesOnFlockNear(at, new Set(rows.map((v) => v.place_id)));
  if (joining.length === 0) return result;
  const venues = dedupeSearchRows([
    ...rows.slice(0, ON_FLOCK_AFTER), ...joining.map(searchRow), ...rows.slice(ON_FLOCK_AFTER),
  ]).slice(0, LIST_LENGTH);
  return { venues, total: venues.length };
}

async function runTextSearch(searchQuery, coarse, cacheKey) {
  try {
    const body = { textQuery: searchQuery };
    if (coarse) {
      body.locationBias = {
        circle: { center: { latitude: coarse.lat, longitude: coarse.lng }, radius: 20000.0 }
      };
      // Only with a location to measure from (SHORT_QUERY_CHARACTERS).
      if (isShortQuery(searchQuery)) body.rankPreference = 'DISTANCE';
    }

    const response = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': API_KEY,
        'X-Goog-FieldMask': SEARCH_FIELD_MASK,
      },
      body: JSON.stringify(body),
      signal: upstreamSignal('places'),
    });

    // Carried out of the try so the guards below can see it.
    const httpStatus = response.status;
    const data = await response.json();

    if (data && data.error) {
      console.error('Places API error:', data.error.status, data.error.message);
      recordPlacesResult(false, `error body ${data.error.status || ''}`.trim());
      return { status: 502, error: UPSTREAM_SICK };
    }

    if (httpStatus < 200 || httpStatus >= 300) {
      console.error('Places text search HTTP', httpStatus, 'with no error body');
      recordPlacesResult(false, `HTTP ${httpStatus}`);
      return { status: 502, error: UPSTREAM_SICK };
    }
    // Not an answer: no object, or a `places` that is not a list.
    if (!data || typeof data !== 'object' || (data.places !== undefined && !Array.isArray(data.places))) {
      console.error('Places text search returned a body with no usable places list');
      recordPlacesResult(false, 'malformed body');
      return { status: 502, error: UPSTREAM_SICK };
    }

    const venues = (data.places || []).map(searchRow);

    recordPlacesResult(true);
    // Google sometimes lists a place twice.
    const rows = dedupeSearchRows(venues);
    const result = { venues: rows, total: rows.length };
    setCache(cacheKey, result);
    return { status: 200, result };
  } catch (err) {
    // The app retries 502, 503 and 504, and each retry would be another paid call, since a failure
    // is never cached.
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    console.error('Venue search upstream failure:', err && err.name, err && err.message);
    if (timedOut) {
      return { status: 500, error: 'Venue search took too long to answer. Try that again in a moment.' };
    }
    return { status: 502, error: UPSTREAM_SICK };
  }
}

router.get('/details',
  // It goes into a paid URL with our key.
  query('place_id').trim()
    .isLength({ min: 1, max: 200 }).withMessage('place_id is required')
    .bail()
    .custom((v) => isPlaceIdShaped(v)).withMessage('place_id is not a valid place id'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      if (!API_KEY) {
        console.error('Venue details unavailable: GOOGLE_PLACES_API_KEY is unset');
        return res.status(500).json({ error: DETAILS_OFF });
      }

      const placeId = req.query.place_id;

      // The app asks for this and GET /api/crowd/:placeId together, so whichever is first pays
      // (services/placeDetailsCache.js).
      if (willCostUpstreamCall(placeId) && !allowPlacesSearch(req.user.id)) {
        return placesRefusal(res, req.user.id, {
          hour: (w) => `Flock opens up to ${PER_USER_HOURLY} venue pages an hour, and this hour is used up. You can open another ${w}.`,
          day: (w) => `Flock has reached its venue lookup limit for the day. Venue details come back ${w}.`,
          signedOut: 'Sign in again to open venue details.',
        });
      }
      const out = shapeDetails(await fetchPlaceDetails(placeId));
      if (out.status !== 200) return res.status(out.status).json({ error: out.error });
      res.json(out.result);
    } catch (err) {
      console.error('Venue details error:', err);
      res.status(500).json({ error: 'Opening that venue hit a problem on our side. Try again in a moment.' });
    }
  }
);

// Pure, so the raw answer can be shared with routes/crowd.js, which shapes it differently.
function shapeDetails(out) {
  if (!out.ok) {
    if (out.kind === 'not_found') {
      return { status: 404, error: VENUE_GONE };
    }
    // Same rule as runTextSearch above: Google's own message is logged, never returned.
    if (out.kind === 'api') {
      console.error('Places API error (details):', out.message);
      return { status: 502, error: 'That venue is not loading right now. Try again in a moment.' };
    }
    // Not transient, so it does not say to try again.
    if (out.kind === 'unconfigured') {
      console.error('Venue details unavailable:', out.message);
      return { status: 500, error: DETAILS_OFF };
    }
    // Google not answering, a timeout, or a body that was not a place.
    console.error('Venue details upstream failure:', out.message);
    return { status: 500, error: 'That venue is not loading right now. Try again in a moment.' };
  }
  const p = out.place;
  const shown = (p.photos || []).slice(0, 5);
  const photos = shown.map(photo => photoUrl(photo.name, 600));
  // Index for index, null where Google sent none.
  const photoAttributions = shown.map(photo => photoCredit(photo));

  return {
    status: 200,
    result: {
      venue: {
        place_id: p.id,
        name: p.displayName?.text || '',
        formatted_address: p.formattedAddress || '',
        formatted_phone_number: p.nationalPhoneNumber || null,
        website: p.websiteUri || null,
        rating: p.rating || null,
        user_ratings_total: p.userRatingCount || 0,
        price_level: priceLevelToNum(p.priceLevel),
        photos,
        photo_attributions: photoAttributions,
        // The SAME key the search results and the map pins carry.
        photo_url: photos[0] || null,
        photo_attribution: photoAttributions[0] || null,
        opening_hours: p.currentOpeningHours || null,
        types: p.types || [],
        location: p.location || null,
        google_maps_url: p.googleMapsUri || null,
        menu_url: null,
        utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
        // Null for an answer cached before the mask asked for it.
        timeZone: placeTimeZone(p),
      },
    },
  };
}

module.exports = router;

// For the hourly timer in server.js: a photo nobody asks for again still has to expire.
module.exports.prunePhotoMemory = prunePhotoMemory;

// Production code must never reset a spending counter.
module.exports.__test = {
  deadPhotoRefs,
  DEAD_PHOTO_REF_TTL_MS,
  MAX_DEAD_PHOTO_REFS,
  rememberDeadPhotoRef,
  // The heal (__tests__/photoHeal.test.js).
  healedPlaces,
  HEALED_PLACE_TTL_MS,
  HEAL_RETRY_TTL_MS,
  HEALED_PHOTO_MAX_AGE_S,
  refusalHoldMs,
  faultHoldMs,
  MAX_HEALED_PLACES,
  rememberHealedPlace,
  isPhotoRefShaped,
  photoInflightSize: () => photoInflight.size,
  healingKeysSize: () => healingKeys.size,
  // Per-address misses, read without spending one.
  photoIpAddresses: () => [...photoIpHits.keys()],
  photoIpHitCount: (ip) => (photoIpHits.get(ip) || []).length,
  VENUE_CACHE_MAX,
  VENUE_CACHE_LOW_WATER,
  PHOTO_MISS_PER_IP_HOURLY,
  PER_USER_HOURLY,
  GLOBAL_DAILY,
  CACHE_TTL,
  setCache,
  getCached,
  venueCacheSize: () => venueCache.size,
  clearVenueCache: () => venueCache.clear(),
  allowPhotoFetch,
  PHOTO_CACHE_TTL,
  MAX_PHOTO_CACHE_BYTES,
  MAX_SINGLE_PHOTO_BYTES,
  photoContentType,
  // The revalidation validator, pinned by __tests__/photoConditional.test.js.
  photoEtag,
  heldPhotoEtag,
  storePhoto,
  touchPhotoCache,
  photoCacheKeys: () => [...photoCache.keys()],
  photoCacheBytes: () => photoCacheBytes,
  getPhotoCached: (k) => photoCache.get(k),
  clearPhotoCache: () => { photoCache.clear(); photoCacheBytes = 0; },
  resetPhotoBudget({ clearIps = true } = {}) {
    if (clearIps) photoIpHits.clear();
  },
  photoCacheKey,
  fetchPhotoOnce,
};

// For callers in this process that want one cached early.
module.exports.warmPhoto = (photoRef, maxWidth, req) =>
  photoFlight(photoRef, maxWidth, photoCacheKey(photoRef, maxWidth), req);

// The shared Places ledger is charged first and can overcount photos; this cannot.
module.exports.photoProxyStatus = () => photoSpendStatus();
