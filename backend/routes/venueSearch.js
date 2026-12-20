const express = require('express');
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
// crowd.js and ai.js so every paid Places fetch draws from the SAME pool
//. allowGlobalPlacesCall is the door for surfaces with no
// authenticated user to charge — here, the public photo proxy.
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
// ONE raw Place Details response per venue, shared with routes/crowd.js. This
// file and that one used to each buy their own copy of the same payload for the
// same place id in the same tick — see the header of services/placeDetailsCache.js
// and the Places section of services/costModel.js. The cache, the in-flight
// coalescing and the field mask for /details all live there now; what stays
// here is the charge and the response shape.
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

// this was `if (size > 5000) photoIpHits.clear()` — the exact
// "one caller can reset shared state for everyone" shape utils/probeBudget.js
// and utils/placesBudget.js both refuse, reachable here by anyone who can show
// up from enough addresses: flood the table past its ceiling and every
// throttled address, your own included, gets a fresh 300/hour. Prune expired
// hits first, then evict LEAST CONSUMED first (a flood entry has one hit; an
// address that has spent its whole allowance is the last to go, so the flood
// cleans up after itself instead of laundering the flooder's counter). Evict
// to a low-water mark, not the ceiling, so a full table does not pay a scan
// and sort on every request.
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

// An earlier change — this map used to carry `detail:` keys too. The details flight now
// lives in services/placeDetailsCache.js, because the request that duplicated
// it arrives at routes/crowd.js and a flight only deduplicates what can see it.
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

// WHERE DEAD NAMES COME FROM. Every URL this proxy serves carries a Google
// photo NAME (photoUrl below; routes/ai.js and routes/publicCrowd.js build the
// same URL), and rows keep that URL long after the search that minted it:
// flocks.venue_photo_url (the plan's venue, copied as-is into a new plan by
// POST /flocks/:id/rerun), the venue cards in messages.venue_data and
// direct_messages.venue_data (and their copies in content_report_evidence),
// dm_pinned_venues.venue_photo_url and venue_profiles.photo_url. Google
// expires names ("the name can expire", Place Photos reference), so the
// chat list's flock tiles asked for names Google answers 400 INVALID_ARGUMENT
// and drew the placeholder bird on every load.
//
//   * its current names come from services/placeDetailsCache.js
//     fetchPlacePhotos: free from a fresh venue-card payload or one already in
//     flight, else ONE photos-only Place Details request, which Google bills as
//     "Place Details Essentials IDs Only": $0, unlimited free usage. It is
//     still charged to the per-address gate and the shared Places ledger
//     before it is sent, as the photo proxy's own unit;
//   * the bytes then come through fetchPhotoOnce like any other photo, so L1,
//     L2, the gates and the photo budget apply to them unchanged, and a
//     current photo some card has already bought costs nothing more.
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

// A Google photo resource name is exactly `places/{place}/photos/{photo}` and
// nothing else. `ref` was bounded only by "at least one character" and was then
// interpolated raw into the /media URL this proxy builds around our API key, so
// a ref carrying `?` or `#` rewrote that URL's query string (dropping the key
// and the size, and turning a paid metadata call into a guaranteed error), extra
// `/` segments reached a different Google path entirely, and an unbounded ref
// became an unbounded photoCache key.
//
// Structural rather than a charset guess, deliberately: the two segments may
// hold whatever alphabet Google mints a photo name from, but they may not add
// path segments, open a query string or fragment, or walk with `..`. Same
// principle as isPlaceIdShaped one route below — a paid Google call must not be
// spent on a string that cannot be a real name.
//
// The photo token is generously bounded (Google mints long ones and a false 400
// here is a missing image on every card); the length only keeps the photoCache
// key finite. The STRUCTURE is what does the work. Every ref this proxy is ever
// asked for was minted by us from `place.photos[].name` — photoUrl() below,
// routes/ai.js and routes/publicCrowd.js all build the same URL — and the repo
// has never called the legacy Places API, so there is no older `photoreference`
// shape to grandfather.
//
// THREE MORE WAYS TO WALK, closed. The /media URL goes through the WHATWG URL
// parser inside fetch, which on an https URL reads `\` as `/`, reads `%2e` and
// `%2e%2e` (any case) as the dot-segments `.` and `..`, and drops tabs and
// newlines before it parses. So `places/ChIJabcdef/photos/a\..\..\..\x` reached
// /v1/places/x/media, and `%2e%2e` and `.\t.` walked the same way: still
// Google's host, never ours, but a path we did not mean to ask for, on our key.
// A segment may therefore hold no backslash, no `%`, and no control or space
// character. Google's names do not use any of them: they are letters, digits,
// `_` and `-` (every fixture under __tests__, and the six expired names logged
// on 2026-11-05).
// eslint-disable-next-line no-control-regex
const PHOTO_REF_RE = /^places\/[^/?#\\%\s\x00-\x1f\x7f]{1,128}\/photos\/[^/?#\\%\s\x00-\x1f\x7f]{1,2048}$/;
function isPhotoRefShaped(ref) {
  if (typeof ref !== 'string' || !PHOTO_REF_RE.test(ref)) return false;
  const segments = ref.split('/');
  return !segments.includes('..') && !segments.includes('.');
}

// All three routes in this file answered this branch with our own internal
// string: "Google Places API key not configured" on /search and /details,
// "API key not configured" on /photo. frontend/src/App.js doVenueSearch renders
// the server's message verbatim in the search dropdown, on purpose (see the
// note above the /search validators), so a user who typed the name of a bar was
// shown a sentence about an environment variable. It is unactionable, and it
// narrates our deployment state to anybody with the app installed.
//
// 503 is the better code for "not configured" and is what routes/emailWebhook.js
// and routes/revenuecat.js use. It cannot be used here yet, because
// frontend/src/services/api.js buildHttpError REPLACES the server's message with
// "Flock's servers are having a moment. Try again in a minute." for every
// RETRYABLE_STATUSES member (502, 503, 504). On this branch that substitution
// would swap an accurate sentence for one that tells the user to wait out a
// minute that changes nothing. 500 is the only 5xx on which this file's copy
// actually reaches the person reading it. Move this to 503 in the SAME change
// that teaches buildHttpError to keep a JSON `error` string it was given.
const SEARCH_OFF = "Venue search is turned off right now. We're on it.";
const DETAILS_OFF = "Venue pages are turned off right now. We're on it.";
// Google no longer has a listing under this venue's id (shapeDetails). Said
// plainly, with no suggestion to retry, because a retry gets the same answer.
const VENUE_GONE = 'This venue is no longer listed on Google, so its details cannot load.';
const PHOTOS_OFF = 'Venue photos are turned off right now. Retrying will not bring them back.';
const UPSTREAM_SICK = 'Venue search is not answering right now. Try again in a moment.';

// The rule the comment above the /search charge already stated and only that
// one call site obeyed: THE WINDOW IS AN HOUR, SO THE SENTENCE MAY NOT SAY
// SECONDS. /details was still answering "Loading venues too fast. Give it a few
// seconds." about the same ledger, so the same user got two different and
// mutually exclusive accounts of the same refusal depending on which request
// happened to be refused first.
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
      // THREE DIFFERENT ANSWERS BEHIND ONE SENTENCE, and one of them was not a
      // rate limit at all. chargePhotoFetch already names which ceiling refused
      // it and this route was discarding that:
      //   day-burst          resets at 00:00 UTC, hours away
      //   month-budget       resets on the 1st, up to a month away
      //   ledger-unavailable is a Postgres fault, not a limit. It fails closed
      //                      on purpose, but answering 429 tells the caller
      //                      they asked too often, which is untrue, and tells
      //                      them to wait out a window that does not exist.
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
    // both legs of the photo proxy are outbound calls with no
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

// All other routes require authentication
router.use(authenticate);

// Every write to this map is behind allowPlacesSearch, one unit per entry
// (runTextSearch charges before it calls and writes exactly one key), so an
// account's writes are its Places allowance and nothing else. It holds only
// `search:` entries now — the `detail:` half moved to
// services/placeDetailsCache.js — which only widens the margin. 30/hour spent around the clock is 720 entries in a day, which
// is less than the cache holds: ONE ACCOUNT CANNOT EVICT THE SHARED WORKING SET
// EVEN BY SPENDING EVERY UNIT IT HAS, ALL DAY. Same shape as
// EVENT_USER_DAILY(400) < EVENT_CACHE_MAX(500) in services/mlPredictor.js and
// VISION_USER_DAILY < VISION_GLOBAL_DAILY in utils/visionBudget.js, and pinned
// the same way by a test that reads PER_USER_HOURLY from placesBudget rather
// than retyping 30.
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

// FIELD MASK. Hoisted out of the fetch call on purpose: it is the most
// expensive one-line decision in this file (a mask decides the Google SKU the
// request is billed at) and it belongs somewhere a reader looks before
// extending it, not buried in a header object. Same shape as
// routes/publicCrowd.js PLACE_FIELDS.
//
// THE DETAILS MASK USED TO LIVE HERE TOO, and it now lives in
// services/placeDetailsCache.js as PLACE_DETAILS_FIELD_MASK — unchanged, field
// for field. It moved because routes/crowd.js was asking Google for a STRICT
// SUBSET of it, for the same place id, in the same tick as this file's own
// /details call, and paying for it. One owner of the payload is what let the
// second call go away. Everything the note below says about tiers applies to
// that mask exactly as it did when it was here.
//
// WHY utcOffsetMinutes IS HERE. It is the venue's own UTC offset, and it is what
// makes POST /api/crowd/batch score each row on the VENUE's wall clock instead
// of the viewer's. That endpoint already reads the field off every item in its
// body — but nothing put it there. These results are where the app's vote list
// comes from, so a venue discovered by search arrived with no offset and
// silently fell back to the caller's hour: an LA bar scored at the viewer's
// 11 PM instead of its own 8 PM, while that same bar's detail card (which
// fetches the offset itself — routes/crowd.js fetchVenueFromGoogle) showed the
// right one. The marketing demo has requested it since it was written.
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
        return res.json(cached);
      }

      let flight = inflight.get(cacheKey);
      if (!flight) {
        // allowPlacesSearch is PER_USER_HOURLY (30) over a ROLLING 60 minutes,
        // not a per-second rate. "Give it a few seconds" was advice that could
        // not work: a user who spent their allowance in a burst waits most of
        // an hour, retries after five seconds on the strength of this line,
        // gets the same refusal, and concludes search is broken rather than
        // rationed. The copy has to describe the limit that actually exists.
        //
        // It is reachable without abuse. Every uncached search is one unit and
        // a pause mid-word fires its own request, so an evening of planning
        // spends them. If real sessions start landing here the answer is the
        // NUMBER, in utils/placesBudget.js, which is a money decision; this is
        // only the sentence being true about whatever the number is.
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
      res.json(out.result);
    } catch (err) {
      // Reached only when THIS handler throws.
      console.error('Venue search error:', err);
      res.status(500).json({ error: 'Venue search hit a problem on our side. Try again in a moment.' });
    }
  }
);

const SHORT_QUERY_CHARACTERS = 5;
const isShortQuery = (q) => typeof q === 'string' && Array.from(q).length < SHORT_QUERY_CHARACTERS;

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
      signal: upstreamSignal('places'), // an earlier change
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

    // Map results to clean venue objects
    const venues = (data.places || []).map(place => {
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
    });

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
  //   * a PAID Place Details call was spent on any string at all, including ids
  //     that cannot be real;
  //   * `place_id` was interpolated raw into the Google URL below, so a `/`,
  //     `?` or `#` in it rewrote the path or the query string of a request
  //     carrying our server-restricted API key — the same escape routes/crowd.js
  //     closed with encodeURIComponent and routes/publicCrowd.js never had;
  //   * there was no max length, so the `detail:` cache key was unbounded.
  // isPlaceIdShaped answers all three (bounded 6-128, [A-Za-z0-9_-] only), and
  // it is the same predicate checkin.js, flocks.js, feedback.js, venueProfile.js,
  // venueDashboard.js, sockets/handlers.js and crowd.js gate on.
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

      // THE CACHE AND THE FLIGHT ARE NOT THIS FILE'S ANY MORE. They moved to
      // services/placeDetailsCache.js so routes/crowd.js could share them: the
      // client fires GET /api/venues/details and GET /api/crowd/:placeId
      // together (App.js openVenueDetail, one Promise.allSettled), so the two
      // used to buy the SAME Enterprise Place Details response twice, from two
      // caches that could not see each other. Now whichever of the two arrives
      // first leads the flight and the other rides it.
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
// caller that is not a route. UNTIL THAT TIMER CALLS IT, the only thing that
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
  // An earlier change — the two sized-against-something numbers and the constants they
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

// Non-consuming read of the photo proxy's own spend, for the admin cost panel
// (routes/admin.js, priced by services/costModel.js). This is the ONE meter in
// the repo that can tell a Place Photos request apart from a Text Search or a
// Place Details request: the shared ledger in utils/placesBudget.js counts calls
// without recording which SKU each one was, and Google prices Photos at $7 per
// 1,000 against $20 and $35 for the other two. Without this split the panel
// could only ever quote a band four times as wide as the real number.
//
// One direction of error remains and it is the safe one: allowGlobalPlacesCall
// is charged just before chargePhotoFetch, so a photo refused by the durable
// budget has still spent a unit of the shared Places day. That makes the SHARED
// ledger able to overcount photos, never this one.
/* One photo, through the route's own path, for callers inside this process that want a
   photo cached before somebody asks for it. */
module.exports.warmPhoto = (photoRef, maxWidth, req) =>
  photoFlight(photoRef, maxWidth, photoCacheKey(photoRef, maxWidth), req);

module.exports.photoProxyStatus = () => photoSpendStatus();
module.exports.photoBudgetLimits = {
  budgetUsdPerYear: PHOTO_BUDGET_USD_PER_YEAR,
  fetchesPerMonth: PHOTO_FETCH_BUDGET_MONTH,
  burstPerDay: PHOTO_FETCH_BURST_PER_DAY,
};
