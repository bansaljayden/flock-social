const express = require('express');
const { param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { getWeather } = require('../services/weatherService');
const mlPredictor = require('../services/mlPredictor');
const { upstreamSignal } = require('../utils/upstream');
const { isPlaceIdShaped } = require('../utils/places');
const { allowGlobalPlacesCall, GLOBAL_DAILY } = require('../utils/placesBudget');
const { recordPlacesResult, isPlaceNotFoundAnswer } = require('../utils/placesHealth');
const { setRetryAfter, msUntilUtcMidnight } = require('../utils/retryAfter');
const { weekdayOffset, venueLocalNow, hedgeLabel, NO_CURVE_FALLBACK_METHOD } = require('../services/crowdEngine');
const { placeTimeZone } = require('../utils/venueZone');
// When the hour's live readings are in, for the badge cache below.
const { readingsExpiry, secondsUntilReadingsExpiry } = require('../utils/liveReadingsClock');
const { priceLevelToNum } = require('../utils/priceLevel');

const router = express.Router();

// Not behind the forecast gate: one word for right now, on a verified venue's own site.

const GOOGLE_KEY = process.env.GOOGLE_PLACES_API_KEY;

const cache = new Map();
const TTL = 15 * 60 * 1000;
const BADGE_CACHE_MAX = 500;
const BADGE_CACHE_LOW_WATER = Math.floor(BADGE_CACHE_MAX * 0.9);

function getBadge(placeId) {
  const hit = cache.get(placeId);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) { cache.delete(placeId); return null; }
  return hit.svg;
}

// `madeAt` is when the request began, so a badge scored just before a boundary still ends there.
function setBadge(placeId, svg, madeAt = Date.now()) {
  cache.delete(placeId);
  const ts = Math.min(madeAt, Date.now());
  cache.set(placeId, { ts, svg, expiresAt: readingsExpiry(ts, TTL) });
  if (cache.size <= BADGE_CACHE_MAX) return;
  const now = Date.now();
  for (const [k, v] of cache) if (now >= v.expiresAt) cache.delete(k);
  if (cache.size <= BADGE_CACHE_MAX) return;
  while (cache.size > BADGE_CACHE_LOW_WATER) cache.delete(cache.keys().next().value);
}

// The Cache-Control a badge is served with: what its cached copy has left.
function badgeCacheControl(placeId) {
  const hit = cache.get(placeId);
  return `public, max-age=${hit ? secondsUntilReadingsExpiry(hit.ts, TTL, Date.now()) : 0}`;
}

// Nobody is signed in, so an address has its own limit and this route its own share of the day.
// Expired first, then the least used, so a flood evicts its own counters.
const ANON = Object.freeze({ anonymous: true });

const BADGE_IP_HOURLY = 120;
const BADGE_IP_WINDOW_MS = 3600_000;
const BADGE_DAILY = 600;
const BADGE_IP_MAX_ENTRIES = 5000;
const BADGE_IP_LOW_WATER = Math.floor(BADGE_IP_MAX_ENTRIES * 0.9);
const badgeIpHits = new Map(); // ip -> [timestamps]
let badgeDayKey = new Date().toISOString().slice(0, 10);
let badgeDayCount = 0;

function evictBadgeIpHits(now) {
  for (const [k, v] of badgeIpHits) {
    const live = v.filter((t) => now - t < BADGE_IP_WINDOW_MS);
    if (live.length === 0) badgeIpHits.delete(k);
    else if (live.length !== v.length) badgeIpHits.set(k, live);
  }
  if (badgeIpHits.size <= BADGE_IP_MAX_ENTRIES) return;
  const byConsumption = [...badgeIpHits.entries()].sort((a, b) => a[1].length - b[1].length);
  for (const [k] of byConsumption) {
    if (badgeIpHits.size <= BADGE_IP_LOW_WATER) break;
    badgeIpHits.delete(k);
  }
}

// True when this address may pay for one badge MISS.
function badgeRetryMs(req) {
  const today = new Date().toISOString().slice(0, 10);
  if (today === badgeDayKey && badgeDayCount >= BADGE_DAILY) return msUntilUtcMidnight();
  const now = Date.now();
  const hits = (badgeIpHits.get(req.ip || 'unknown') || []).filter((t) => now - t < BADGE_IP_WINDOW_MS);
  if (hits.length < BADGE_IP_HOURLY) return 0;
  return Math.max(1, hits[hits.length - BADGE_IP_HOURLY] + BADGE_IP_WINDOW_MS - now);
}

// Only a verified venue reaches Google, so chargeBadgeDay is spent after that check.
function allowBadgeMiss(req) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== badgeDayKey) { badgeDayKey = today; badgeDayCount = 0; }
  if (badgeDayCount >= BADGE_DAILY) return false;

  const now = Date.now();
  const ip = req.ip || 'unknown';
  const hits = (badgeIpHits.get(ip) || []).filter((t) => now - t < BADGE_IP_WINDOW_MS);
  if (hits.length >= BADGE_IP_HOURLY) return false;
  hits.push(now);
  badgeIpHits.set(ip, hits);
  if (badgeIpHits.size > BADGE_IP_MAX_ENTRIES) evictBadgeIpHits(now);
  return true;
}

// For a miss that goes on to a paid call.
function chargeBadgeDay() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== badgeDayKey) { badgeDayKey = today; badgeDayCount = 0; }
  if (badgeDayCount >= BADGE_DAILY) return false;
  badgeDayCount++;
  return true;
}

const LABEL_COLORS = {
  // label -> [dot, text] on the cream badge.
  Quiet: ['#22c55e', 'Quiet right now'],
  'Not Busy': ['#22c55e', 'Quiet right now'],
  Steady: ['#f59e0b', 'Steady for this spot'],
  Moderate: ['#f59e0b', 'Steady for this spot'],
  Busy: ['#f59e0b', 'Busy for this spot'],
  Packed: ['#ef4444', 'Packed right now'],
  'Very Busy': ['#ef4444', 'Packed right now'],
};

function venueLocalTime(lat, lng, now = new Date(), timeZone = null) {
  // From its zone, else estimated from the longitude.
  const zoned = timeZone ? venueLocalNow(null, now, timeZone) : null;
  const offsetHours = zoned && Number.isFinite(zoned.utcOffsetMinutes)
    ? zoned.utcOffsetMinutes / 60
    : Math.max(-12, Math.min(14, Math.round((Number(lng) || 0) / 15)));
  const wallMs = now.getTime() + offsetHours * 3600 * 1000;
  const asIfUtc = new Date(wallMs);
  const localHour = asIfUtc.getUTCHours();
  const localDay = asIfUtc.getUTCDay();

  // Shifted, so getDay() and getHours() read as the venue's, as in routes/crowd.js.
  const scoreTime = new Date(now);
  scoreTime.setDate(scoreTime.getDate() + weekdayOffset(scoreTime.getDay(), localDay));
  scoreTime.setHours(localHour, 0, 0, 0);
  return { localHour, localDay, offsetHours, scoreTime };
}

// `live: false` for a typical level, so the spoken label does not call it live.
function svgBadge(text, dotColor, { live = true } = {}) {
  // Simple pill: dot + status + wordmark. Width fits the text loosely.
  const width = 150 + text.length * 6;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="36" role="img" aria-label="${text} - ${live ? 'live from' : 'from'} Flock">
  <rect width="${width}" height="36" rx="18" fill="#f1ede0" stroke="#16283d" stroke-opacity="0.15"/>
  <circle cx="20" cy="18" r="5" fill="${dotColor}"/>
  <text x="33" y="23" font-family="Georgia, 'Times New Roman', serif" font-size="14" font-weight="600" fill="#16283d">${text}</text>
  <text x="${width - 12}" y="23" text-anchor="end" font-family="-apple-system, 'Segoe UI', sans-serif" font-size="11" font-weight="700" fill="#2d5a87">Flock</text>
</svg>`;
}

router.get('/:placeId.svg',
  param('placeId').trim().isLength({ min: 4, max: 300 }),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).send('');
      const placeId = req.params.placeId;

      // Cannot match a row, so it saves the query. An unknown venue gets the same 404.
      if (!isPlaceIdShaped(placeId)) return res.status(404).send('');

      // What the cached copy's expiry counts from.
      const startedAt = Date.now();
      const cachedSvg = getBadge(placeId);
      if (cachedSvg) {
        res.set('Content-Type', 'image/svg+xml');
        res.set('Cache-Control', badgeCacheControl(placeId));
        return res.send(cachedSvg);
      }

      // Everything past here costs a query, or a paid call.
      if (!allowBadgeMiss(req)) {
        const ms = badgeRetryMs(req);
        setRetryAfter(res, ms);
        res.set('Content-Type', 'image/svg+xml');
        // Never cache a refusal for the 15 minutes a real badge is cached for.
        res.set('Cache-Control', 'no-store');
        return res.status(429).send(svgBadge('Live status paused', '#98937f'));
      }

      // The badge speaks with Flock's name and spends Google quota.
      const claimed = await pool.query(
        'SELECT 1 FROM venue_profiles WHERE google_place_id = $1 AND verified = true LIMIT 1',
        [placeId]
      );
      if (!claimed.rows.length) return res.status(404).send('');
      if (!GOOGLE_KEY) return res.status(503).send('');
      if (!chargeBadgeDay()) {
        setRetryAfter(res, msUntilUtcMidnight());
        res.set('Content-Type', 'image/svg+xml');
        res.set('Cache-Control', 'no-store');
        return res.status(429).send(svgBadge('Live status paused', '#98937f'));
      }

      // Before the fetch: Google bills a request even if we abort it.
      if (!allowGlobalPlacesCall(1)) {
        console.warn('[Badge] Global Places budget spent; serving no badge for', placeId);
        const ms = msUntilUtcMidnight();
        setRetryAfter(res, ms);
        res.set('Content-Type', 'image/svg+xml');
        res.set('Cache-Control', 'no-store');
        return res.status(503).send(svgBadge('Live status paused', '#98937f'));
      }

      const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
        headers: {
          'X-Goog-Api-Key': GOOGLE_KEY,
          // Or the badge would disagree with the app about the same venue.
          'X-Goog-FieldMask': 'id,displayName,types,location,rating,userRatingCount,priceLevel,currentOpeningHours,timeZone',
        },
        signal: upstreamSignal('places'), // see utils/upstream.js
      });
      const p = await r.json();
      recordPlacesResult(r.ok && !p.error || isPlaceNotFoundAnswer(r.status, p.error),
        p.error?.status || `HTTP ${r.status}`);
      if (p.error) return res.status(404).send('');

      const venue = {
        place_id: p.id,
        name: p.displayName?.text || '',
        types: p.types || [],
        location: p.location || null,
        rating: p.rating ?? null,
        user_ratings_total: p.userRatingCount ?? 0,
        price_level: priceLevelToNum(p.priceLevel),
        isOpen: p.currentOpeningHours?.openNow ?? null,
        // Null when Google sent none.
        timeZone: placeTimeZone(p),
      };

      let svg;
      if (venue.isOpen === false) {
        svg = svgBadge('Closed right now', '#98937f');
      } else {
        // The share kept for doors with no account, so a badge cannot take the whole day.
        const weather = venue.location
          ? await getWeather(venue.location.latitude, venue.location.longitude, ANON).catch(() => null)
          : null;
        const { scoreTime } = venueLocalTime(
          venue.location?.latitude, venue.location?.longitude, new Date(), venue.timeZone
        );
        const pred = await mlPredictor.predictBusyness(venue, weather, scoreTime, ANON);
        const [dot, text] = LABEL_COLORS[pred.label] || ['#2d5a87', `${pred.label} right now`];
        // Never served with that switch off.
        svg = pred.predictionMethod === NO_CURVE_FALLBACK_METHOD
          ? svgBadge(`${hedgeLabel(pred.label)} at this hour`, dot, { live: false })
          : svgBadge(text, dot);
      }

      setBadge(placeId, svg, startedAt);
      res.set('Content-Type', 'image/svg+xml');
      res.set('Cache-Control', badgeCacheControl(placeId));
      res.send(svg);
    } catch (err) {
      console.error('Badge error:', err.message);
      res.status(500).send('');
    }
  }
);

module.exports = router;
module.exports.__testables = { venueLocalTime };

module.exports.__test = {
  BADGE_CACHE_MAX,
  BADGE_CACHE_LOW_WATER,
  BADGE_IP_HOURLY,
  BADGE_DAILY,
  GLOBAL_DAILY,
  TTL,
  getBadge,
  setBadge,
  badgeCacheControl,
  allowBadgeMiss,
  chargeBadgeDay,
  badgeDaySpent: () => badgeDayCount,
  cacheSize: () => cache.size,
  resetBadgeBudget({ clearIps = true } = {}) {
    badgeDayKey = new Date().toISOString().slice(0, 10);
    badgeDayCount = 0;
    if (clearIps) badgeIpHits.clear();
    cache.clear();
  },
};
