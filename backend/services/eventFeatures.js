'use strict';
// Pure: no network, no cache, no budget.

function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Serving re-derives the same window from the same duration table, so an event is
// "nearby" at prediction time exactly when training would have counted it.
const EVENT_DURATION_HOURS = { music: 3, sports: 3, arts: 2, family: 3, other: 3 };
const EVENT_MAX_DURATION_H = 3; // max of the table — bounds the query window
// Module scope since 2026-09-04: buildEventResult below is lifted out of the
// fetch and needs it, and a constant used by two functions belongs to neither.
const HOUR_MS = 60 * 60 * 1000;

function mapTmEventType(classifications) {
  if (!classifications || !classifications.length) return 'other';
  const seg = (classifications[0].segment?.name || '').toLowerCase();
  if (seg.includes('music')) return 'music';
  if (seg.includes('sport')) return 'sports';
  if (seg.includes('arts') || seg.includes('theatre')) return 'arts';
  if (seg.includes('family')) return 'family';
  return 'other';
}

// Past int4 it is a 22003 that loses the row; short of that it is simply a wrong score.
const MAX_EVENT_ATTENDANCE = 250000;

function estimateTmAttendance(event) {
  const venues = event._embedded?.venues || [];
  for (const v of venues) {
    const raw = parseInt(v.generalInfo?.capacity, 10) ||
                parseInt(v.boxOfficeInfo?.capacity, 10) || 0;
    const cap = Number.isFinite(raw) ? Math.min(raw, MAX_EVENT_ATTENDANCE) : 0;
    if (cap > 0) return cap;
  }
  const venueName = (venues[0]?.name || '').toLowerCase();
  const isArena = venueName.includes('arena') || venueName.includes('stadium') ||
                  venueName.includes('center') || venueName.includes('centre') ||
                  venueName.includes('garden') || venueName.includes('field');
  const type = mapTmEventType(event.classifications);
  if (type === 'sports') return isArena ? 25000 : 5000;
  if (type === 'music') {
    if (isArena) return 20000;
    if (venueName.includes('theater') || venueName.includes('theatre')) return 3000;
    return 500;
  }
  if (type === 'arts') return 1500;
  if (type === 'family') return 1000;
  return 500;
}

// The guard every coordinate consumer below shares: two finite numbers that name a place
// on Earth.
const hasCoordinates = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng)
  && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

// The crowd model does not care, because a missing feature and a zero feature score the
// same way there and the prediction degrades either way.
const EVENT_ZERO = {
  hasEvent: false, nearestAttendance: 0, totalEvents: 0,
  totalAttendance: 0, nearestType: null, nearestDistance: 0,
  nearestName: null,
};

// Ticketmaster answered, and the answer was nothing nearby.
function eventsObserved() {
  return { ...EVENT_ZERO, observed: true, unavailableReason: null };
}

// No answer reached us. The zeros below mean "unknown", not "none".
function eventsUnavailable(reason) {
  return { ...EVENT_ZERO, observed: false, unavailableReason: reason };
}

// Everything below depends only on the events, the venue's coordinates and the HOUR being
// asked about.
function buildEventResult(events, lat, lng, tsHour) {
  const NEARBY_KM = 2; // enrichWithEvents.DISTANCE_THRESHOLD_KM
  let nearestDist = Infinity;
  let nearestEvent = null;
  let totalAttendance = 0;
  let totalNearby = 0;

  for (const e of events) {
    const eLat = parseFloat(e._embedded?.venues?.[0]?.location?.latitude);
    const eLng = parseFloat(e._embedded?.venues?.[0]?.location?.longitude);
    // An event we cannot place is an event we cannot say is nearby.
    if (!hasCoordinates(eLat, eLng)) continue;

    const dist = distanceKm(lat, lng, eLat, eLng);
    if (dist > NEARBY_KM) continue;

    const type = mapTmEventType(e.classifications);
    const startMs = Date.parse(e.dates?.start?.dateTime || '');
    if (Number.isFinite(startMs)) {
      const hoursSinceStart = tsHour - Math.floor(startMs / HOUR_MS);
      const durH = EVENT_DURATION_HOURS[type] ?? EVENT_MAX_DURATION_H;
      if (hoursSinceStart < 0 || hoursSinceStart > durH) continue;
    }

    const attendance = estimateTmAttendance(e);
    totalNearby++;
    totalAttendance += attendance;

    if (dist < nearestDist) {
      nearestDist = dist;
      nearestEvent = { name: e.name, type, attendance };
    }
  }

  // Everything Ticketmaster listed was too far away, over, or unplaceable.
  // The listing ran, so this is observed: an empty street, honestly.
  return nearestEvent ? {
    hasEvent: true,
    nearestAttendance: nearestEvent.attendance,
    totalEvents: totalNearby,
    totalAttendance,
    nearestType: nearestEvent.type,
    nearestDistance: Math.round(nearestDist * 100) / 100,
    nearestName: nearestEvent.name,
    observed: true,
    unavailableReason: null,
  } : eventsObserved();
}

module.exports = {
  distanceKm,
  EVENT_DURATION_HOURS,
  EVENT_MAX_DURATION_H,
  HOUR_MS,
  mapTmEventType,
  MAX_EVENT_ATTENDANCE,
  estimateTmAttendance,
  hasCoordinates,
  EVENT_ZERO,
  eventsObserved,
  eventsUnavailable,
  buildEventResult,
};
