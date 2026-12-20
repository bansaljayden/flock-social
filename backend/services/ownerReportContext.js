// Owner-report context capture: what the world looked like when the slider moved.
const pool = require('../config/database');
const weatherService = require('./weatherService');

const SERVE_JOIN_WINDOW_HOURS = 12;

// This read is the one place a number the SERVER computed gets written onto a training
// label's context, so it inherits 038's problem whole.
const SERVED_LOOKUP_SQL = `
  SELECT id, score, prediction_method, model_version, served_at
    FROM served_predictions
   WHERE venue_place_id = $1
     AND served_at > NOW() - INTERVAL '${SERVE_JOIN_WINDOW_HOURS} hours'
     AND source = 'detail'
     AND local_day = $2
     AND local_hour = $3
   ORDER BY served_at DESC
   LIMIT 1`;

const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function localClock(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      weekday: 'short',
      hour: 'numeric',
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const dayOfWeek = DOW[get('weekday')];
    let hour = Number(get('hour'));
    if (hour === 24) hour = 0; // hour12:false renders midnight as 24 on some ICU builds
    if (!Number.isInteger(dayOfWeek) || !Number.isInteger(hour) || hour < 0 || hour > 23) return null;
    return { dayOfWeek, hour };
  } catch {
    return null;
  }
}

// Lazy, tolerant resolution of the event lookup (see header).
function resolveEvents() {
  try {
    // eslint-disable-next-line global-require
    const ml = require('./mlPredictor');
    const fn = ml.getNearbyEvents || ml._internals?.getNearbyEvents;
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

function quiet(what, err) {
  console.error(`[OwnerReportContext] ${what} unavailable, storing NULLs:`, err?.message || err);
}

// events.hasEvent === true : null total_nearby_events = events ?
function readEvents(events) {
  if (!events || typeof events !== 'object') {
    return { observed: null, reason: null, data: null };
  }
  if (events.observed === true) {
    return { observed: true, reason: null, data: events };
  }
  const reason = typeof events.unavailableReason === 'string' && events.unavailableReason
    ? events.unavailableReason
    : 'unknown_provenance';
  return { observed: false, reason, data: null };
}

const INSERT_CONTEXT_SQL = `
  INSERT INTO venue_owner_report_context (
    report_id,
    temperature, feels_like, humidity, wind_speed,
    weather_condition, weather_condition_code, is_raining,
    has_nearby_event, total_nearby_events, total_nearby_attendance,
    nearest_event_distance_km, nearest_event_attendance, nearest_event_type,
    served_prediction_id, served_score, served_prediction_method,
    served_model_version, served_at,
    day_of_week, hour, timezone, venue_category,
    events_observed, events_unavailable_reason
  ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
            $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
  ON CONFLICT (report_id) DO NOTHING`;

/** Capture the context for one just-inserted owner report. */
async function captureOwnerReportContext(reportId, { placeId, userId, now, deps } = {}) {
  try {
    if (!Number.isFinite(Number(reportId)) || typeof placeId !== 'string' || placeId.length === 0) {
      return { captured: false, reason: 'bad_args' };
    }
    const d = deps || {};
    const getWeather = d.getWeather || weatherService.getWeather;
    const getNearbyEvents = d.getNearbyEvents !== undefined ? d.getNearbyEvents : resolveEvents();
    const at = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();

    // Idempotency gate BEFORE any upstream spend: a re-capture of a report
    // that already has context must not touch the weather or event budgets.
    const { rows: existing } = await pool.query(
      'SELECT 1 FROM venue_owner_report_context WHERE report_id = $1',
      [reportId]
    );
    if (existing.length > 0) return { captured: false, reason: 'already_captured' };

    // The venue's identity: coordinates, clock, category.
    let venue = null;
    try {
      const { rows } = await pool.query(
        `SELECT latitude, longitude, timezone, venue_category
           FROM ml_venues WHERE google_place_id = $1`,
        [placeId]
      );
      venue = rows[0] || null;
    } catch (err) {
      quiet('venue lookup', err);
    }

    const lat = venue ? Number(venue.latitude) : NaN;
    const lon = venue ? Number(venue.longitude) : NaN;
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);

    // Weather and events in parallel, each failing alone.
    let weather = null;
    let events = null;
    if (hasCoords) {
      [weather, events] = await Promise.all([
        Promise.resolve()
          .then(() => getWeather(lat, lon, userId ? { userId } : {}))
          .catch((err) => { quiet('weather', err); return null; }),
        getNearbyEvents
          ? Promise.resolve()
              .then(() => getNearbyEvents(lat, lon, at, userId))
              .catch((err) => {
                quiet('events', err);
                return { observed: false, unavailableReason: 'lookup_threw' };
              })
          : Promise.resolve(null),
      ]);
    }

    // The venue's own clock, resolved BEFORE the serve read rather than after it: the
    // clock is both a stored column and the thing the serve now has to agree with.
    const clock = venue?.timezone ? localClock(at, venue.timezone) : null;

    // The last number Flock actually published for this venue AT THIS HOUR.
    let served = null;
    if (clock) {
      try {
        const { rows } = await pool.query(SERVED_LOOKUP_SQL, [placeId, clock.dayOfWeek, clock.hour]);
        served = rows[0] || null;
      } catch (err) {
        quiet('served prediction', err);
      }
    }

    // Three-state read of the event lookup.
    const ev = readEvents(events);

    await pool.query(INSERT_CONTEXT_SQL, [
      reportId,
      weather?.temp ?? null,
      weather?.feelsLike ?? null,
      weather?.humidity ?? null,
      weather?.windSpeed ?? null,
      weather?.conditions ?? null,
      weather?.conditionId ?? null,
      weather ? weather.isRaining === true : null,
      ev.observed === true ? ev.data.hasEvent === true : null,
      ev.observed === true ? ev.data.totalEvents ?? null : null,
      ev.observed === true ? ev.data.totalAttendance ?? null : null,
      ev.observed === true && ev.data.hasEvent ? ev.data.nearestDistance ?? null : null,
      ev.observed === true && ev.data.hasEvent ? ev.data.nearestAttendance ?? null : null,
      ev.observed === true && ev.data.hasEvent ? ev.data.nearestType ?? null : null,
      served?.id ?? null,
      served?.score ?? null,
      served?.prediction_method ?? null,
      served?.model_version ?? null,
      served?.served_at ?? null,
      clock?.dayOfWeek ?? null,
      clock?.hour ?? null,
      venue?.timezone ?? null,
      venue?.venue_category ?? null,
      ev.observed,
      ev.reason,
    ]);
    return { captured: true };
  } catch (err) {
    // The report already stands; the context is best-effort telemetry.
    console.error('[OwnerReportContext] capture failed (report unaffected):', err?.message || err);
    return { captured: false, reason: 'error' };
  }
}

module.exports = {
  captureOwnerReportContext,
  readEvents,
  localClock,
  SERVE_JOIN_WINDOW_HOURS,
  INSERT_CONTEXT_SQL,
  SERVED_LOOKUP_SQL,
};
