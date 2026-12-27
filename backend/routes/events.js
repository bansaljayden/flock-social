const express = require('express');
const { query } = require('express-validator');
const { authenticate } = require('../middleware/auth');
const { upstreamSignal } = require('../utils/upstream');
const { scalarOnly, rejectInvalid } = require('../validators/shape');
const { createUserBudget } = require('../utils/probeBudget');
const { waitPhrase, refusalBody, msUntilUtcMidnight } = require('../utils/retryAfter');
const pool = require('../config/database');
const { eventIsOver21, viewerKnownOver21 } = require('../utils/over21');

const router = express.Router();

const TM_API_KEY = process.env.TICKETMASTER_API_KEY;

// Server-side event cache (1 hour TTL — Ticketmaster free tier has 5K calls/day limit)
const eventCache = new Map();
const CACHE_TTL = 60 * 60 * 1000;

// Short: a rate limit lasts seconds and should not blank an area for an hour.
const NEGATIVE_TTL = 90 * 1000;

function ttlOf(entry) {
  return entry.negative ? NEGATIVE_TTL : CACHE_TTL;
}

// A dead upstream is remembered for a moment.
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
    // Then the oldest, so made-up keywords cannot grow it.
    while (eventCache.size > 100) {
      eventCache.delete(eventCache.keys().next().value);
    }
  }
}

// One call for everybody asking at once. Otherwise they are N paid calls, and N timeouts would trip
// the two-failure breaker.
const inflight = new Map(); // cacheKey -> Promise<{ status, body }>

// Never a clear, which would give everybody a fresh allowance.
const TM_GLOBAL_DAILY = 2000;
const tmUserBudget = createUserBudget({ name: 'ticketmaster', hourly: 20, daily: 200 });
let tmDayKey = new Date().toISOString().slice(0, 10);
let tmDayCount = 0;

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

// These two are about the account.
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

// "lat,lng", or null. Ticketmaster charges for a call even when the place does not exist.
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

// `category` is the caller's: `constructor` would find something on the prototype.
const ownLookup = (table, key) =>
  (typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key)) ? table[key] : undefined;

// Ticketmaster discovery ids are short base62-ish strings (`G5vYZ9j3fV4Ay`).
const TM_EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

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

// A rescheduled show has its new date and stays.
const CALLED_OFF = new Set(['canceled', 'cancelled', 'postponed']);
const showsStillOn = (data) => (data?._embedded?.events || [])
  .filter((e) => !CALLED_OFF.has(String(e.dates?.status?.code || '').toLowerCase()));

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
    // So the app can say when the venue is on another clock.
    timezone: e.dates?.timezone || null,
  };
}

// Only to people we know are 21 (utils/over21.js, App Store Guideline 1.4.3).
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

router.use(authenticate);

router.get('/search',
  [
    locationParam(),
    scalarOnly(query('query').optional(), 'query').trim(),
    scalarOnly(query('radius').optional({ checkFalsy: true }), 'radius').isInt({ min: 1, max: 100 })
      .withMessage('Search within 1 to 100 miles'),
    scalarOnly(query('category').optional(), 'category').trim(),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      if (!TM_API_KEY) {
        return res.status(503).json({ error: 'Events are not set up on this server yet.' });
      }

      const { lat, lng } = parseLocation(req.query.location);
      const searchQuery = (req.query.query || '').toLowerCase().trim().slice(0, 40);
      const radiusMiles = parseInt(req.query.radius) || 50;
      const categoryFilter = (req.query.category || '').slice(0, 40);

      // The answer is cached for the whole 0.1-degree cell, so the question is asked at the cell's
      // centre.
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

        // A keyword fires a second query in the worker.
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

async function runSearch({ latlong, searchQuery, radiusMiles, categoryFilter, cacheKey }) {
  try {
    // Search with location bias, at the cell's centre.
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

    // Teams and artists are not local.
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

    // The optional search timing out must not lose the local results.
    const settled = await Promise.allSettled(fetches);
    if (settled[0].status === 'rejected') {
      noteUpstreamDown('search', settled[0].reason);
      return { status: 503, body: UPSTREAM_DOWN };
    }
    noteUpstreamAnswered();
    const responses = settled.map((s) => (s.status === 'fulfilled' ? s.value : null));

    if (!responses[0].ok) {
      console.warn('[Events] Ticketmaster search returned', responses[0].status, '— returning empty');
      // The client says the list failed rather than showing a quiet week.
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
    const localEvents = showsStillOn(localData);
    const wideEvents = showsStillOn(wideData);
    const seenIds = new Set(localEvents.map(e => e.id));
    const rawEvents = [...localEvents, ...wideEvents.filter(e => !seenIds.has(e.id))].slice(0, 30);

    const events = rawEvents.map(mapEvent);

    const result = { events, total: events.length };
    setCache(cacheKey, result);
    return { status: 200, body: result };
  } catch (err) {
    // Here, so every waiter gets it.
    console.error('[Events] Search error:', err);
    return { status: 200, body: { events: [], total: 0, degraded: true } };
  }
}

router.get('/featured',
  [
    locationParam(),
    scalarOnly(query('interests').optional(), 'interests').trim(),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      if (!TM_API_KEY) {
        return res.status(503).json({ error: 'Events are not set up on this server yet.' });
      }

      const { lat, lng } = parseLocation(req.query.location);
      const interests = req.query.interests || '';

      // Rounded and ordered, so people nearby with the same tastes share one paid call.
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
        // So the top-up inside charges the account that paid for the first call.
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

// Never rejects, so every waiter gets the same answer.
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

    // From the list the cache key is built from.
    const tmClassifications = [...new Set(
      normalizedInterests.split(',').map((i) => ownLookup(interestToTM, i)).filter(Boolean)
    )].sort();

    // Fetch upcoming events in the next 7 days
    const startDate = new Date();
    const endDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const fmt = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

    // The cell's centre, as in /search.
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
    const response = await fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${params}`, { signal: upstreamSignal('ticketmaster') })
      .catch((e) => { noteUpstreamDown('featured', e); return null; });
    if (!response) return { status: 503, body: UPSTREAM_DOWN };
    noteUpstreamAnswered();

    if (!response.ok) {
      // Kept briefly, as a failure.
      console.warn('[Events] Featured: Ticketmaster', response.status, '— returning empty');
      const empty = { events: [], total: 0, degraded: true };
      setCache(cacheKey, empty, true);
      return { status: 200, body: empty };
    }

    // Does not parse, so a failure and not an empty list.
    const data = await response.json().catch((e) => {
      console.warn('[Events] Malformed featured body:', e.message);
      return null;
    });
    if (!data) {
      const empty = { events: [], total: 0, degraded: true };
      setCache(cacheKey, empty, true);
      return { status: 200, body: empty };
    }
    let rawEvents = showsStillOn(data);

    if (tmClassifications.length > 0 && rawEvents.length < 5 && chargeUpstreamExtra(userId, 1)) {
      params.delete('classificationName');
      // Optional: a timeout must not lose what we have.
      const fallbackRes = await fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${params}`, { signal: upstreamSignal('ticketmaster') })
        .catch((e) => { console.warn('[Events] Featured top-up failed:', e.message); return null; });
      if (fallbackRes?.ok) {
        // Optional here too.
        const fallbackData = await fallbackRes.json().catch((e) => {
          console.warn('[Events] Malformed featured top-up body:', e.message);
          return null;
        });
        const fallbackEvents = showsStillOn(fallbackData);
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

router.get('/details',
  scalarOnly(query('id'), 'event id').trim().matches(TM_EVENT_ID)
    .withMessage('That event link is not one we can look up'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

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

// Never rejects, so every waiter gets the same answer.
async function runDetails(eventId, cacheKey) {
  try {
    // encodeURIComponent as well as the format check in the route.
    const response = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events/${encodeURIComponent(eventId)}?apikey=${TM_API_KEY}`,
      { signal: upstreamSignal('ticketmaster') }
    ).catch((e) => { noteUpstreamDown('details', e); return null; });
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
    for (const k of [...inflight.keys()]) inflight.delete(k);
    lastCacheKey = null;
    tmUserBudget.reset();
    tmDayCount = 0;
    tmDayKey = new Date().toISOString().slice(0, 10);
    tmDownUntil = 0;
    tmConsecutiveFailures = 0;
  },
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
  CACHE_TTL,
  NEGATIVE_TTL,
};

// For the admin cost panel; spends nothing.
module.exports.budgetStatus = () => ({
  day: tmDayKey,
  globalUsed: tmDayCount,
  globalRemaining: Math.max(0, TM_GLOBAL_DAILY - tmDayCount),
  limits: { globalDaily: TM_GLOBAL_DAILY },
  inMemory: true,
});
