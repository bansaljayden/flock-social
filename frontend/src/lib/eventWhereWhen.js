/** How far an event is from the person looking at it, and whose clock its time is on. */

import { formatDistance } from './distance';

const EARTH_RADIUS_KM = 6371;

// A coordinate is a finite number. Number(null) is 0, which is a real place,
// so nothing is coerced.
const coord = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Kilometres from the viewer ({ lat, lng }) to the event's venue (event.location {
 * latitude, longitude }), or null when either end is unknown.
 */
export function eventDistanceKm(event, viewer) {
  const lat1 = coord(viewer?.lat);
  const lng1 = coord(viewer?.lng);
  const lat2 = coord(event?.location?.latitude);
  const lng2 = coord(event?.location?.longitude);
  if (lat1 === null || lng1 === null || lat2 === null || lng2 === null) return null;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** The distance in the app's one format: miles or kilometres by the
 *  device's region (lib/distance.js), "1.4 mi" or "2.3 km". */
export function formatEventDistance(km, options) {
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0) return null;
  return formatDistance(km, options);
}

// The set is the zones Ticketmaster names, a few dozen at most.
const clockFormats = new Map();
const nameFormats = new Map();
function formatFor(cache, timeZone, options) {
  let format = cache.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, ...options });
    cache.set(timeZone, format);
  }
  return format;
}

const pad2 = (n) => String(n).padStart(2, '0');

// "YYYY-MM-DDTHH:MM" on the wall clock of `timeZone` at `instant`, or null when the zone
// is not one the device knows.
function wallClock(instant, timeZone) {
  if (timeZone === undefined) {
    return `${instant.getFullYear()}-${pad2(instant.getMonth() + 1)}-${pad2(instant.getDate())}T${pad2(instant.getHours())}:${pad2(instant.getMinutes())}`;
  }
  try {
    const parts = {};
    const format = formatFor(clockFormats, timeZone, {
      hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    for (const p of format.formatToParts(instant)) parts[p.type] = p.value;
    // An engine that ignores hourCycle writes midnight as "24".
    const hour = parts.hour === '24' ? '00' : parts.hour;
    return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}`;
  } catch {
    return null;
  }
}

// "GMT-6", "GMT+5:30", "GMT": the form Intl itself uses for a zone with no
// short name.
function gmtLabel(offsetMinutes) {
  if (offsetMinutes === 0) return 'GMT';
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const minutes = abs % 60;
  return `GMT${sign}${Math.floor(abs / 60)}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`;
}

/**
 * The venue's zone ("MDT", "GMT+1") when the venue's clock at the start of the event is
 * not the viewer's, else null.
 */
export function eventTimeZoneLabel(event, viewerTimeZone) {
  if (!event || typeof event.datetime_utc !== 'string'
    || typeof event.date !== 'string' || typeof event.time !== 'string') return null;
  const at = new Date(event.datetime_utc);
  if (Number.isNaN(at.getTime())) return null;
  const venueClock = `${event.date}T${event.time.slice(0, 5)}`;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(venueClock);
  if (!m) return null;
  const viewerClock = wallClock(at, viewerTimeZone);
  if (!viewerClock || viewerClock === venueClock) return null;
  // The listing's own name for the zone, but only while that zone's clock is the one the
  // listing printed.
  if (typeof event.timezone === 'string' && event.timezone && wallClock(at, event.timezone) === venueClock) {
    try {
      const name = formatFor(nameFormats, event.timezone, { timeZoneName: 'short' })
        .formatToParts(at).find((p) => p.type === 'timeZoneName');
      if (name && name.value) return name.value;
    } catch {
      // Falls through to the offset.
    }
  }
  const venueAsUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return gmtLabel(Math.round((venueAsUtc - at.getTime()) / 60000));
}
