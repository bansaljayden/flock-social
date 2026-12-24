const express = require('express');
const pool = require('../config/database');
const { query, validationResult } = require('express-validator');
const { authenticate } = require('../middleware/auth');
const { upstreamSignal } = require('../utils/upstream');
// The one shape rule for a Google place id. routes/checkin.js, flocks.js,
// feedback.js, venueProfile.js, venueDashboard.js, sockets/handlers.js and
// routes/crowd.js all gate on this; /details was the last paid Places surface
// that did not (see the block above it).
const { isPlaceIdShaped } = require('../utils/places');
// Google's `timeZone` off a place, as a validated IANA name or null. The same
// read routes/crowd.js makes for the card. See the field mask note below.
const { placeTimeZone } = require('../utils/venueZone');
// One row per place in a search answer.
const { dedupeSearchRows } = require('../utils/searchRowDedupe');
// Google's credit for a photo (author name and profile link, the photo's page on Google
// Maps), which the app has to draw with it.
const { photoCredit } = require('../utils/placePhotoCredit');
// Per-user Places budget: 30/hour fresh calls, 3000/day globally. Shared with
// crowd.js and ai.js so every paid Places fetch draws from the SAME pool. allowGlobalPlacesCall is
// the door for surfaces with no authenticated user to charge — here, the public photo proxy.
const {
  allowPlacesSearch, allowGlobalPlacesCall, placesRetryAfter, globalPlacesRetryAfter,
  PER_USER_HOURLY, GLOBAL_DAILY,
} = require('../utils/placesBudget');
// Free outage detection, counted beside the spend it cannot see: a refused call costs
// nothing, so the money watch stays quiet through a total outage.
const { recordPlacesResult } = require('../utils/placesHealth');
const {
  waitPhrase, refusalBody, retryAfterSeconds, resetsAtISO,
  msUntilUtcMidnight, msUntilUtcMonthStart,
} = require('../utils/retryAfter');
// One raw Place Details response per venue, shared with routes/crowd.js. The cache, the in-flight
// sharing and the /details field mask live in services/placeDetailsCache.js; the charge and the
// response shape are here.
const {
  willCostUpstreamCall, fetchPlaceDetails,
  // The photo proxy's heal reads a place's current photo names from the same
  // module: a cached payload when there is one, else a photos-only ask. See
  // healDeadPhoto below and PLACE_PHOTOS_FIELD_MASK there.
  photosLookupWillCost, fetchPlacePhotos,
} = require('../services/placeDetailsCache');
// A glyph tapped on the Discover map, turned into a place id with one free
// IDs-only Text Search. The cost note and the match rule live in that file.
const { lookupPoiPlace, normalizePoiName } = require('../services/poiPlaceResolver');
const { placesOnFlockNear } = require('../services/venuesOnFlock');
const { nightsNear } = require('../services/nightsNear');
const { listedNightsAt, listedPlace, nightsOfOwners } = require('../services/listedNights');
const { upcomingVenueEvents } = require('../services/upcomingVenueEvents');
const { venueEventIsOver21, viewerKnownOver21 } = require('../utils/over21');
const { activeDealsForVenues, leadDeals } = require('../utils/venueDeals');
// The photo cache and the photo money, both durable, both in Postgres.
const {
  PHOTO_CACHE_TTL_MS, photoCacheKey, readStoredPhoto, writeStoredPhoto,
  chargePhotoFetch, refundPhotoFetch, photoSpendStatus,
  PHOTO_FETCH_BUDGET_MONTH, PHOTO_FETCH_BURST_PER_DAY, PHOTO_BUDGET_USD_PER_YEAR,
} = require('../services/photoStore');

const router = express.Router();

const API_KEY = process.env.GOOGLE_PLACES_API_KEY;

// The two limits on the UNAUTHENTICATED photo proxy, and which job each one has.
const photoIpHits = new Map();
// A person opening the app sees a few dozen venue cards, and on every subsequent load
// those are hits, which are free and uncounted.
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

// Expired hits first, then the least used, down to a low-water mark so a full table does not sort
// on every request. Never a clear: that would give every throttled address, the caller's own
// included, a fresh hour.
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

// Places photos are the largest single line in this project's real spend, and this cache
// is the only thing standing between a venue card and a billed Google call.
const PHOTO_CACHE_TTL = PHOTO_CACHE_TTL_MS;
// The cap is in BYTES now, because the entry count never bounded anything.
const MAX_PHOTO_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_SINGLE_PHOTO_BYTES = 2 * 1024 * 1024;
// Ten percent of headroom means that scan runs once per ~3 MB of new photos instead.
const PHOTO_CACHE_LOW_WATER = Math.floor(MAX_PHOTO_CACHE_BYTES * 0.9);
// In-memory photo cache (avoids re-fetching from Google on every page load).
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

  // Expired entries first: they are free to drop and dropping them may be
  // enough. Then least recently used until the budget is met.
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

// Drop one entry and keep the byte counter honest.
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

// The durable tier honours that on a timer — server.js runs prunePhotoStore() hourly, and
// its comment there calls the deletion a terms obligation in as many words.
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

// Every photo URL this proxy serves holds a Google photo name, and plans, venue cards and pins keep
// that URL after Google has expired the name and answers 400 for it.
// A dead name is replaced from the place's current ones (services/placeDetailsCache.js
// fetchPlacePhotos): a cached venue card, or one photos-only Place Details request, which Google
// bills at $0 and this app still charges to the per-address gate and the Places ledger. The bytes
// then come through fetchPhotoOnce like any other photo.
const HEALED_PLACE_TTL_MS = DEAD_PHOTO_REF_TTL_MS;
const HEAL_RETRY_TTL_MS = 60 * 60 * 1000;
const MAX_HEALED_PLACES = 5000;
// Places (New) lists at most ten photos for a place, so ten skips cover them all.
const MAX_HEAL_SKIPS = 10;
// placeId -> { keys: { 160, 400 } | null, until, faults, skips, keepUntil }.
const healedPlaces = new Map();
const healingKeys = new Set(); // cache keys of the flights healing right now

// `places/{placeId}/photos/{photo}` -> placeId, or null when that segment is not
// shaped like a place id (utils/places.js), so nothing else is ever looked up.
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

// Hold the place for `ttlMs`, carrying its fault streak unless told otherwise,
// and its skips always.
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

// The flight for `cacheKey` if a heal may wait on it, or null. One that is
// healing may be the waiter itself, or waiting on it.
function joinableFlight(cacheKey) {
  return healingKeys.has(cacheKey) ? null : (photoInflight.get(cacheKey) || null);
}

// What Google said, bounded, for the log. The body is JSON with an
// error.message on a 400; anything else is still worth a glance.
async function googleErrorText(res) {
  try {
    if (typeof res.text !== 'function') return '';
    // Google's error bodies are a few hundred bytes of JSON; the slice is for
    // the log line, not a defence, since the only upstream here is Google.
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

// A photo name is exactly places/{place}/photos/{photo}, and it goes into a URL that carries our
// key. A segment may not hold a slash, a query, a fragment, a backslash, a percent sign or a
// space, because the URL parser reads some of those as a way out of the path.
const PHOTO_REF_RE = /^places\/[^/?#\\%\s\x00-\x1f\x7f]{1,128}\/photos\/[^/?#\\%\s\x00-\x1f\x7f]{1,2048}$/;
function isPhotoRefShaped(ref) {
  if (typeof ref !== 'string' || !PHOTO_REF_RE.test(ref)) return false;
  const segments = ref.split('/');
  return !segments.includes('..') && !segments.includes('.');
}

// Said when the Places key is missing. The app shows the server's message as it stands, so it must
// not name an environment variable. 500 and not 503, because services/api.js buildHttpError
// replaces a 503's message with "try again in a minute", which would be false here.
const SEARCH_OFF = "Venue search is turned off right now. We're on it.";
const DETAILS_OFF = "Venue pages are turned off right now. We're on it.";
// Google no longer has a listing under this venue's id (shapeDetails). Said
// plainly, with no suggestion to retry, because a retry gets the same answer.
const VENUE_GONE = 'This venue is no longer listed on Google, so its details cannot load.';
const PHOTOS_OFF = 'Venue photos are turned off right now. Retrying will not bring them back.';
const UPSTREAM_SICK = 'Venue search is not answering right now. Try again in a moment.';

// The window is an hour, so the sentence may not say seconds.
function placesRefusal(res, userId, copy, cost = 1) {
  const { leg, ms } = placesRetryAfter(userId, cost);
  if (leg === 'global-day') return res.status(429).json(refusalBody(res, ms, copy.day(waitPhrase(ms))));
  // Not a window at all: an unidentifiable caller is refused every time, so
  // there is nothing honest to say about coming back later.
  if (leg === 'identity') return res.status(429).json({ error: copy.signedOut });
  return res.status(429).json(refusalBody(res, ms, copy.hour(waitPhrase(ms))));
}

// Photo proxy — streams image bytes through our server so the browser
// never has to follow a cross-origin redirect (avoids CORP / 401 blocks).
router.get('/photo',
  query('ref').trim().isLength({ min: 1 }).withMessage('Photo ref is required')
    .bail()
    .custom(isPhotoRefShaped).withMessage('Photo ref is not a valid photo name'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      // The validator's own message, so "missing" and "not a photo name" are
      // distinguishable in a log instead of both reading as "Missing photo ref".
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      if (!API_KEY) return res.status(500).json({ error: PHOTOS_OFF });

      const photoRef = req.query.ref;
      const requested = parseInt(req.query.maxwidth) || 400;
      const maxWidth = requested <= 200 ? 160 : 400;
      // Google's Place Photos reference says in terms "You cannot cache a photo name",
      // and this key is written to a database row, so it must not BE the name.
      const cacheKey = photoCacheKey(photoRef, maxWidth);

      const heldTag = heldPhotoEtag(req.headers['if-none-match'], cacheKey);
      if (heldTag) {
        setPhotoCacheHeaders(res, heldTag);
        return res.status(304).end();
      }

      // Free, and the only tier that costs nothing at all to consult.
      const cached = readPhotoMemory(cacheKey);
      if (cached) return sendPhoto(res, cached, cacheKey);

      // Everything past L1 rides ONE flight per key: the L2 database read, the gates, and
      // the Google call.
      const out = await photoFlight(photoRef, maxWidth, cacheKey, req, { heal: true });
      if (out.status !== 200) {
        // The header, not only the body.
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

// This route echoed an upstream `Content-Type` verbatim onto a response served from the
// API origin, with no `X-Content-Type-Options`.
const ALLOWED_PHOTO_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif',
]);
function photoContentType(raw) {
  // Parameters (`; charset=...`) are not part of the type and have no meaning
  // on an image; drop them rather than trying to validate them.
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
    // A stamp from the future was not minted here; one from outside the window
    // is exactly the copy that has to be looked at again.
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
    // No fetch time, no tag of ours: Express then falls back to its own
    // body-hash ETag, which is what every photo carried before.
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

// The worker behind the photo proxy. Never rejects: resolves to
// { status: 200, buffer, contentType, ts } or { status, error }, so a failure
// reaches every coalesced waiter as the same clean response and is never
// written to photoCache — only a real image is.
async function fetchPhotoOnce(photoRef, maxWidth, cacheKey, req, { heal = false } = {}) {
  try {
    // Step 0: L2, the durable cache in Postgres.
    const stored = await readStoredPhoto(cacheKey);
    if (stored) {
      storePhoto(cacheKey, stored);
      // `ts` is when this copy was bought, carried so the ETag can say so.
      return { status: 200, buffer: stored.buffer, contentType: stored.contentType, ts: stored.ts };
    }

    // Step 0-and-a-half: a name Google already refused today.
    if (isDeadPhotoRef(photoRef)) return heal ? healInFlight(cacheKey, photoRef, maxWidth, req) : PHOTO_GONE;

    // Step 0a: the abuse gate. Per address, on MISSES only, so one script cannot
    // spend a budget everyone draws on. Nothing about money is decided here.
    if (!allowPhotoFetch(req)) {
      const ms = photoFetchRetryMs(req);
      return {
        status: 429,
        retryMs: ms,
        error: `A lot of new photos have loaded from here in the last hour. New ones come back ${waitPhrase(ms)}. Photos already loaded keep showing.`,
      };
    }

    // Step 0b: the shared paid-Places ledger.
    if (!allowGlobalPlacesCall(1, { photo: true })) {
      // A shared UTC-day ceiling, not this address's doing, so the sentence
      // does not describe the caller as having done anything.
      const ms = globalPlacesRetryAfter(1).ms || msUntilUtcMidnight();
      return {
        status: 429,
        retryMs: ms,
        error: `Flock has reached its venue lookup limit for the day. New photos come back ${waitPhrase(ms)}. Photos already loaded keep showing.`,
      };
    }

    // A real count of billable Google fetches, in Postgres, derived from one annual
    // dollar figure and surviving deploys and instances.
    const charge = await chargePhotoFetch();
    if (!charge.allowed) {
      // Each ceiling has its own answer. day-burst resets at 00:00 UTC and month-budget on the 1st.
      // ledger-unavailable is a database fault, not a limit, so it is a 503 and never says "too
      // often".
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

    // Step 1: ask Google for the actual CDN url (JSON response)
    const metaUrl = `https://places.googleapis.com/v1/${photoRef}/media?maxWidthPx=${maxWidth}&key=${API_KEY}&skipHttpRedirect=true`;
    // Both legs of the photo proxy are outbound calls with no
    // deadline of their own — see utils/upstream.js.
    const PHOTOS = { leg: 'photos' };
    let metaRes;
    try {
      metaRes = await fetch(metaUrl, { signal: upstreamSignal('places') });
    } catch (err) {
      recordPlacesResult(false, 'unreachable', PHOTOS);
      throw err;
    }
    if (!metaRes.ok) {
      // The ref's length rides along with its prefix: a name Google rejects is usually a
      // truncated or stale one, and sixty characters of prefix cannot show which.
      const why = await googleErrorText(metaRes);
      console.error('[Photo Proxy] Google API error:', metaRes.status, 'for ref:', photoRef.slice(0, 60),
        `(${photoRef.length} chars)`, why);
      if (googleSaysNameIsBad(metaRes.status, why)) {
        recordPlacesResult(true, null, PHOTOS);
        rememberDeadPhotoRef(photoRef);
        return heal ? healInFlight(cacheKey, photoRef, maxWidth, req) : PHOTO_GONE;
      }
      recordPlacesResult(false, `HTTP ${metaRes.status}`, PHOTOS);
      // A quota refusal (429) or a key or billing refusal (403) is Google saying no
      // before doing anything, and it bills nothing, so the charge taken above goes back.
      if (metaRes.status === 429 || metaRes.status === 403) await refundPhotoFetch(charge.day);
      return { status: 502, error: 'That photo is not loading right now. Try again in a moment.' };
    }
    const meta = await metaRes.json();
    if (!meta.photoUri) {
      // Google answered; it simply has no image for this name. `noImage` lets
      // the heal tell this final answer from a fault (healDeadPhoto).
      recordPlacesResult(true, null, PHOTOS);
      console.error('[Photo Proxy] No photoUri in response for ref:', photoRef.slice(0, 60));
      return { status: 404, noImage: true, error: 'Photo not found' };
    }

    // Step 2: fetch the actual image bytes from the CDN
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

    // Step 3: cache and return the image bytes
    const buffer = Buffer.from(await imgRes.arrayBuffer());
    const contentType = imgRes.headers.get('content-type') || 'image/jpeg';

    // L1 is byte-budgeted and least-recently-used (see MAX_PHOTO_CACHE_BYTES above); L2
    // is what makes the purchase outlive this container.
    const ts = Date.now();
    storePhoto(cacheKey, { buffer, contentType, ts });
    if (buffer.length <= MAX_SINGLE_PHOTO_BYTES) writeStoredPhoto(cacheKey, { buffer, contentType });

    return { status: 200, buffer, contentType, ts };
  } catch (err) {
    console.error('[Photo Proxy] Error:', err.message, '| ref:', photoRef.slice(0, 60));
    return { status: 500, error: 'That photo could not be loaded. Try again in a moment.' };
  }
}

// What a heal answers with: the bytes, marked so sendPhoto gives them a day's
// Cache-Control instead of 30 days of `immutable` (setHealedPhotoHeaders).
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

// A healed place's current photo, from the tiers that cost nothing: L1, a purchase
// already in flight that is not itself healing, then L2.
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

// The current photo's purchase: the ordinary flight for its key, joined when one is
// already buying it and started without `heal` when none is.
function healPurchase(photoRef, cacheKey, req) {
  if (healingKeys.has(cacheKey)) return null;
  return photoFlight(photoRef, HEAL_WIDTH, cacheKey, req);
}

// Answer a name Google has refused with the same place's CURRENT first photo, or
// PHOTO_GONE.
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
      // The same two gates the metadata call passes. The unit is marked as
      // the photo proxy's: the SKU is $0, and the cost panel prices every
      // unmarked unit as Enterprise Place Details or Text Search.
      if (!allowPhotoFetch(req) || !allowGlobalPlacesCall(1, { photo: true })) return PHOTO_GONE;
      rememberHealedPlace(placeId, null);
    }
    const out = await fetchPlacePhotos(placeId);
    if (!out.ok) return PHOTO_GONE;

    // Read without changing the list, which may be a cached payload's own array, or a
    // flight's shared answer.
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

// GET /api/venues/public-name/:placeId, before the sign-in gate: the name a venue goes by and what
// is on there next, for the website's /plan/<place id> page, which a stranger opens from the venue's
// QR code. An unchecked claim's name is the claimant's word, so a place no verified account holds
// goes by what flockcorp.com/tonight and /new-years-eve say of it, or by nothing. No Places call.
// daytime and afternoon tell the start form which hours to offer; neither means the evening ones.
// Nobody here has said their age, so an event or a deal about drinks is left out.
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
    const kind = rows[0]?.category;
    const events = listed ? forAnybody(listedNightsAt(placeId)) : await publicEvents(placeId);
    const deal = listed ? undefined : await publicDeal(placeId);
    return res.json({
      name,
      ...(DAYTIME_KINDS.has(kind) ? { daytime: true } : {}),
      ...(AFTERNOON_KINDS.has(kind) ? { afternoon: true } : {}),
      ...(events.length > 0 ? { events } : {}),
      ...(deal ? { deal } : {}),
    });
  } catch (err) {
    console.error('Venue public name error:', err);
    return res.status(500).json({ error: 'Could not load this venue' });
  }
});

// GET /api/venues/public-nights, before the sign-in gate too: what the owners of the places on
// flockcorp.com/tonight and /new-years-eve have changed since those pages were built.
router.get('/public-nights', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    return res.json({ places: await nightsOfOwners() });
  } catch (err) {
    console.error('Owners nights error:', err);
    return res.status(500).json({ error: 'Could not load these nights' });
  }
});

// All other routes require authentication
router.use(authenticate);

// GET /api/venues/nights?lat=40.6&lng=-75.4: what is on near a point in the coming week, for the
// Nest. The app rounds the point to a tenth of a degree. No Places call. An event about drinks shows
// only when we know the viewer is 21.
router.get('/nights',
  [
    query('lat').isFloat({ min: -90, max: 90 }).withMessage('That spot is not on the map.'),
    query('lng').isFloat({ min: -180, max: 180 }).withMessage('That spot is not on the map.'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const at = { lat: Number(req.query.lat), lng: Number(req.query.lng) };
      if (!Number.isFinite(at.lat) || !Number.isFinite(at.lng)) return res.status(400).json({ error: 'That spot is not on the map.' });
      let nights = await nightsNear(at, { viewerId: req.user.id });
      if (nights.some(venueEventIsOver21) && !(await viewerKnownOver21(pool, req.user.id))) {
        nights = nights.filter((e) => !venueEventIsOver21(e));
      }
      return res.json({ nights });
    } catch (err) {
      console.error('Nights near a point error:', err);
      return res.status(500).json({ error: 'Could not load what is on near you' });
    }
  });

// Every write to this map is behind allowPlacesSearch, one unit per entry, so one account spending
// its 30 an hour all day writes 720 entries, fewer than the cache holds, and cannot evict the
// shared set. A test reads PER_USER_HOURLY from placesBudget to keep it so.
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
  // Evict old entries if cache grows too large
  if (venueCache.size > VENUE_CACHE_MAX) {
    const now = Date.now();
    for (const [k, v] of venueCache) {
      if (now - v.ts > CACHE_TTL) venueCache.delete(k);
    }
    // Fresh-but-oversized: evict oldest, down to a low-water mark rather than
    // to exactly the ceiling. Stopping at the ceiling makes a full cache pay a
    // full scan on every write, which is a CPU lever; same rule as
    // utils/probeBudget.js and routes/publicCrowd.js.
    while (venueCache.size > VENUE_CACHE_LOW_WATER) {
      venueCache.delete(venueCache.keys().next().value);
    }
  }
}

// So the fix for "the detail sheet asked for 600 and got 400" is NOT to add 600
// to the snap set. That would give every venue a second cache key, a second
// row, and a second billable Google fetch, for a photo already bought. The
// photo proxy is the largest single line in this project's real spend (see
// services/photoStore.js). If a bigger detail image is ever genuinely wanted,
// change the 400 rather than adding a size next to it.
function photoUrl(photoName, maxWidth = 400) {
  return `/api/venues/photo?ref=${encodeURIComponent(photoName)}&maxwidth=${maxWidth}`;
}

// The field mask decides what Google bills for a search. utcOffsetMinutes is here so each result
// is scored on the venue's clock, not the reader's.
const SEARCH_FIELD_MASK = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.rating',
  'places.userRatingCount', 'places.priceLevel', 'places.photos', 'places.types',
  'places.currentOpeningHours', 'places.location', 'places.utcOffsetMinutes',
  'places.timeZone',
].join(',');

// Map price level enum to numeric
function priceLevelToNum(priceLevel) {
  const map = {
    'PRICE_LEVEL_FREE': 0,
    'PRICE_LEVEL_INEXPENSIVE': 1,
    'PRICE_LEVEL_MODERATE': 2,
    'PRICE_LEVEL_EXPENSIVE': 3,
    'PRICE_LEVEL_VERY_EXPENSIVE': 4,
  };
  return map[priceLevel] ?? null;
}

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
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      // `?name=a&name=b` arrives as an array, and so can either coordinate. Only
      // scalars reach the lookup, and nothing malformed costs a unit.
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

// GET /api/venues/search?query=restaurants+wildwood&location=lat,lng
router.get('/search',
  [
    // A message that contradicts what the user can see on screen is worse than a generic
    // one.
    query('query').trim()
      .isLength({ min: 1 }).withMessage('Search query is required')
      .isLength({ max: 80 }).withMessage('That search is too long. Try just the name of the place.'),
    query('location').optional().trim(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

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

      // Location: "lat,lng", parsed ONCE and snapped to the same 2-decimal grid (~1.1 km)
      // the cache key has always used.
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
        // allowPlacesSearch is PER_USER_HOURLY over a rolling 60 minutes, so the sentence says that
        // and not "give it a few seconds". Every uncached search is one unit, and a pause in the
        // middle of a word sends its own.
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
    // camelCase on purpose: this is the exact key POST /api/crowd/batch
    // whitelists off each body item, so the client forwards it untouched.
    utcOffsetMinutes: place.utcOffsetMinutes != null ? place.utcOffsetMinutes : null,
    // The venue's IANA zone as a plain name ("America/New_York"), under the key the
    // batch whitelists, or null when Google sends none.
    timeZone: placeTimeZone(place),
  };
}

// The app's own two searches for what is around a person. Typed words get Google's answer alone.
const AROUND_ME_SEARCHES = new Set(['popular restaurants cafes bars fast food', 'fun activities for groups']);
// Verified venues near the point join after Google's first ten, so they never lead the list, and it
// stays at the twenty the app asks for crowd levels on.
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

// The worker behind GET /search.
async function runTextSearch(searchQuery, coarse, cacheKey) {
  try {
    // Use Places API (New) - Text Search
    const body = { textQuery: searchQuery };
    if (coarse) {
      body.locationBias = {
        circle: { center: { latitude: coarse.lat, longitude: coarse.lng }, radius: 20000.0 }
      };
      // Nearest first for a short query (SHORT_QUERY_CHARACTERS has why). Only
      // with a location: with none there is nothing to measure from.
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

    // Please pass a valid API key.", "Requests to this API ...
    if (data && data.error) {
      console.error('Places API error:', data.error.status, data.error.message);
      recordPlacesResult(false, `error body ${data.error.status || ''}`.trim());
      return { status: 502, error: UPSTREAM_SICK };
    }

    // The guards are the same three, in the same order, for the same reasons.
    if (httpStatus < 200 || httpStatus >= 300) {
      console.error('Places text search HTTP', httpStatus, 'with no error body');
      recordPlacesResult(false, `HTTP ${httpStatus}`);
      return { status: 502, error: UPSTREAM_SICK };
    }
    // A 200 whose body is not an object at all, or whose `places` is present and is not a
    // list.
    if (!data || typeof data !== 'object' || (data.places !== undefined && !Array.isArray(data.places))) {
      console.error('Places text search returned a body with no usable places list');
      recordPlacesResult(false, 'malformed body');
      return { status: 502, error: UPSTREAM_SICK };
    }

    const venues = (data.places || []).map(searchRow);

    recordPlacesResult(true);
    // One row per place, before the answer is cached (utils/searchRowDedupe.js):
    // "tor" listed Tor Chimney & Fireplace twice in one answer.
    const rows = dedupeSearchRows(venues);
    const result = { venues: rows, total: rows.length };
    setCache(cacheKey, result);
    return { status: 200, result };
  } catch (err) {
    // frontend/src/services/api.js retries every GET that answers 502, 503 or
    // 504, twice, with backoff (RETRYABLE_STATUSES). Each of those retries is
    // a fresh request to this route, which is a fresh utils/placesBudget.js
    // charge and a fresh PAID Google call, because a failure is never cached.
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    console.error('Venue search upstream failure:', err && err.name, err && err.message);
    if (timedOut) {
      return { status: 500, error: 'Venue search took too long to answer. Try that again in a moment.' };
    }
    return { status: 502, error: UPSTREAM_SICK };
  }
}

// GET /api/venues/details?place_id=xxx - Get full details for a venue
router.get('/details',
  // isPlaceIdShaped (6 to 128 characters, [A-Za-z0-9_-]) before anything else: the id goes into a
  // paid Place Details URL that carries our API key, and into the `detail:` cache key.
  query('place_id').trim()
    .isLength({ min: 1, max: 200 }).withMessage('place_id is required')
    .bail()
    .custom((v) => isPlaceIdShaped(v)).withMessage('place_id is not a valid place id'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      if (!API_KEY) {
        console.error('Venue details unavailable: GOOGLE_PLACES_API_KEY is unset');
        return res.status(500).json({ error: DETAILS_OFF });
      }

      const placeId = req.query.place_id;

      // The cache and the in-flight sharing live in services/placeDetailsCache.js. The app asks for
      // GET /api/venues/details and GET /api/crowd/:placeId together, so whichever arrives first
      // pays and the other shares its answer.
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

// GET /details's PROJECTION of the shared raw payload. Pure: same Places
// response in, same body out, no I/O and no cached state of its own — which is
// what makes it safe for the raw entry to be shared with a consumer that
// projects different fields from it (routes/crowd.js fetchVenueFromGoogle).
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
    // 'unconfigured' is not a failure of Google's and it is not transient, so it may not
    // wear the sentence that says to try again.
    if (out.kind === 'unconfigured') {
      console.error('Venue details unavailable:', out.message);
      return { status: 500, error: DETAILS_OFF };
    }
    // Everything else is a transport failure, a timeout, or a body that was not
    // a place. "Failed to get venue details" told the user nothing and told an
    // operator nothing either, so the words change here.
    console.error('Venue details upstream failure:', out.message);
    return { status: 500, error: 'That venue is not loading right now. Try again in a moment.' };
  }
  const p = out.place;
  const shown = (p.photos || []).slice(0, 5);
  const photos = shown.map(photo => photoUrl(photo.name, 600));
  // One credit per photo, index for index, null where Google sent none. The
  // sheet draws the credit of whichever photo is on screen.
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
        // Same key the batch endpoint whitelists, same nullability. See the
        // field mask note above.
        utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
        // And the zone, the same way. Null for a payload cached before the
        // details mask asked for it.
        timeZone: placeTimeZone(p),
      },
    },
  };
}

module.exports = router;

// The heap half of the photo expiry, for the hourly timer in server.js that
// already runs prunePhotoStore() for the Postgres half. Exported the way
// routes/stories.js exports purgeExpiredStories, and for the same reason: an
// expiry that has to happen whether or not anybody asks for a photo needs a
// caller that is not a route. Until that timer calls it, the only thing that
// empties L1 of expired bytes is a read of that exact key or a 32 MB cache.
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
  placeIdOfPhotoRef,
  isPhotoRefShaped,
  photoInflightSize: () => photoInflight.size,
  healingKeysSize: () => healingKeys.size,
  // Per-address misses, read without spending one.
  photoIpAddresses: () => [...photoIpHits.keys()],
  photoIpHitCount: (ip) => (photoIpHits.get(ip) || []).length,
  // The two sized-against-something numbers and the constants they
  // are sized against, so the inequalities are pinned from one source.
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

// A photo through the route's own path, for callers in this process that want one cached before
// somebody asks for it.
module.exports.warmPhoto = (photoRef, maxWidth, req) =>
  photoFlight(photoRef, maxWidth, photoCacheKey(photoRef, maxWidth), req);

// What the photo proxy has spent, for the admin cost panel. The shared Places ledger is charged
// before this one, so it can overcount photos; this one cannot.
module.exports.photoProxyStatus = () => photoSpendStatus();
module.exports.photoBudgetLimits = {
  budgetUsdPerYear: PHOTO_BUDGET_USD_PER_YEAR,
  fetchesPerMonth: PHOTO_FETCH_BUDGET_MONTH,
  burstPerDay: PHOTO_FETCH_BURST_PER_DAY,
};
