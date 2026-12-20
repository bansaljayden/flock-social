const express = require('express');
const { param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { getWeather } = require('../services/weatherService');
const mlPredictor = require('../services/mlPredictor');
const { upstreamSignal } = require('../utils/upstream');
// The ONE shape rule for a Google place id. routes/checkin.js, flocks.js,
// feedback.js, venueProfile.js, venueDashboard.js, venueSearch.js, crowd.js and
// sockets/handlers.js all gate on this; the badge was the last paid Places
// surface that did not. Imported, never re-typed: a second copy of the regex is
// a second thing to keep in step with the first.
const { isPlaceIdShaped } = require('../utils/places');
const { allowGlobalPlacesCall, GLOBAL_DAILY } = require('../utils/placesBudget');
// Outage detection for the public venue badge. See utils/placesHealth.js.
const { recordPlacesResult, isPlaceNotFoundAnswer } = require('../utils/placesHealth');
const { setRetryAfter, msUntilUtcMidnight } = require('../utils/retryAfter');
const { weekdayOffset, venueLocalNow, hedgeLabel, NO_CURVE_FALLBACK_METHOD } = require('../services/crowdEngine');
// The venue's IANA zone off the Places payload (utils/venueZone.js).
const { placeTimeZone } = require('../utils/venueZone');
// When the hour's live readings are in, for the badge cache below.
const { readingsExpiry, secondsUntilReadingsExpiry } = require('../utils/liveReadingsClock');

const router = express.Router();

// The badge is not behind the forecast gate: it shows one word for right now, on the site
// of a venue that has been verified.

const GOOGLE_KEY = process.env.GOOGLE_PLACES_API_KEY;

// This was `const cache = new Map()` with a read-time TTL check and nothing
// else — no maxEntries, no sweep. Writes are gated behind "the venue exists in
// venue_profiles AND verified = true", so in practice the stored key space is
// the verified-venue set and it is small today. That is an argument about the
// data, not a bound in the code: the day the verified set is large, or the day
// somebody relaxes that WHERE clause, this map grows until the process dies,
// and an expired entry that is never read again is never deleted. Give it the
// bound its siblings have (services/weatherService.js, routes/venueSearch.js):
// expire first, then oldest-first down to a low-water mark, with a
// delete-before-set so a refreshed key moves to the END of insertion order.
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

// `madeAt` is when the request started making the badge, so one scored just
// before a boundary and stored just after it still ends at that boundary.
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

// utils/placesBudget.js names this itself as "THE REMAINING HOLE": the paid
// surfaces with no authenticated user charge GLOBAL_DAILY and nothing else, so
// the shared 3000-call day is a denial lever for anyone who can show up often
// enough. Of the three such doors, the public demo already carries a per-IP
// gate (20/IP/hour) AND its own 600/day sub-ceiling, and the photo proxy
// carries 300/IP/hour; the badge carried NEITHER. It had a 15-minute cache and
// a verified-venue check, which bound how often ONE venue costs money but put
// no ceiling at all on one address, and — before the shape gate below — no
// ceiling on how many unauthenticated Postgres lookups one address could force
// with 300-character junk.
//
// A per-account budget cannot apply where there is no account, so the honest
// dimension here is the source address, in the same shape routes/publicCrowd.js
// uses: expire first, evict LEAST CONSUMED first, never clear(). Consumption
// order for the reason that file spells out — a flooder spends their allowance
// and only then sprays fresh addresses, so their own entry is both the oldest
// and the fullest, and any age-ordered drop deletes precisely the counter they
// wanted gone.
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

// The day's count is a ceiling on Google spend, and only a verified venue reaches Google:
// chargeBadgeDay below spends it, after that check.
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

// One unit of the day's badge count, for a miss on a verified venue, which is the miss
// that goes on to a paid Place Details call.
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

// Google Places v1 returns price as an enum; the crowd model and the rule
// engine both want the legacy 0–4 number.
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

// the badge used to score venues with `new Date()`, i.e. the Railway
// process clock (UTC). The predictor reads day/hour off that Date, so a Tokyo
// venue at 9 PM local was scored as noon, and either side of midnight it was
// scored on the wrong DAY. Authenticated routes take localHour/localDay from
// the client (see routes/crowd.js); a badge is an <img> on someone else's
// website, so there is no client clock to ask — the venue's own coordinates
// are the only time signal available.
function venueLocalTime(lat, lng, now = new Date(), timeZone = null) {
  // The offset in force at the venue right now, from its zone when there is
  // one, else the longitude estimate.
  const zoned = timeZone ? venueLocalNow(null, now, timeZone) : null;
  const offsetHours = zoned && Number.isFinite(zoned.utcOffsetMinutes)
    ? zoned.utcOffsetMinutes / 60
    : Math.max(-12, Math.min(14, Math.round((Number(lng) || 0) / 15)));
  const wallMs = now.getTime() + offsetHours * 3600 * 1000;
  const asIfUtc = new Date(wallMs);
  const localHour = asIfUtc.getUTCHours();
  const localDay = asIfUtc.getUTCDay();

  // Same construction as routes/crowd.js: shift the server-local Date so its
  // getDay()/getHours() report the venue's wall clock.
  const scoreTime = new Date(now);
  scoreTime.setDate(scoreTime.getDate() + weekdayOffset(scoreTime.getDay(), localDay));
  scoreTime.setHours(localHour, 0, 0, 0);
  return { localHour, localDay, offsetHours, scoreTime };
}

// `live: false` for a pill that is not a reading of the venue (the category's typical
// level, see the route below), so its spoken label does not call it live either.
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

      // SHAPE BEFORE ANYTHING THAT COSTS. `isLength({min:4,max:300})`
      // was the only thing standing between an unauthenticated caller and a
      // Postgres lookup: any 300-character string reached the query below, and a
      // spray of distinct junk strings was a spray of distinct unauthenticated
      // queries on the 20-connection primary pool. A non-shaped id cannot match
      // a google_place_id row, so refusing it here loses nothing and costs
      // nothing. 404 — the same answer an unknown venue already gets, so the
      // refusal is not a new oracle for which ids are the right shape.
      if (!isPlaceIdShaped(placeId)) return res.status(404).send('');

      // When this request starts making the badge, which is what its cached
      // copy's expiry is counted from (setBadge).
      const startedAt = Date.now();
      const cachedSvg = getBadge(placeId);
      if (cachedSvg) {
        res.set('Content-Type', 'image/svg+xml');
        res.set('Cache-Control', badgeCacheControl(placeId));
        return res.send(cachedSvg);
      }

      // Everything past this line costs: one Postgres round trip, and on a verified venue
      // a paid Place Details call.
      if (!allowBadgeMiss(req)) {
        const ms = badgeRetryMs(req);
        setRetryAfter(res, ms);
        res.set('Content-Type', 'image/svg+xml');
        // Never cache a refusal for the 15 minutes a real badge is cached for.
        res.set('Cache-Control', 'no-store');
        return res.status(429).send(svgBadge('Live status paused', '#98937f'));
      }

      // Claimed AND verified venues only — the badge burns Google quota and
      // speaks with Flock's name; unverified claims get neither.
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

      // Charged BEFORE the fetch, because Google bills a request it received even if we
      // abort it.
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
          // Dropping them made the public badge disagree with the in-app number for the
          // same venue.
          'X-Goog-FieldMask': 'id,displayName,types,location,rating,userRatingCount,priceLevel,currentOpeningHours,timeZone',
        },
        signal: upstreamSignal('places'), // an earlier change — see utils/upstream.js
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
        // Null when Google sent none. With it, predictBusyness reads the event
        // window at the venue's real instant; without it, as before.
        timeZone: placeTimeZone(p),
      };

      let svg;
      if (venue.isOpen === false) {
        svg = svgBadge('Closed right now', '#98937f');
      } else {
        // NOBODY IS BEHIND THIS CALL. The badge is a public SVG: allowBadgeMiss
        // caps it per IP and at BADGE_DAILY, and the Places ledger has carried an
        // unauthenticated share since M5-1, but weather and Ticketmaster were
        // charged against their global ceilings alone. BADGE_DAILY (600) and the
        // demo's own 600 sum to 1200 against a WX_DAILY of 950, so the two doors
        // with no account could take the whole weather day between them. The
        // marker puts these in the unauthenticated bucket instead. See
        // services/weatherService.js WX_UNAUTH_DAILY and services/mlPredictor.js
        // EVENT_UNAUTH_DAILY.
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
