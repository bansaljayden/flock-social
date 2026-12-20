// PUBLIC crowd demo — powers the "Try the demo" section on flockcorp.com.
const crypto = require('crypto');
const net = require('net');
const express = require('express');
const { query, param, validationResult } = require('express-validator');
const { getWeather } = require('../services/weatherService');
const mlPredictor = require('../services/mlPredictor');
const { upstreamSignal } = require('../utils/upstream');
const { allowGlobalPlacesCall } = require('../utils/placesBudget');
// Free outage detection. This is the file whose console.error below ran for five days in September with nobody counting it. See utils/placesHealth.js.
const { recordPlacesResult, isPlaceNotFoundAnswer } = require('../utils/placesHealth');
const { isPlaceIdShaped } = require('../utils/places');
const { scalarOnly } = require('../validators/shape');
const { paywallEnabled } = require('../services/entitlements');
const { recommendBestTime, findPeakTime, getLabel, publishedLabel, describePredictionSupport, describePublishedArithmetic, venueLocalNow, isOpenAt, buildHoursByDay, weekdayOffset, stripClock } = require('../services/crowdEngine');
// The venue's IANA zone off a Places payload (utils/venueZone.js).
const { placeTimeZone } = require('../utils/venueZone');
// Google's credit for the card's photo (utils/placePhotoCredit.js), which the
// demo draws on it.
const { photoCredit } = require('../utils/placePhotoCredit');
// The one place that decides whether a confidence integer may be called a
// measured accuracy, defined in routes/crowd.js and imported rather than
// re-derived — the same argument the forecast gate above records for
// forecastAccess, and it applies harder here: this door is unauthenticated, so
// a private copy that drifted would put the wrong claim in front of visitors
// who have never seen the app. See the note above confidenceMeasurementFor.
const { confidenceMeasurementFor } = require('./crowd');

const router = express.Router();
const API_KEY = process.env.GOOGLE_PLACES_API_KEY;

// A wholesale clear hands every tracked address a fresh allowance, so an
// attacker cycling 5000 addresses could reset their own counter — and every
// legitimate visitor's — at will: the defence got weaker the harder it was
// pushed. Same bounded eviction as routes/guest.js's guest counter and
// utils/probeBudget.js: expire first, then evict LEAST CONSUMED first, never
// clear(). Consumption order matters for the reason those two files spell out:
// a flooder spends their 20 and only then sprays fresh addresses, so their own
// entry is the oldest AND the fullest — an age-ordered drop (or a clear)
// deletes precisely the counter they wanted gone, while consumption order
// makes recovering it cost thousands of addresses that each already spent.
const IP_LIMIT = 20;          // requests per address per rolling hour
const IP_WINDOW_MS = 3600_000;
const IP_MAX_ENTRIES = 5000;  // ceiling on tracked addresses
const IP_LOW_WATER = Math.floor(IP_MAX_ENTRIES * 0.9);
const ipHits = new Map(); // ip -> [timestamps], each list capped at IP_LIMIT
let dayKey = new Date().toISOString().slice(0, 10);
let dayCount = 0;

function evictIpHits(now) {
  // Expire pass first: an address with nothing live in the window is free to
  // forget. Order-independent, so no delete-before-set dance is needed for
  // this map anywhere in the file — the fallback below sorts by consumption,
  // not insertion age (routes/guest.js records the same non-rule).
  for (const [k, v] of ipHits) {
    const live = v.filter((t) => now - t < IP_WINDOW_MS);
    if (live.length === 0) ipHits.delete(k);
    else if (live.length !== v.length) ipHits.set(k, live);
  }
  if (ipHits.size <= IP_MAX_ENTRIES) return;
  const byConsumption = [...ipHits.entries()].sort((a, b) => a[1].length - b[1].length);
  for (const [k] of byConsumption) {
    if (ipHits.size <= IP_LOW_WATER) break;
    ipHits.delete(k);
  }
}

// For a request that reaches Railway directly, that entry is the visitor and this gate
// means what it says.
let forwardingShapeLogged = false;
function reportForwardingShape(req) {
  if (forwardingShapeLogged) return;
  const xff = req.headers && req.headers['x-forwarded-for'];
  if (!xff) return;
  forwardingShapeLogged = true;
  const hops = String(xff).split(',').map((s) => s.trim()).filter(Boolean);
  const ipIsLastHop = req.ip === hops[hops.length - 1];
  console.warn(`[PublicDemo] forwarding chain on the demo gate: ${hops.length} hop(s), req.ip is the last hop: ${ipIsLastHop}`);
}

const RELAY_MAX_SKEW_S = 120;
const RELAY_MIN_SECRET = 16;

function relaySecret() {
  const raw = process.env.RELAY_SIGNING_SECRET;
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return v.length >= RELAY_MIN_SECRET ? v : null;
}

// One string per header or nothing: Node hands a repeated header over as an
// array, and a request carrying two of these did not come from the relay.
function singleHeader(req, name) {
  const v = req && req.headers ? req.headers[name] : undefined;
  return typeof v === 'string' ? v : null;
}

// Whether a request's relay headers are believed, and the address if so. The
// status names why not, for the log line below; it never carries an address.
function relayVerdict(req, nowMs = Date.now()) {
  const secret = relaySecret();
  const ip = singleHeader(req, 'x-flock-relay-ip');
  const ts = singleHeader(req, 'x-flock-relay-ts');
  const sig = singleHeader(req, 'x-flock-relay-sig');
  if (!ip && !ts && !sig) return { status: secret ? 'absent' : 'off' };
  if (!secret) return { status: 'unconfigured' };
  if (!ip || !ts || !sig) return { status: 'incomplete' };
  if (ip.length > 64 || net.isIP(ip) === 0) return { status: 'bad-address' };
  if (!/^\d{1,12}$/.test(ts)) return { status: 'bad-timestamp' };
  if (Math.abs(Math.floor(nowMs / 1000) - Number(ts)) > RELAY_MAX_SKEW_S) return { status: 'stale' };
  if (!/^[0-9a-f]{64}$/i.test(sig)) return { status: 'bad-signature' };
  const expected = crypto.createHmac('sha256', secret).update(`${ip}.${ts}`).digest();
  const given = Buffer.from(sig, 'hex');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { status: 'bad-signature' };
  }
  return { status: 'valid', ip: ip.toLowerCase() };
}

// Once per verdict per process, so a deploy's logs say whether the relay's signatures are
// arriving and being believed without printing anyone's address.
const relayStatusesLogged = {};
function reportRelayVerdict(status) {
  if (status === 'off' || relayStatusesLogged[status]) return;
  relayStatusesLogged[status] = true;
  console.warn(`[PublicDemo] relay signature on the demo gate: ${status}`);
}

// Who is asking, for both per-visitor meters in this file: allowDemo's hourly window and
// the three-venues-a-day cap below.
function visitorKey(req, nowMs) {
  const verdict = relayVerdict(req, nowMs);
  reportRelayVerdict(verdict.status);
  if (verdict.status === 'valid') return verdict.ip;
  return (req && req.ip) || 'unknown';
}

function allowDemo(req) {
  // Measured from the gate rather than from either route, so both endpoints
  // feed the one report above.
  reportForwardingShape(req);
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dayKey) { dayKey = today; dayCount = 0; }
  if (dayCount >= 600) return false;

  const now = Date.now();
  const ip = visitorKey(req, now);
  const hits = (ipHits.get(ip) || []).filter(t => now - t < IP_WINDOW_MS);
  if (hits.length >= IP_LIMIT) return false; // a refusal consumes nothing
  hits.push(now);
  ipHits.set(ip, hits);
  if (ipHits.size > IP_MAX_ENTRIES) evictIpHits(now);
  dayCount++;
  return true;
}

// LiveDemo.js shows this text first on a 429 or 503, and api/demo-relay.js sends the same
// sentence.
const DEMO_BUSY_MSG = 'The demo cannot answer right now. The full thing is in the app.';

// allowDemo above caps requests per IP and per day, and the Places ledger has
// carried an unauthenticated share (utils/placesBudget.js
// UNAUTH_DAILY). The weather and Ticketmaster ledgers did not: this file called
// getWeather and predictBusyness with no caller identity at all, which the two
// gates read as "background traffic" and charged against the global ceiling
// alone. Measured: one card here is 24 Ticketmaster calls
// (1 for the score, 23 more for the 24-hour forecast), so 63 requests emptied a
// 1500-call day for the whole product, out of the 600 requests allowDemo will
// serve. Weather was the same shape: four anonymous requests against the live
// preview moved the shared meter by five.
//
// This marker is what puts those calls in the unauthenticated bucket, so they
// are bounded by a SHARE of each day rather than by the whole of it. See
// services/weatherService.js WX_UNAUTH_DAILY and services/mlPredictor.js
// EVENT_UNAUTH_DAILY.
const ANON = Object.freeze({ anonymous: true });

// Bounded eviction instead: expired entries first, then soonest-to-expire, down to a
// low-water mark.
const CACHE_MAX_ENTRIES = 500;
const CACHE_LOW_WATER = Math.floor(CACHE_MAX_ENTRIES * 0.9);
const cache = new Map(); // key -> { data, expires }
function getCache(key) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.data;
  cache.delete(key);
  return null;
}
function setCache(key, data, ttlMs) {
  cache.set(key, { data, expires: Date.now() + ttlMs });
  if (cache.size <= CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of cache) { if (v.expires <= now) cache.delete(k); }
  if (cache.size <= CACHE_MAX_ENTRIES) return;
  const byExpiry = [...cache.entries()].sort((a, b) => a[1].expires - b[1].expires);
  for (const [k] of byExpiry) {
    if (cache.size <= CACHE_LOW_WATER) break;
    cache.delete(k);
  }
}

// --- helpers --------------------------------------------------------------
function priceLevelToNum(priceLevel) {
  const map = {
    PRICE_LEVEL_FREE: 0,
    PRICE_LEVEL_INEXPENSIVE: 1,
    PRICE_LEVEL_MODERATE: 2,
    PRICE_LEVEL_EXPENSIVE: 3,
    PRICE_LEVEL_VERY_EXPENSIVE: 4,
  };
  return map[priceLevel] ?? null;
}

function toVenueShape(p, localDay) {
  let openHour = null, closeHour = null, closeMinute = 0;
  const periods = p.currentOpeningHours?.periods;
  const hoursByDay = buildHoursByDay(periods);
  const timeZone = placeTimeZone(p);
  if (hoursByDay) {
    // The venue's own day beats the visitor's: a place in LA is still on
    // Friday's hours while a visitor in London has rolled over to Saturday.
    const venueDay = venueLocalNow(p.utcOffsetMinutes, undefined, timeZone)?.day;
    const today = venueDay != null ? venueDay : (localDay != null ? localDay : new Date().getDay());
    // Scalars stay for anything still reading a single window; hoursByDay is
    // what actually decides open/closed now.
    const todayWindow = (hoursByDay[today] || [])[0];
    if (todayWindow) {
      openHour = todayWindow.open;
      closeHour = todayWindow.close;
      closeMinute = todayWindow.closeMinute;
    }
  }
  return {
    hoursByDay,
    closeMinute,
    place_id: p.id,
    name: p.displayName?.text || '',
    formatted_address: p.formattedAddress || '',
    rating: p.rating || null,
    user_ratings_total: p.userRatingCount || 0,
    price_level: priceLevelToNum(p.priceLevel),
    types: p.types || [],
    location: p.location || null,
    isOpen: p.currentOpeningHours?.openNow ?? null,
    openHour,
    closeHour,
    // The venue shape is what predictBusyness scores, and it reads utcOffsetMinutes to
    // build the Ticketmaster query window (trueEventInstant).
    utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
    // The venue's IANA zone (PLACE_FIELDS asks for it).
    timeZone,
  };
}

/* The demo draws one pin per venue, but a browser only fetches the pins it actually
   paints, so the venues below the fold and the cards nobody taps stay uncached. */
const WARM_MIN_DAY_REMAINING = 32;
let warmInFlight = false;
async function warmDemoPhotos(rows, req) {
  if (warmInFlight) return;
  const refs = (rows || [])
    .map((v) => {
      const m = /[?&]ref=([^&]+)/.exec(String(v && v.photo_url) || '');
      return m ? decodeURIComponent(m[1]) : null;
    })
    .filter(Boolean);
  if (refs.length === 0) return;
  warmInFlight = true;
  try {
    const { warmPhoto, photoProxyStatus } = require('./venueSearch');
    const status = await photoProxyStatus();
    if (!status || status.dayRemaining < WARM_MIN_DAY_REMAINING) return;
    for (const ref of refs) {
      try { await warmPhoto(ref, 400, req); } catch { /* opportunistic */ }
    }
  } catch (err) {
    console.warn('[PublicDemo] photo warm skipped:', err.message);
  } finally {
    warmInFlight = false;
  }
}

// See utils/venueZone.js for what it is for.
const PLACE_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.priceLevel,places.types,places.currentOpeningHours,places.utcOffsetMinutes,places.timeZone,places.location,places.photos';

// The full venue card: current score + best time + peak + 12h forecast.
async function buildCard(v, weather, clock, preScored, place) {
  // The caller hands its score in when it already has one.
  if (!preScored) await mlPredictor.prefetchStripEvents(v, clock.localHour, 24, clock.time, ANON);
  const first = preScored || await mlPredictor.predictBusyness(v, weather, clock.time, ANON);
  const fullDay = await mlPredictor.predictHourlyForecast(v, weather, clock.localHour, 24, clock.time, ANON);
  // The dial and the bars agree on whether the venue has a curve.
  const scored = await mlPredictor.agreeWithStrip(first, fullDay, v, weather, clock.time, ANON);
  const hourly = fullDay.slice(0, 12);
  const barClock = stripClock(hourly, clock.localHour);
  // Peak is read off the 12 hours the chart draws, so the rush it names is a bar you can
  // see.
  const peakResult = findPeakTime(hourly, v, { startDay: clock.localDay });
  const best = recommendBestTime(fullDay, v, peakResult.startIdx, peakResult.endIdx, v.isOpen, {
    currentHour: clock.localHour,
    currentDay: clock.localDay, // so a Monday-closed venue isn't sent tonight
    currentScore: scored.score, // the number on the dial, not a different hour's
  });
  // Entry 0 is scored at the same instant as the dial, so this must hold. If it
  // ever stops holding, the card is lying about one of the two numbers.
  if (hourly.length && hourly[0].score !== scored.score) {
    console.error(`[PublicDemo] dial/chart mismatch for ${v.place_id}: ${scored.score} vs ${hourly[0].score}`);
  }
  return {
    place_id: v.place_id,
    name: v.name,
    // 400 is the size the photo proxy snaps a card request to, and the area
    // search's pin row asks for 400 too. The width is half of photoCacheKey
    // (services/photoStore.js), so holding both to ONE width makes the pin and
    // the card one purchase for one photograph instead of two.
    photo_url: place?.photos?.[0]?.name
      ? `/api/venues/photo?ref=${encodeURIComponent(place.photos[0].name)}&maxwidth=400`
      : null,
    // Who took that photo, for the credit Google requires on it. The pins
    // carry no credit: a 46px disc opens this card, which shows it.
    photo_attribution: place?.photos?.[0]?.name ? photoCredit(place.photos[0]) : null,
    address: v.formatted_address,
    rating: v.rating,
    reviews: v.user_ratings_total,
    price_level: v.price_level,
    is_open: v.isOpen,
    score: scored.score,
    // The public demo hedges exactly like the in-app card. This surface is
    // read by people who have never used the app, so an unhedged word here is
    // the first claim the product makes and the least defensible one.
    label: publishedLabel(scored.score, describePredictionSupport(scored.predictionMethod, 0)),
    // The hedge above already carries it in prose; this is the same answer for a client
    // that reads fields instead of words (snake_case, this surface's convention).
    confidence_basis: describePredictionSupport(scored.predictionMethod, 0).basis,
    // Through describePublishedArithmetic like every surface: the demo blends no reports
    // and applies no owner reading, so nothing here adjusts it.
    ...(describePublishedArithmetic(scored) ? { number_source: describePublishedArithmetic(scored) } : {}),
    confidence: scored.confidence,
    // The confidence above is the free half of this demo and is published to people who
    // have no account, so it is the FIRST number this product shows anyone.
    confidence_measurement: confidenceMeasurementFor(scored, scored.confidence, 0),
    best_time: best.text,
    // Which bar the chart should mark.
    best_hour: best.dayOffset === 0 ? best.hourLabel : null,
    best_index: (best.dayOffset === 0 && best.index >= 0 && best.index < hourly.length && best.hourLabel)
      ? best.index
      : null,
    // True when the answer is "now" rather than a named hour, so the card can
    // stop printing "Best time to go: Packed now, and it stays that way".
    best_is_now: best.hourLabel == null,
    peak_hours: peakResult.text,
    // `open` per hour so closed hours can't be drawn as a crowd. A shut venue
    // has no crowd, whatever the model thinks the hour looks like.
    hourly: hourly.map((h, i) => {
      const at = barClock[i];
      return {
        hour: h.hour,
        label: h.label,
        score: h.score,
        // The demo rebuilds entries field by field, so without this line the public strip
        // silently drops what mlPredictor now says about every hour.
        predictionMethod: h.predictionMethod || null,
        ...(h.numberSource ? { numberSource: h.numberSource } : {}),
        ...(typeof h.liveReadings === 'boolean' ? { liveReadings: h.liveReadings } : {}),
        // Google's openNow wins for the "Now" bar.
        open: (i === 0 && v.isOpen != null)
          ? v.isOpen
          : isOpenAt(v, at.hour, clock.localDay + at.dayOffset),
      };
    }),
    as_of: Date.now(),
  };
}

// The freshness line is drawn from this, not from the client's own clock: a phone whose
// clock is four minutes fast would otherwise read a fresh card as "4m ago".
function withAge(card) {
  if (!card || typeof card.as_of !== 'number') return card;
  return { ...card, age_ms: Math.max(0, Date.now() - card.as_of) };
}

// This file had NO gate. When PAYWALL_ENABLED goes true, an account that has
// spent its ten monthly forecasts gets `bestTime: null, hourly: []` from
// GET /api/crowd/:placeId (see the gate in routes/crowd.js) while THIS
// endpoint — no auth, no account, no meter, a URL anyone can curl — kept
// handing out the same venue's best time, peak window and 12-hour curve. That
// is not a leak around the edge of the paywall, it is a cheaper door than the
// paid one, and it would have made PAYWALL-DECISION.md an argument about a
// meter nobody had to touch.
const DEMO_LOCKED_FORECAST = Object.freeze({
  best_time: null,
  best_hour: null,
  best_index: null,
  best_is_now: null,
  peak_hours: null,
  hourly: Object.freeze([]),
});

function gateDemoCard(card) {
  if (!card || !paywallEnabled()) return card;
  return { ...card, ...DEMO_LOCKED_FORECAST, forecast_locked: true };
}

// The app covers the live level once a free account has spent its thirty
// venues for the month (routes/crowd.js lockedCard and crowdVisibility). This
// demo went on printing it for any venue to anyone, so an account at its limit
// could sign out and read the map here instead: allowDemo above allows 20
// requests an address an hour, and a cache HIT never consults it at all, which
// left hundreds of venues a day behind a door with no meter on it.
const DEMO_FREE_VENUES = 3;
const REVEAL_MAX_ENTRIES = 5000;
const REVEAL_LOW_WATER = Math.floor(REVEAL_MAX_ENTRIES * 0.9);
const demoReveals = new Map(); // address -> { day: 'YYYY-MM-DD', ids: Set<place id> }, at most three ids

function evictDemoReveals(today) {
  for (const [k, v] of demoReveals) {
    if (v.day !== today) demoReveals.delete(k);
  }
  if (demoReveals.size <= REVEAL_MAX_ENTRIES) return;
  const byConsumption = [...demoReveals.entries()].sort((a, b) => a[1].ids.size - b[1].ids.size);
  for (const [k] of byConsumption) {
    if (demoReveals.size <= REVEAL_LOW_WATER) break;
    demoReveals.delete(k);
  }
}

// Whether this visitor may be shown the crowd level for this venue, and if so,
// records that they were. A missing id is never shown: it cannot be counted.
function mayShowCrowd(req, placeId) {
  if (!paywallEnabled()) return true;
  if (typeof placeId !== 'string' || !placeId) return false;
  const today = new Date().toISOString().slice(0, 10);
  const key = visitorKey(req);
  let entry = demoReveals.get(key);
  if (!entry || entry.day !== today) entry = { day: today, ids: new Set() };
  if (!entry.ids.has(placeId)) {
    if (entry.ids.size >= DEMO_FREE_VENUES) return false;
    entry.ids.add(placeId);
  }
  demoReveals.set(key, entry);
  if (demoReveals.size > REVEAL_MAX_ENTRIES) evictDemoReveals(today);
  return true;
}

// What a covered card or pin keeps: facts about the place, never a reading. An
// allowlist for the reason routes/crowd.js LOCKED_CARD_KEEP gives: a field
// added to the card later stays off a covered response by default instead of
// shipping by default. A covered card still shows its photo, so it keeps the
// credit that goes with it: the photo without photo_attribution is a Places
// photo drawn with nobody's name on it (website/LiveDemo.js draws the two
// together).
const DEMO_CARD_KEEP = Object.freeze([
  'place_id', 'name', 'photo_url', 'photo_attribution', 'address', 'rating', 'reviews', 'price_level', 'is_open', 'as_of', 'age_ms',
]);
const DEMO_PIN_KEEP = Object.freeze([
  'place_id', 'name', 'address', 'rating', 'price_level', 'lat', 'lng', 'is_open', 'photo_url',
]);

function keepOnly(obj, keys) {
  const out = {};
  for (const k of keys) {
    if (obj && Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  }
  return out;
}

function coverDemoCard(card) {
  return {
    ...keepOnly(card, DEMO_CARD_KEEP),
    score: null,
    label: null,
    confidence_basis: null,
    // Null beside null: no number here for a measurement block to describe.
    confidence: null,
    confidence_measurement: null,
    ...DEMO_LOCKED_FORECAST,
    forecast_locked: true,
    crowd_locked: true,
  };
}

// A pin never carries a confidence (see the pin row below), so a covered one
// does not grow the key either.
function coverDemoPin(v) {
  return { ...keepOnly(v, DEMO_PIN_KEEP), score: null, label: null, confidence_basis: null, crowd_locked: true };
}

function presentCard(card, req) {
  const aged = withAge(card);
  if (aged && !mayShowCrowd(req, aged.place_id)) return coverDemoCard(aged);
  return gateDemoCard(aged);
}

// The area search, card and pins together.
function presentArea(result, req) {
  if (!result || !Array.isArray(result.venues)) return result;
  const card = result.card ? presentCard(result.card, req) : null;
  const venues = result.venues.map((v) => (mayShowCrowd(req, v.place_id) ? v : coverDemoPin(v)));
  return card ? { ...result, venues, card } : { ...result, venues };
}

// Visitors' clocks, not Railway's: the server runs UTC, so scoring "now" with
// server time shifts every prediction by the visitor's UTC offset. Same
// localHour/localDay contract as GET /api/crowd.
function clockFor(localHour, localDay, now) {
  const t = now ? new Date(now) : new Date();
  t.setDate(t.getDate() + weekdayOffset(t.getDay(), localDay));
  t.setHours(localHour, 0, 0, 0);
  return { time: t, localHour, localDay };
}

function clientNow(req) {
  const now = new Date();
  const localHour = req.query.localHour != null ? parseInt(req.query.localHour, 10) : now.getHours();
  const localDay = req.query.localDay != null ? parseInt(req.query.localDay, 10) : now.getDay();
  return clockFor(localHour, localDay);
}

// When Google tells us the venue's UTC offset we use the venue's own clock, so "a time in
// the future" is true at the door.
function venueClock(place, fallback) {
  const local = venueLocalNow(place?.utcOffsetMinutes, undefined, placeTimeZone(place));
  return local ? clockFor(local.hour, local.day) : fallback;
}

// Logged after the answer has gone, so it costs the visitor nothing.
const SLOW_BUILD_MS = 1500;
function logBuildTime(phases, venueCount) {
  const total = phases.card - phases.start;
  if (!(total >= SLOW_BUILD_MS)) return;
  const s = (a, b) => `${((phases[b] - phases[a]) / 1000).toFixed(1)} s`;
  console.log(
    `[PublicDemo] slow area build ${(total / 1000).toFixed(1)} s: Places search ${s('start', 'places')}, `
    + `weather and events ${s('places', 'weather')}, ${venueCount} venue(s) scored ${s('weather', 'venues')}, `
    + `featured card ${s('venues', 'card')}`
  );
}

router.get('/demo/venues',
  [
    // Shape first: a repeated key arrives as an array and passes each rule element by
    // element.
    scalarOnly(query('lat'), 'lat').isFloat({ min: -90, max: 90 }),
    scalarOnly(query('lng'), 'lng').isFloat({ min: -180, max: 180 }),
    scalarOnly(query('q').optional(), 'q').trim().isLength({ max: 60 }),
    query('localHour').optional().isInt({ min: 0, max: 23 }),
    query('localDay').optional().isInt({ min: 0, max: 6 }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      if (!API_KEY) return res.status(503).json({ error: DEMO_BUSY_MSG });

      const lat = +(+req.query.lat).toFixed(2); // ~1km buckets = shared cache
      const lng = +(+req.query.lng).toFixed(2);
      const q = (req.query.q || 'restaurants and bars').toLowerCase();
      const { time: scoreTime, localHour, localDay } = clientNow(req);

      // localDay changes the score, so it MUST be in the key — otherwise a
      // weekend request could poison the weekday cache.
      const cacheKey = `area:${lat}:${lng}:${q}:${localDay}:${localHour}`;
      const cached = getCache(cacheKey);
      // A cache hit is minutes old and says so. Stamping age at build time
      // would let a 19-minute-old card claim "updated just now".
      if (cached) return res.json(presentArea(cached, req));

      if (!allowDemo(req)) return res.status(429).json({ error: DEMO_BUSY_MSG });
      if (!allowGlobalPlacesCall(1)) return res.status(429).json({ error: DEMO_BUSY_MSG });
      // Where a cold build's time goes (logBuildTime, below the route).
      const phases = { start: Date.now() };

      // An upstream failure is now an explicit 503 the page can be honest about; only a
      // real zero-result search returns 200 with an empty list.
      let resp;
      try {
        resp = await fetch('https://places.googleapis.com/v1/places:searchText', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': API_KEY,
            'X-Goog-FieldMask': PLACE_FIELDS,
          },
          body: JSON.stringify({
            textQuery: q,
            maxResultCount: 8,
            locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: 8000.0 } },
          }),
          // A timeout lands in the catch below, which already turns
          // an unreachable upstream into an honest 503.
          signal: upstreamSignal('places'),
        });
      } catch (netErr) {
        console.error('[PublicDemo] Places search unreachable:', netErr.message);
        recordPlacesResult(false, 'unreachable');
        return res.status(503).json({ error: DEMO_BUSY_MSG, unavailable: true });
      }
      if (!resp.ok) {
        console.error(`[PublicDemo] Places search failed: HTTP ${resp.status}`);
        recordPlacesResult(false, `HTTP ${resp.status}`);
        return res.status(503).json({ error: DEMO_BUSY_MSG, unavailable: true });
      }

      const data = await resp.json();
      if (data.error) {
        console.error('[PublicDemo] Places search error:', data.error.message || data.error.status);
        recordPlacesResult(false, 'error body');
        return res.status(503).json({ error: DEMO_BUSY_MSG, unavailable: true });
      }
      recordPlacesResult(true);
      const places = (data.places || []).filter(p => p.location);
      // Cached like any other answer.
      if (places.length === 0) {
        const empty = { venues: [] };
        setCache(cacheKey, empty, 20 * 60_000);
        return res.json(empty);
      }

      // One weather lookup for the whole area; venues scored in parallel —
      // serial scoring made the first paint feel like dial-up.
      phases.places = Date.now();
      const localDayParam = req.query.localDay != null ? parseInt(req.query.localDay, 10) : null;
      const visitorClock = { time: scoreTime, localHour, localDay };
      const shaped = places.map((p) => ({ p, v: toVenueShape(p, localDayParam), clock: venueClock(p, visitorClock) }));
      // A day of events per neighbourhood, because the card at the end needs the day.
      const [weather] = await Promise.all([
        getWeather(lat, lng, ANON).catch(() => null),
        ...shaped.map(({ v, clock }) => mlPredictor.prefetchStripEvents(v, clock.localHour, 24, clock.time, ANON)),
      ]);
      phases.weather = Date.now();

      const venues = (await Promise.all(shaped.map(async ({ p, v, clock }) => {
        try {
          const scored = await mlPredictor.predictBusyness(v, weather, clock.time, ANON);
          return {
            _place: p,
            _shape: v,
            _clock: clock,
            _scored: scored,
            place_id: v.place_id,
            name: v.name,
            address: v.formatted_address,
            rating: v.rating,
            price_level: v.price_level,
            lat: v.location.latitude,
            lng: v.location.longitude,
            is_open: v.isOpen,
            // The photo proxy takes a Google photo resource ref, not a place id.
            //
            // routes/venueSearch.js photoUrl carries this same rule for the app:
            // never mint a second width for a photo already paid for.
            photo_url: p.photos?.[0]?.name ? `/api/venues/photo?ref=${encodeURIComponent(p.photos[0].name)}&maxwidth=400` : null,
            score: scored.score,
            label: publishedLabel(scored.score, describePredictionSupport(scored.predictionMethod, 0)),
            confidence_basis: describePredictionSupport(scored.predictionMethod, 0).basis,
            // NO `confidence` on a pin, and therefore no measurement block.
          };
        } catch { return null; } // skip venues the model can't score
      }))).filter(Boolean);

      // Embed the busiest venue's full card so the section renders in ONE round trip
      // instead of venues -> card chaining.
      phases.venues = Date.now();
      let card = null;
      if (venues.length > 0) {
        try {
          const rank = (a, b) => (Number(b.is_open !== false) - Number(a.is_open !== false)) || (b.score - a.score);
          const feature = [...venues].sort(rank)[0];
          card = await buildCard(feature._shape, weather, feature._clock, feature._scored, feature._place);
          // The pin and the dial stay one prediction when the card scored its
          // dial again beside its strip (mlPredictor.agreeWithStrip), so the
          // pin takes the card's three crowd fields. They are built by the
          // same expressions from the same answer, so a card that was not
          // scored again writes back exactly the values the pin holds.
          feature.score = card.score;
          feature.label = card.label;
          feature.confidence_basis = card.confidence_basis;
        } catch { /* card arrives via the venue endpoint instead */ }
      }

      const result = {
        venues: venues.map(({ _place, _shape, _clock, _scored, ...v }) => v),
        ...(card ? { card } : {}),
      };

      setCache(cacheKey, result, 20 * 60_000);
      res.json(presentArea(result, req));
      phases.card = Date.now();
      logBuildTime(phases, venues.length);
      warmDemoPhotos(result.venues, req);
    } catch (err) {
      console.error('[PublicDemo] venues error:', err.message);
      res.status(500).json({ error: DEMO_BUSY_MSG });
    }
  }
);

router.get('/demo/venue/:placeId',
  [
    param('placeId').trim().isLength({ min: 1, max: 200 }).bail()
      .custom((v) => isPlaceIdShaped(v)).withMessage('placeId is not a valid place id'),
    query('localHour').optional().isInt({ min: 0, max: 23 }),
    query('localDay').optional().isInt({ min: 0, max: 6 }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      if (!API_KEY) return res.status(503).json({ error: DEMO_BUSY_MSG });

      const placeId = req.params.placeId;
      const { time: scoreTime, localHour, localDay } = clientNow(req);
      const cacheKey = `venue:${placeId}:${localDay}:${localHour}`;
      const cached = getCache(cacheKey);
      if (cached) return res.json(presentCard(cached, req));

      if (!allowDemo(req)) return res.status(429).json({ error: DEMO_BUSY_MSG });
      // One paid Place Details call per cache miss. Same reasoning as the area
      // search above: the per-IP demo gate is not a spending control.
      if (!allowGlobalPlacesCall(1)) return res.status(429).json({ error: DEMO_BUSY_MSG });

      // Only a real 404 from Google means "Venue not found".
      let resp;
      try {
        resp = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
          headers: {
            'X-Goog-Api-Key': API_KEY,
            'X-Goog-FieldMask': PLACE_FIELDS.replaceAll('places.', ''),
          },
          signal: upstreamSignal('places'), // an earlier change
        });
      } catch (netErr) {
        console.error('[PublicDemo] Places details unreachable:', netErr.message);
        recordPlacesResult(false, 'unreachable');
        return res.status(503).json({ error: DEMO_BUSY_MSG, unavailable: true });
      }
      if (!resp.ok) {
        // A 404 is Google ANSWERING, so it is health, not an outage.
        let body = null;
        try { body = await resp.json(); } catch { /* no readable body */ }
        if (resp.status === 404 || isPlaceNotFoundAnswer(resp.status, body?.error)) {
          recordPlacesResult(true);
          return res.status(404).json({ error: 'Venue not found' });
        }
        console.error(`[PublicDemo] Places details failed: HTTP ${resp.status}`);
        recordPlacesResult(false, `HTTP ${resp.status}`);
        return res.status(503).json({ error: DEMO_BUSY_MSG, unavailable: true });
      }

      const p = await resp.json();
      if (p.error || !p.id) return res.status(404).json({ error: 'Venue not found' });
      recordPlacesResult(true);

      const v = toVenueShape(p, req.query.localDay != null ? parseInt(req.query.localDay, 10) : null);
      const lat = v.location?.latitude;
      const lng = v.location?.longitude;
      const weather = (lat && lng) ? await getWeather(lat, lng, ANON).catch(() => null) : null;

      const result = await buildCard(v, weather, venueClock(p, { time: scoreTime, localHour, localDay }), null, p);
      setCache(cacheKey, result, 10 * 60_000);
      res.json(presentCard(result, req));
    } catch (err) {
      console.error('[PublicDemo] venue error:', err.message);
      res.status(500).json({ error: DEMO_BUSY_MSG });
    }
  }
);

// Test-only: puts the module back to a cold start so one test's spent addresses and day
// count don't leak into the next.
function resetDemoLimitsForTest() {
  ipHits.clear();
  cache.clear();
  demoReveals.clear();
  dayKey = new Date().toISOString().slice(0, 10);
  dayCount = 0;
}

module.exports = router;
function resetDemoRevealsForTest() {
  demoReveals.clear();
}

module.exports.__testables = {
  clockFor, withAge, buildCard, toVenueShape, gateDemoCard, presentCard, presentArea,
  mayShowCrowd, evictDemoReveals, demoReveals, resetDemoRevealsForTest,
  coverDemoCard, coverDemoPin, DEMO_FREE_VENUES, REVEAL_MAX_ENTRIES, REVEAL_LOW_WATER,
  // The abuse-limit internals, so __tests__/publicDemoAbuse.test.js
  // can pin the eviction ORDER and the ceilings on a seeded map instead of
  // trusting the comments above (documented-but-untested is how the clear()
  // guard shipped in the first place).
  allowDemo, evictIpHits, ipHits, setCache, getCache, cache,
  visitorKey, relayVerdict, RELAY_MAX_SKEW_S,
  resetDemoLimitsForTest,
  demoState: () => ({ dayKey, dayCount, trackedIps: ipHits.size }),
  IP_LIMIT, IP_WINDOW_MS, IP_MAX_ENTRIES, IP_LOW_WATER,
  CACHE_MAX_ENTRIES, CACHE_LOW_WATER,
  logBuildTime, SLOW_BUILD_MS,
};
