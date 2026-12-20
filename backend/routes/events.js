const express = require('express');
const { query, validationResult } = require('express-validator');
const { authenticate } = require('../middleware/auth');
const { upstreamSignal } = require('../utils/upstream');
// Shape before content — see validators/shape.js.
const { scalarOnly } = require('../validators/shape');
// The per-user budget, from the one module that implements it. See below for
// what the hand-rolled version in this file used to do.
const { createUserBudget } = require('../utils/probeBudget');
const { waitPhrase, refusalBody, msUntilUtcMidnight } = require('../utils/retryAfter');
const pool = require('../config/database');
const { eventIsOver21, viewerKnownOver21 } = require('../utils/over21');

const router = express.Router();

const TM_API_KEY = process.env.TICKETMASTER_API_KEY;

// Server-side event cache (1 hour TTL — Ticketmaster free tier has 5K calls/day limit)
const eventCache = new Map();
const CACHE_TTL = 60 * 60 * 1000;

// A FAILURE IS NOT REMEMBERED AS LONG AS AN ANSWER (§O round: "connection
// lost"). A Ticketmaster 429, or any non-ok response, is answered with an empty
// list — deliberate graceful degradation — and that empty list used to be
// cached under the same one-hour TTL as a real result. So one throttled second
// blanked event search for a whole metro area for the next hour, long after the
// upstream had recovered, and nothing in the response said so. A rate limit
// lasts seconds; remembering it for an hour turns a blip into an outage we
// inflicted on ourselves.
const NEGATIVE_TTL = 90 * 1000;

function ttlOf(entry) {
  return entry.negative ? NEGATIVE_TTL : CACHE_TTL;
}

// A dead upstream is remembered for a moment (§o round: "connection lost").
const TM_FAILURES_TO_OPEN = 2;
let tmDownUntil = 0;
let tmConsecutiveFailures = 0;
function upstreamIsDown() { return Date.now() < tmDownUntil; }
function noteUpstreamDown(where, err) {
  tmConsecutiveFailures += 1;
  if (tmConsecutiveFailures >= TM_FAILURES_TO_OPEN) tmDownUntil = Date.now() + NEGATIVE_TTL;
  console.warn(`[Events] ${where}: Ticketmaster unreachable (${tmConsecutiveFailures} in a row) —`, err?.message);
}
function noteUpstreamAnswered() {
  tmConsecutiveFailures = 0;
  tmDownUntil = 0;
}
const UPSTREAM_DOWN = { error: 'Event search is unavailable right now. Try again in a moment.' };

function getCached(key) {
  const entry = eventCache.get(key);
  if (entry && Date.now() - entry.ts < ttlOf(entry)) return entry.data;
  if (entry) eventCache.delete(key);
  return null;
}

let lastCacheKey = null;

function setCache(key, data, negative = false) {
  lastCacheKey = key;
  eventCache.set(key, { data, ts: Date.now(), negative });
  if (eventCache.size > 100) {
    const now = Date.now();
    for (const [k, v] of eventCache) {
      if (now - v.ts > ttlOf(v)) eventCache.delete(k);
    }
    // Still oversized after expiry sweep: evict oldest so unique-keyword
    // spam can't grow the map without bound.
    while (eventCache.size > 100) {
      eventCache.delete(eventCache.keys().next().value);
    }
  }
}

// In-flight coalescing — routes/venueSearch.js an earlier change, which this router had
// been left out of. The cache above only helps requests that arrive AFTER the
// first one has finished; N concurrent requests for the same uncached key were
// N budget charges and N paid Ticketmaster calls — the /featured list the app
// fetches on open is exactly where a burst of opens lands on one key. Worse
// here than in venueSearch: N concurrent TIMEOUTS were counted as N breaker
// failures, so a single slow moment could trip the two-failure breaker that
// exists precisely to not open on a single slow moment.
const inflight = new Map(); // cacheKey -> Promise<{ status, body }>

// A wholesale clear hands EVERY tracked caller a fresh allowance, including
// whoever pushed the map over the threshold — so anyone who had spent their
// twenty searches could recover them by making the map big, which on a
// user-id-keyed map costs a few cheap accounts. routes/friends.js carried the
// same line and was already fixed by moving to the shared module; this file was
// the last copy. probeBudget evicts LEAST CONSUMED first for precisely this
// reason, and never clears.
const TM_GLOBAL_DAILY = 2000;
const tmUserBudget = createUserBudget({ name: 'ticketmaster', hourly: 20, daily: 200 });
let tmDayKey = new Date().toISOString().slice(0, 10);
let tmDayCount = 0;

// The day rollover, in ONE place — and it must run BEFORE any read of tmDayCount, not
// only inside the charge.
function rollGlobalDay() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== tmDayKey) { tmDayKey = today; tmDayCount = 0; }
}

function chargeGlobal(cost) {
  rollGlobalDay();
  if (tmDayCount + cost > TM_GLOBAL_DAILY) return false;
  tmDayCount += cost;
  return true;
}

// All three refusals on this router said "busy right now. Try again in a bit."
function upstreamRetry(userId, cost = 1) {
  rollGlobalDay();
  if (tmDayCount + cost > TM_GLOBAL_DAILY) {
    return { leg: 'global-day', ms: msUntilUtcMidnight() };
  }
  const ms = tmUserBudget.retryAfterMs(userId);
  const left = tmUserBudget.remaining(userId);
  return { leg: left.daily <= 0 ? 'user-day' : 'user-hour', ms };
}

// The two per-account legs are about the account, and read identically wherever they
// fire.
function upstreamRefusal(res, userId, subject, cost = 1) {
  const { leg, ms } = upstreamRetry(userId, cost);
  if (leg === 'global-day') {
    return res.status(429).json(refusalBody(res, ms,
      `Flock has reached its event limit for the day. ${subject.plural} ${waitPhrase(ms)}.`));
  }
  if (leg === 'user-day') {
    return res.status(429).json(refusalBody(res, ms,
      `You have looked up a lot of events today. You can try again ${waitPhrase(ms)}.`));
  }
  return res.status(429).json(refusalBody(res, ms,
    `You have looked up a lot of events in the last hour. You can try again ${waitPhrase(ms)}.`));
}

function allowUpstream(userId, cost = 1) {
  rollGlobalDay();
  if (tmDayCount + cost > TM_GLOBAL_DAILY) return false;
  if (!tmUserBudget.allow(userId)) return false;
  return chargeGlobal(cost);
}

// The OPTIONAL second call inside a request whose first unit is already spent.
function chargeUpstreamExtra(userId, cost = 1) {
  rollGlobalDay();
  if (tmDayCount + cost > TM_GLOBAL_DAILY) return false;
  if (!tmUserBudget.allow(userId)) return false;
  return chargeGlobal(cost);
}

//   location=abc          -> latlong=NaN,NaN sent to Ticketmaster, and paid for
//   location=91,0         -> a latitude that does not exist, paid for
//   location=1,           -> latlong=1,NaN, paid for
//   ?location=a&location=b -> req.query.location is an ARRAY (express-validator
//                            expands an array field into one instance per
//                            element and validates each on its own, so both
//                            elements passed), `location.split` threw, and the
//                            blanket catch in /search turned the caller's own
//                            malformed request into `200 {events: [], total: 0}`
//                            — "there is nothing happening near you". On
//                            /featured the same request was a 500.
function parseLocation(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split(',');
  if (parts.length !== 2) return null;
  const lat = Number(parts[0].trim());
  const lng = Number(parts[1].trim());
  // Number('') is 0 and Number(' ') is 0, so the emptiness check is explicit.
  if (parts[0].trim() === '' || parts[1].trim() === '') return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

const locationParam = () =>
  scalarOnly(query('location'), 'location')
    .custom((v) => parseLocation(v) !== null)
    .withMessage('A location is required, as "latitude,longitude"');

//   ?category=constructor  ->  segMap.constructor is the Object FUNCTION,
//                              which is truthy, so the branch was taken and
//                              `classificationName=function Object() { [native
//                              code] }` went into the Ticketmaster URL
//   ?category=toString     ->  the same, with Object.prototype.toString
//   ?category=__proto__    ->  "[object Object]"
const ownLookup = (table, key) =>
  (typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key)) ? table[key] : undefined;

// Ticketmaster discovery ids are short base62-ish strings (`G5vYZ9j3fV4Ay`).
const TM_EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Map Ticketmaster segment to simple category
function mapEventCategory(classifications) {
  if (!classifications || !classifications[0]) return 'other';
  const seg = (classifications[0].segment?.name || '').toLowerCase();
  const genre = (classifications[0].genre?.name || '').toLowerCase();
  if (seg.includes('music')) return 'concert';
  if (seg.includes('sport')) return 'sports';
  if (seg.includes('arts') || seg.includes('theatre') || seg.includes('theater')) return 'arts';
  if (seg.includes('film')) return 'film';
  if (genre.includes('comedy')) return 'comedy';
  if (genre.includes('festival')) return 'festival';
  return 'other';
}

// Format price range
function formatPriceRange(priceRanges) {
  if (!priceRanges || !priceRanges[0]) return null;
  const p = priceRanges[0];
  // Number.isFinite, not truthiness: a free event has min 0, and 0 is falsy.
  if (Number.isFinite(p.min) && Number.isFinite(p.max)) return { min: p.min, max: p.max, currency: p.currency || 'USD' };
  if (Number.isFinite(p.min)) return { min: p.min, max: null, currency: p.currency || 'USD' };
  return null;
}

// Get the best event image — prefer non-fallback, then check attractions, then fallback
function getBestImage(event) {
  const imgs = event.images || [];
  // Prefer non-fallback 16:9 images
  const real = imgs.filter(i => !i.fallback);
  const best = real.find(i => i.ratio === '16_9' && i.width >= 500)
    || real.find(i => i.ratio === '16_9')
    || real[0];
  if (best) return best.url;

  // Check attraction images (artist/team photos)
  const attractions = event._embedded?.attractions || [];
  for (const a of attractions) {
    const aImgs = (a.images || []).filter(i => !i.fallback);
    const aBest = aImgs.find(i => i.ratio === '16_9' && i.width >= 500)
      || aImgs.find(i => i.ratio === '16_9')
      || aImgs[0];
    if (aBest) return aBest.url;
  }

  // Last resort: any image including fallbacks
  const fallback = imgs.find(i => i.ratio === '16_9' && i.width >= 500)
    || imgs.find(i => i.ratio === '16_9')
    || imgs[0];
  return fallback?.url || null;
}

// Map a raw Ticketmaster event to our clean format
function mapEvent(e) {
  const venue = e._embedded?.venues?.[0];
  const attraction = e._embedded?.attractions?.[0];

  return {
    id: e.id,
    name: e.name,
    category: mapEventCategory(e.classifications),
    date: e.dates?.start?.localDate || null,
    time: e.dates?.start?.localTime || null,
    datetime_utc: e.dates?.start?.dateTime || null,
    venue_name: venue?.name || null,
    venue_address: [venue?.address?.line1, venue?.city?.name, venue?.state?.stateCode].filter(Boolean).join(', '),
    venue_city: venue?.city?.name || null,
    venue_state: venue?.state?.stateCode || null,
    location: venue?.location ? {
      latitude: parseFloat(venue.location.latitude),
      longitude: parseFloat(venue.location.longitude),
    } : null,
    image_url: getBestImage(e),
    price_range: formatPriceRange(e.priceRanges),
    url: e.url || null,
    status: e.dates?.status?.code || null,
    genre: e.classifications?.[0]?.genre?.name || null,
    subgenre: e.classifications?.[0]?.subGenre?.name || null,
    segment: e.classifications?.[0]?.segment?.name || null,
    attraction_name: attraction?.name || null,
    seatmap_url: e.seatmap?.staticUrl || null,
    info: e.info || null,
    please_note: e.pleaseNote || null,
    // `date` and `time` above are the wall clock at the venue, and the app needs the zone
    // to say so when that is not the clock the viewer is on.
    timezone: e.dates?.timezone || null,
    // The app measures from where the viewer is, on the list card and on the detail
    // screen alike.
  };
}

// Drink events go only to people we know are 21 (utils/over21.js, App Store Guideline
// 1.4.3).
async function forViewer(req, out) {
  const body = out && out.body;
  if (!body || out.status !== 200) return out;
  if (Array.isArray(body.events)) {
    if (!body.events.some(eventIsOver21)) return out;
    if (await viewerKnownOver21(pool, req.user.id)) return out;
    const events = body.events.filter((e) => !eventIsOver21(e));
    return { status: 200, body: { ...body, events, total: events.length } };
  }
  if (body.event && eventIsOver21(body.event) && !(await viewerKnownOver21(pool, req.user.id))) {
    return { status: 404, body: { error: 'Event not found' } };
  }
  return out;
}

// All routes require auth
router.use(authenticate);

// GET /api/events/search?location=lat,lng&query=concerts&radius=30
router.get('/search',
  [
    locationParam(),
    scalarOnly(query('query').optional(), 'query').trim(),
    // `'0'` is a non-empty string, so an explicit zero is still refused as the
    // out-of-range value it is.
    scalarOnly(query('radius').optional({ checkFalsy: true }), 'radius').isInt({ min: 1, max: 100 })
      .withMessage('Search within 1 to 100 miles'),
    scalarOnly(query('category').optional(), 'category').trim(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      if (!TM_API_KEY) {
        return res.status(503).json({ error: 'Events are not set up on this server yet.' });
      }

      const { lat, lng } = parseLocation(req.query.location);
      const searchQuery = (req.query.query || '').toLowerCase().trim().slice(0, 40);
      const radiusMiles = parseInt(req.query.radius) || 50;
      const categoryFilter = (req.query.category || '').slice(0, 40);

      // THE CELL, NOT THE CALLER (2026-10-06). The answer is cached for
      // everyone whose position rounds to this 0.1-degree cell, so the question
      // has to be about the cell: Ticketmaster is asked at its centre, which is
      // the rounded coordinate the key is built from, the same string. It used
      // to be asked at the exact point of whoever missed the cache first, so
      // for the next hour everyone else in the cell, up to about 14 km away,
      // got a list centred on that one person.
      const coarseLoc = `${lat.toFixed(1)},${lng.toFixed(1)}`;
      const cacheKey = `events:${coarseLoc}|${searchQuery}|${radiusMiles}|${categoryFilter}`;
      const cached = getCached(cacheKey);
      if (cached) {
        const shown = await forViewer(req, { status: 200, body: cached });
        return res.status(shown.status).json(shown.body);
      }

      let flight = inflight.get(cacheKey);
      if (!flight) {
        if (upstreamIsDown()) return res.status(503).json(UPSTREAM_DOWN);

        // A keyword search fires a second, location-free query in the worker, so it is
        // charged for two.
        if (!allowUpstream(req.user.id, searchQuery ? 2 : 1)) {
          return upstreamRefusal(res, req.user.id,
            { plural: 'Event search comes back' }, searchQuery ? 2 : 1);
        }
        flight = runSearch({ latlong: coarseLoc, searchQuery, radiusMiles, categoryFilter, cacheKey });
        inflight.set(cacheKey, flight);
        flight.then(() => inflight.delete(cacheKey));
      }
      const out = await forViewer(req, await flight);
      return res.status(out.status).json(out.body);
    } catch (err) {
      console.error('[Events] Search error:', err);
      res.json({ events: [], total: 0, degraded: true }); // graceful degradation — never 500 for events
    }
  }
);

// The worker behind GET /search.
async function runSearch({ latlong, searchQuery, radiusMiles, categoryFilter, cacheKey }) {
  try {
    // Search with location bias, at the cell's centre (THE CELL, NOT THE
    // CALLER, above).
    const localParams = new URLSearchParams({
      apikey: TM_API_KEY,
      latlong,
      radius: radiusMiles,
      unit: 'miles',
      size: 20,
      sort: 'date,asc',
    });

    if (searchQuery) localParams.set('keyword', searchQuery);
    if (categoryFilter) {
      const segMap = { concert: 'Music', sports: 'Sports', arts: 'Arts & Theatre', film: 'Film', comedy: 'Arts & Theatre' };
      const seg = ownLookup(segMap, categoryFilter);
      if (seg) localParams.set('classificationName', seg);
    }

    // If user typed a keyword, also search without location (catches team names, artists, etc.)
    // every Ticketmaster call now carries a deadline (utils/upstream.js).
    const fetches = [fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${localParams}`, { signal: upstreamSignal('ticketmaster') })];
    if (searchQuery) {
      const wideParams = new URLSearchParams({
        apikey: TM_API_KEY,
        keyword: searchQuery,
        size: 15,
        sort: 'date,asc',
        countryCode: 'US',
      });
      if (categoryFilter) {
        const segMap = { concert: 'Music', sports: 'Sports', arts: 'Arts & Theatre', film: 'Film', comedy: 'Arts & Theatre' };
        const seg = ownLookup(segMap, categoryFilter);
        if (seg) wideParams.set('classificationName', seg);
      }
      fetches.push(fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${wideParams}`, { signal: upstreamSignal('ticketmaster') }));
    }

    // allSettled, not all: the optional keyword-wide search timing out must
    // not throw away the local results that already came back.
    const settled = await Promise.allSettled(fetches);
    if (settled[0].status === 'rejected') {
      noteUpstreamDown('search', settled[0].reason);
      return { status: 503, body: UPSTREAM_DOWN };
    }
    noteUpstreamAnswered();
    const responses = settled.map((s) => (s.status === 'fulfilled' ? s.value : null));

    if (!responses[0].ok) {
      console.warn('[Events] Ticketmaster search returned', responses[0].status, '— returning empty');
      // `degraded`: the client renders this as the events list failing, not as
      // a quiet week. The 200 and the short negative cache stay.
      const empty = { events: [], total: 0, degraded: true };
      setCache(cacheKey, empty, true);
      return { status: 200, body: empty };
    }

    // responses[0].ok is guaranteed by the guard above.
    const localData = await responses[0].json().catch((e) => {
      console.warn('[Events] Malformed search body:', e.message);
      return null;
    });
    if (!localData) {
      const empty = { events: [], total: 0, degraded: true };
      setCache(cacheKey, empty, true);
      return { status: 200, body: empty };
    }
    const wideData = responses[1]?.ok ? await responses[1].json().catch(() => ({})) : {};

    // Merge: local results first, then wide results (deduped)
    const localEvents = localData._embedded?.events || [];
    const wideEvents = wideData._embedded?.events || [];
    const seenIds = new Set(localEvents.map(e => e.id));
    const rawEvents = [...localEvents, ...wideEvents.filter(e => !seenIds.has(e.id))].slice(0, 30);

    const events = rawEvents.map(mapEvent);

    const result = { events, total: events.length };
    setCache(cacheKey, result);
    return { status: 200, body: result };
  } catch (err) {
    // Same graceful degradation the route's blanket catch has always given /search — but
    // produced HERE so every coalesced waiter gets it.
    console.error('[Events] Search error:', err);
    return { status: 200, body: { events: [], total: 0, degraded: true } };
  }
}

// GET /api/events/featured?location=lat,lng&interests=Live+Music,Sports — curated "what's happening nearby"
router.get('/featured',
  [
    locationParam(),
    scalarOnly(query('interests').optional(), 'interests').trim(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      if (!TM_API_KEY) {
        return res.status(503).json({ error: 'Events are not set up on this server yet.' });
      }

      const { lat, lng } = parseLocation(req.query.location);
      const interests = req.query.interests || '';

      // THE CACHE KEY IS PART OF THE SPENDING CONTROL (§O round: "two at
      // once"). /search rounds the coordinate to 0.1 degrees precisely so that
      // two phones a block apart share one paid Ticketmaster call. /featured
      // keyed on the RAW location string and the RAW interests string, so:
      const coarseLoc = `${lat.toFixed(1)},${lng.toFixed(1)}`;
      const normalizedInterests = [...new Set(
        interests.toLowerCase().split(',').map((i) => i.trim()).filter(Boolean)
      )].sort().join(',').slice(0, 100);
      const cacheKey = `featured:${coarseLoc}|${normalizedInterests}`;
      const cached = getCached(cacheKey);
      if (cached) {
        const shown = await forViewer(req, { status: 200, body: cached });
        return res.status(shown.status).json(shown.body);
      }

      let flight = inflight.get(cacheKey);
      if (!flight) {
        if (upstreamIsDown()) return res.status(503).json(UPSTREAM_DOWN);

        if (!allowUpstream(req.user.id)) {
          return upstreamRefusal(res, req.user.id, { plural: 'Events come back' });
        }
        // The leader's id rides into the flight so the optional top-up inside it charges
        // the same account that paid for the first call.
        flight = runFeatured({ latlong: coarseLoc, normalizedInterests, cacheKey, userId: req.user.id });
        inflight.set(cacheKey, flight);
        flight.then(() => inflight.delete(cacheKey));
      }
      const out = await forViewer(req, await flight);
      return res.status(out.status).json(out.body);
    } catch (err) {
      console.error('[Events] Featured error:', err);
      res.status(500).json({ error: 'Failed to get featured events' });
    }
  }
);

// The worker behind GET /featured. NEVER rejects — resolves to
// { status, body } for every coalesced waiter (see the inflight note).
async function runFeatured({ latlong, normalizedInterests, cacheKey, userId }) {
  try {
    // Map user interests to Ticketmaster classification keywords.
      const interestToTM = {
        'live music': 'Music',
        'cocktails': '',
        'beer & brews': '',
        'sports': 'Sports',
        'dancing': 'Music',
        'karaoke': 'Music',
        'comedy': 'Arts & Theatre',
        'wine': '',
        'gaming': '',
        'art & culture': 'Arts & Theatre',
        'food': '',
        'chill vibes': '',
        'nightlife': 'Music',
      };

    // Build classification filter from interests. Derived from the SAME
    // normalised list the cache key is built from, so two requests that share
    // a cache entry cannot have asked Ticketmaster different questions.
    const tmClassifications = [...new Set(
      normalizedInterests.split(',').map((i) => ownLookup(interestToTM, i)).filter(Boolean)
    )].sort();

    // Fetch upcoming events in the next 7 days
    const startDate = new Date();
    const endDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const fmt = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

    // The cell's centre, the same string as the cache key's (THE CELL, NOT
    // THE CALLER, in /search).
    const params = new URLSearchParams({
      apikey: TM_API_KEY,
      latlong,
      radius: 30,
      unit: 'miles',
      size: 20,
      sort: 'relevance,desc',
      startDateTime: fmt(startDate),
      endDateTime: fmt(endDate),
    });

    // If user has relevant interests, filter by classification
    if (tmClassifications.length > 0 && tmClassifications.length <= 2) {
      params.set('classificationName', tmClassifications.join(','));
    }

    // An unreachable upstream is a 503, not a 500.
    const response = await fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${params}`, { signal: upstreamSignal('ticketmaster') }) // an earlier change
      .catch((e) => { noteUpstreamDown('featured', e); return null; });
    if (!response) return { status: 503, body: UPSTREAM_DOWN };
    noteUpstreamAnswered();

    if (!response.ok) {
      // Rate limited or failed — gracefully return empty, and remember the FAILURE under
      // the short negative TTL rather than the hour-long success TTL.
      console.warn('[Events] Featured: Ticketmaster', response.status, '— returning empty');
      const empty = { events: [], total: 0, degraded: true };
      setCache(cacheKey, empty, true);
      return { status: 200, body: empty };
    }

    // A body that will not parse is a failure, not an empty list. See the
    // same guard in /search.
    const data = await response.json().catch((e) => {
      console.warn('[Events] Malformed featured body:', e.message);
      return null;
    });
    if (!data) {
      const empty = { events: [], total: 0, degraded: true };
      setCache(cacheKey, empty, true);
      return { status: 200, body: empty };
    }
    let rawEvents = data._embedded?.events || [];

    if (tmClassifications.length > 0 && rawEvents.length < 5 && chargeUpstreamExtra(userId, 1)) {
      params.delete('classificationName');
      // The unfiltered top-up is optional — a timeout here must not lose the
      // interest-matched events we already have.
      const fallbackRes = await fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${params}`, { signal: upstreamSignal('ticketmaster') })
        .catch((e) => { console.warn('[Events] Featured top-up failed:', e.message); return null; });
      if (fallbackRes?.ok) {
        // The top-up is optional in every direction — rejected, not-ok, and now
        // unparseable too.
        const fallbackData = await fallbackRes.json().catch((e) => {
          console.warn('[Events] Malformed featured top-up body:', e.message);
          return null;
        });
        const fallbackEvents = fallbackData?._embedded?.events || [];
        // Merge: interest-matched first, then others
        const existingIds = new Set(rawEvents.map(e => e.id));
        rawEvents = [...rawEvents, ...fallbackEvents.filter(e => !existingIds.has(e.id))].slice(0, 20);
      }
    }

    const events = rawEvents.map(mapEvent);

    const result = { events, total: events.length };
    setCache(cacheKey, result);
    return { status: 200, body: result };
  } catch (err) {
    console.error('[Events] Featured error:', err);
    return { status: 500, body: { error: 'Failed to get featured events' } };
  }
}

// GET /api/events/details?id=xxx — Full event details (like venue details page)
router.get('/details',
  scalarOnly(query('id'), 'event id').trim().matches(TM_EVENT_ID)
    .withMessage('That event link is not one we can look up'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      if (!TM_API_KEY) {
        return res.status(503).json({ error: 'Events are not set up on this server yet.' });
      }

      const eventId = req.query.id;
      const cacheKey = `event_detail:${eventId}`;
      const cached = getCached(cacheKey);
      if (cached) {
        const shown = await forViewer(req, { status: 200, body: cached });
        return res.status(shown.status).json(shown.body);
      }

      let flight = inflight.get(cacheKey);
      if (!flight) {
        if (upstreamIsDown()) return res.status(503).json(UPSTREAM_DOWN);

        if (!allowUpstream(req.user.id)) {
          return upstreamRefusal(res, req.user.id, { plural: 'Event pages come back' });
        }
        flight = runDetails(eventId, cacheKey);
        inflight.set(cacheKey, flight);
        flight.then(() => inflight.delete(cacheKey));
      }
      const out = await forViewer(req, await flight);
      return res.status(out.status).json(out.body);
    } catch (err) {
      console.error('[Events] Details error:', err);
      res.status(500).json({ error: 'Failed to get event details' });
    }
  }
);

// The worker behind GET /details. NEVER rejects — resolves to
// { status, body } for every coalesced waiter (see the inflight note).
async function runDetails(eventId, cacheKey) {
  try {
    // encodeURIComponent as well as the format check in the route.
    const response = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events/${encodeURIComponent(eventId)}?apikey=${TM_API_KEY}`,
      { signal: upstreamSignal('ticketmaster') }
    ).catch((e) => { noteUpstreamDown('details', e); return null; }); // an earlier change
    // Unreachable is a 503, the same as /search. See the note on /featured.
    if (!response) return { status: 503, body: UPSTREAM_DOWN };
    noteUpstreamAnswered();

    if (!response.ok) {
      return { status: response.status === 404 ? 404 : 502, body: { error: 'Event not found' } };
    }

    const e = await response.json().catch((err) => {
      console.warn('[Events] Malformed details body:', err.message);
      return null;
    });
    if (!e || typeof e !== 'object') {
      return { status: 502, body: { error: 'Event not found' } };
    }
    const venue = e._embedded?.venues?.[0];
    const attraction = e._embedded?.attractions?.[0];

    // Collect unique images — TM serves same photo in many sizes, dedupe by base filename
    const getImageKey = (url) => {
      // Extract the unique image hash from URL (e.g. "c9d1f714-57de-4e29-9d62-cb403420d615")
      const match = url.match(/\/([a-f0-9-]{20,})_/);
      return match ? match[1] : url;
    };
    const allImgs = (e.images || []).filter(i => !i.fallback);
    const attractionImgs = (attraction?.images || []).filter(i => !i.fallback);
    const seenKeys = new Set();
    const photos = [...allImgs, ...attractionImgs]
      .filter(i => i.ratio === '16_9' && i.width >= 500)
      .sort((a, b) => (b.width || 0) - (a.width || 0))
      .filter(i => { const k = getImageKey(i.url); if (seenKeys.has(k)) return false; seenKeys.add(k); return true; })
      .slice(0, 4)
      .map(i => i.url);

    const result = {
      event: {
        ...mapEvent(e),
        // Extended details
        photos,
        venue_details: venue ? {
          name: venue.name,
          address: venue.address?.line1 || null,
          city: venue.city?.name || null,
          state: venue.state?.stateCode || null,
          postal_code: venue.postalCode || null,
          country: venue.country?.name || null,
          location: venue.location ? {
            latitude: parseFloat(venue.location.latitude),
            longitude: parseFloat(venue.location.longitude),
          } : null,
          upcoming_events: venue.upcomingEvents?._total || 0,
        } : null,
        attractions: (e._embedded?.attractions || []).map(a => ({
          name: a.name,
          url: a.url || null,
          image_url: getBestImage({ images: a.images || [], _embedded: {} }),
        })),
        // timezone comes with mapEvent above, the same field the list carries.
        date_end: e.dates?.end?.localDate || null,
        time_end: e.dates?.end?.localTime || null,
        on_sale: e.dates?.status?.code === 'onsale',
        ticketing: e.ticketing ? {
          safe_tix: e.ticketing.safeTix?.enabled || false,
        } : null,
      },
    };

    setCache(cacheKey, result);
    return { status: 200, body: result };
  } catch (err) {
    console.error('[Events] Details error:', err);
    return { status: 500, body: { error: 'Failed to get event details' } };
  }
}

module.exports = router;

// Nothing in the server calls it.
module.exports.__test = {
  reset() {
    eventCache.clear();
    // The inflight map self-empties as flights settle; this only covers a test that gave
    // up on one mid-flight.
    for (const k of [...inflight.keys()]) inflight.delete(k);
    lastCacheKey = null;
    tmUserBudget.reset();
    tmDayCount = 0;
    tmDayKey = new Date().toISOString().slice(0, 10);
    tmDownUntil = 0;
    tmConsecutiveFailures = 0;
  },
  // Force the global day ledger into an arbitrary state — how the midnight
  // rollover is testable without waiting for midnight.
  forceGlobalLedger(dayKey, count) { tmDayKey = dayKey; tmDayCount = count; },
  clearBreaker() { tmDownUntil = 0; tmConsecutiveFailures = 0; },
  breakerOpen: () => tmDownUntil > Date.now(),
  FAILURES_TO_OPEN: TM_FAILURES_TO_OPEN,
  // Pretend every cached entry was written `ms` ago.
  ageCache(ms) {
    for (const entry of eventCache.values()) entry.ts -= ms;
  },
  lastCacheKey: () => lastCacheKey,
  spent: () => tmDayCount,
  budgetLimits: { ...tmUserBudget.limits, globalDaily: TM_GLOBAL_DAILY },
  parseLocation,
  CACHE_TTL,
  NEGATIVE_TTL,
};

// Non-consuming read of the Ticketmaster day ledger, for the admin cost panel
// (services/costModel.js).
module.exports.budgetStatus = () => ({
  day: tmDayKey,
  globalUsed: tmDayCount,
  globalRemaining: Math.max(0, TM_GLOBAL_DAILY - tmDayCount),
  limits: { globalDaily: TM_GLOBAL_DAILY },
  inMemory: true,
});
