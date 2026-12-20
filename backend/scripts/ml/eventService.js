// Event Data Service — Ticketmaster + SeatGeek Enriches ML training data with nearby
// event signals.

const { sleep } = require('./config');
const { buildEventResult, HOUR_MS: EVENT_HOUR_MS } = require('../../services/eventFeatures');

// The answer is computed here from the same listing entries, with the same function, and
// storeReading writes it.
function servedEventValues(tmEvents, venueLat, venueLon, at) {
  if (!Array.isArray(tmEvents)) return null;
  if (!tmEvents.every((e) => e && e.raw && typeof e.raw === 'object')) return null;
  const when = at instanceof Date && Number.isFinite(at.getTime()) ? at : new Date();
  return buildEventResult(tmEvents.map((e) => e.raw), venueLat, venueLon, Math.floor(when.getTime() / EVENT_HOUR_MS));
}

// Haversine distance in km
function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// The model's vocabulary, not a third one.
function mapEventType(classification) {
  if (!classification) return 'other';
  const seg = (classification.segment?.name || '').toLowerCase();
  if (seg.includes('music')) return 'music';
  if (seg.includes('sport')) return 'sports';
  if (seg.includes('arts') || seg.includes('theatre')) return 'arts';
  if (seg.includes('family')) return 'family';
  return 'other';
}

// The corpus and the serving path both mean this by "nearby": 2 km, and an event whose
// own window can contain the hour being scored.
const NEARBY_KM = 2;
const EVENT_MAX_DURATION_H = 3;
// Discovery's default page, and what every per-venue query has always asked for.
const TM_PAGE_SIZE = 20;

// Every answer carries Rate-Limit-Available and Rate-Limit-Reset.
const TM_APP_RESERVE = 3700;
const tmQuota = { available: null, resetAt: null, held: 0 };

function noteTicketmasterQuota(response, now = Date.now()) {
  const header = (name) => (response && response.headers && typeof response.headers.get === 'function'
    ? response.headers.get(name) : null);
  const available = Number.parseInt(header('rate-limit-available'), 10);
  const resetAt = Number.parseInt(header('rate-limit-reset'), 10);
  if (Number.isInteger(available)) tmQuota.available = available;
  if (Number.isInteger(resetAt) && resetAt > now) tmQuota.resetAt = resetAt;
}

function ticketmasterHeld(now = Date.now()) {
  if (tmQuota.available === null) return false;
  if (tmQuota.resetAt !== null && now >= tmQuota.resetAt) {
    tmQuota.available = null;
    tmQuota.resetAt = null;
    return false;
  }
  return tmQuota.available <= TM_APP_RESERVE;
}

// Where the day stands and how many requests were held, for the collector's log.
function ticketmasterQuota() {
  return { ...tmQuota, reserve: TM_APP_RESERVE };
}

// Returns { events, total } or null.
async function fetchTicketmasterPage(lat, lon, radiusKm = NEARBY_KM, at = new Date(), size = TM_PAGE_SIZE, page = 0) {
  const apiKey = process.env.TICKETMASTER_API_KEY;
  // No key is a provider that cannot answer, never an empty answer.
  if (!apiKey) return null;
  // Neither is the app's share of the day's calls (TM_APP_RESERVE above).
  if (ticketmasterHeld()) {
    tmQuota.held++;
    return null;
  }

  try {
    const HOUR_MS = 60 * 60 * 1000;
    const tsHour = Math.floor(at.getTime() / HOUR_MS);
    const startDt = new Date((tsHour - EVENT_MAX_DURATION_H) * HOUR_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const endDt = new Date((tsHour + 1) * HOUR_MS - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const params = new URLSearchParams({
      apikey: apiKey,
      latlong: `${lat},${lon}`,
      radius: radiusKm,
      unit: 'km',
      size,
      sort: 'date,asc',
      startDateTime: startDt,
      endDateTime: endDt,
    });
    if (Number.isInteger(page) && page > 0) params.set('page', String(page));

    // Timeout: this sits inside the paid BestTime collection loop — a hung
    // event API must not stall the whole run.
    const response = await fetch(`https://app.ticketmaster.com/discovery/v2/events.json?${params}`,
      { signal: AbortSignal.timeout(15000) });
    noteTicketmasterQuota(response);
    if (!response.ok) return null;

    const data = await response.json();
    const events = data._embedded?.events || [];
    const total = Number.isInteger(data.page?.totalElements) ? data.page.totalElements : null;

    return {
      events: events.map(e => ({
        name: e.name,
        type: mapEventType(e.classifications?.[0]),
        lat: parseFloat(e._embedded?.venues?.[0]?.location?.latitude || 0),
        lon: parseFloat(e._embedded?.venues?.[0]?.location?.longitude || 0),
        startTime: e.dates?.start?.dateTime || null,
        size: parseInt(e._embedded?.venues?.[0]?.generalInfo?.capacity || 0, 10) || null,
        raw: e,
      })),
      total,
    };
  } catch (err) {
    console.error('[ML:Events] Ticketmaster error:', err.message);
    return null;
  }
}

// The per-venue query: the events, or null when Ticketmaster could not answer.
async function fetchTicketmasterEvents(lat, lon, radiusKm = NEARBY_KM, at = new Date()) {
  const page = await fetchTicketmasterPage(lat, lon, radiusKm, at);
  return page ? page.events : null;
}

async function fetchSeatGeekEvents(lat, lon, radiusKm = 5) {
  const clientId = process.env.SEATGEEK_CLIENT_ID;
  // Same rule: SEATGEEK_CLIENT_ID is unset in every environment today,
  // and [] here read as an answered-empty vote toward observed=true.
  if (!clientId) return null;

  try {
    const radiusMi = Math.round(radiusKm * 0.621371);
    const params = new URLSearchParams({
      client_id: clientId,
      lat: lat,
      lon: lon,
      range: `${radiusMi}mi`,
      per_page: 20,
      sort: 'datetime_local.asc',
    });

    const response = await fetch(`https://api.seatgeek.com/2/events?${params}`,
      { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return null;

    const data = await response.json();
    const events = data.events || [];

    return events.map(e => ({
      name: e.title,
      type: e.type || 'other',
      lat: e.venue?.location?.lat || 0,
      lon: e.venue?.location?.lon || 0,
      startTime: e.datetime_utc || null,
      size: e.venue?.capacity || null,
    }));
  } catch (err) {
    console.error('[ML:Events] SeatGeek error:', err.message);
    return null;
  }
}

// The reason vocabulary EXTENDS 045's three values on purpose.
async function getNearestEvent(venueLat, venueLon, radiusKm = NEARBY_KM, at = new Date()) {
  const [tmEvents, sgEvents] = await Promise.all([
    fetchTicketmasterEvents(venueLat, venueLon, radiusKm, at),
    fetchSeatGeekEvents(venueLat, venueLon, radiusKm),
  ]);
  return nearestEventFromAnswers(tmEvents, sgEvents, venueLat, venueLon, at);
}

// One venue's answer from what the providers returned for it: an array per provider that
// answered, null per provider that could not.
function nearestEventFromAnswers(tmEvents, sgEvents, venueLat, venueLon, at = new Date()) {
  const out = nearestEventCore(tmEvents, sgEvents, venueLat, venueLon, at);
  // Only on a measured answer: an unmeasured one writes NULL feature columns
  // (migration 045), whatever a partial listing would have said.
  if (out.observed === true) {
    const served = servedEventValues(tmEvents, venueLat, venueLon, at);
    if (served) out.served = served;
  }
  return out;
}

function nearestEventCore(tmEvents, sgEvents, venueLat, venueLon, at = new Date()) {
  // A fetcher returns NULL when it could not answer (no key, HTTP failure, timeout) and
  // an ARRAY when it answered, empty included.
  const answered = [tmEvents, sgEvents].filter((r) => Array.isArray(r));
  if (answered.length === 0) {
    return {
      event_nearby: null, event_distance_km: null, event_size: null,
      event_type: null, event_hours_until: null,
      observed: false, reason: 'lookup_failed',
    };
  }

  const allEvents = answered.flat();
  if (allEvents.length === 0) {
    return {
      event_nearby: false, event_distance_km: null, event_size: null,
      event_type: null, event_hours_until: null,
      observed: true, reason: null,
    };
  }

  const now = at instanceof Date && Number.isFinite(at.getTime()) ? at : new Date();
  const HOUR_MS = 60 * 60 * 1000;
  const tsHour = Math.floor(now.getTime() / HOUR_MS);
  const windowOpen = (tsHour - EVENT_MAX_DURATION_H) * HOUR_MS;
  const windowClose = (tsHour + 1) * HOUR_MS;
  let nearest = null;
  let nearestDist = Infinity;
  // Measurability is judged over EVERY event, before the two filters: an event
  // with no coordinates is unmeasurable whether or not it is close or current,
  // and that distinction is what `events_without_coordinates` reports.
  let anyMeasurable = false;

  for (const event of allEvents) {
    if (!event.lat || !event.lon) continue;
    anyMeasurable = true;
    if (event.startTime) {
      const startedAt = new Date(event.startTime).getTime();
      if (!Number.isFinite(startedAt) || startedAt < windowOpen || startedAt >= windowClose) continue;
    }
    const dist = distanceKm(venueLat, venueLon, event.lat, event.lon);
    if (dist > NEARBY_KM) continue;
    if (dist < nearestDist) {
      nearestDist = dist;
      nearest = event;
    }
  }

  // The providers answered and nothing they returned is near this venue in this hour.
  if (!nearest && anyMeasurable) {
    return {
      event_nearby: false, event_distance_km: null, event_size: null,
      event_type: null, event_hours_until: null,
      observed: true, reason: null,
    };
  }

  if (!nearest) {
    return { event_nearby: null, event_distance_km: null, event_size: null,
             event_type: null, event_hours_until: null,
             observed: false, reason: 'events_without_coordinates' };
  }

  // Calculate hours until event
  let hoursUntil = null;
  if (nearest.startTime) {
    const eventTime = new Date(nearest.startTime);
    hoursUntil = Math.round((eventTime - now) / (1000 * 60 * 60));
  }

  return {
    event_nearby: true,
    event_distance_km: Math.round(nearestDist * 10) / 10,
    event_size: nearest.size,
    event_type: nearest.type,
    event_hours_until: hoursUntil,
    observed: true,
    reason: null,
  };
}

module.exports = {
  getNearestEvent, fetchTicketmasterEvents, fetchTicketmasterPage, fetchSeatGeekEvents,
  nearestEventFromAnswers, servedEventValues, distanceKm, NEARBY_KM, TM_PAGE_SIZE,
  ticketmasterQuota, TM_APP_RESERVE,
  __test: {
    resetTicketmasterQuota() { tmQuota.available = null; tmQuota.resetAt = null; tmQuota.held = 0; },
  },
};
