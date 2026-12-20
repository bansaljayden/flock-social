// This module is the second half: each reading becomes a training row.

const { getSeason, isHoliday, isSchoolBreak } = require('../config');

// Written into label_source / label_provenance for these rows.
const OWNER_LABEL_SOURCE = 'owner_report';

// The sample-weight tier argued for in the handoff above.
const OWNER_LABEL_WEIGHT = 0.10;

const OWNER_ENABLE_ENV = 'FLOCK_EXPORT_OWNER_LABELS';

const MIN_OWNER_REPORTS_FOR_ANCHOR = 5;
const MIN_OWNER_REPORT_DAYS = 3;

// Same memory-grouping assumption as the feedback path, same refusal when it expires.
const OWNER_ROW_CAP = 500000;

function ownerExportRequested(env = process.env) {
  const v = env[OWNER_ENABLE_ENV];
  return v === '1' || v === 'true' || v === 'yes';
}

const OWNER_EXCLUSION_REASONS = {
  no_observation_date: { kind: 'absence', why: 'created_at is NULL, so the venue-local date of the reading is unknowable' },
  no_venue_attributes: { kind: 'absence', why: 'the venue has no ml_training_data row, so it has no venue_category and cannot be featurised' },
  below_anchor_floor: { kind: 'absence', why: `fewer than ${MIN_OWNER_REPORTS_FOR_ANCHOR} usable readings across ${MIN_OWNER_REPORT_DAYS} distinct venue-local dates; the owner-median anchor is not a median yet` },
  unusable_percent: { kind: 'corrupt', why: "busy_percent is outside the table's CHECK domain of 0-100, so something wrote past the constraint" },
};

// `venueClause` is an extra condition on ml_venues v from the caller, which owns the
// venue population (export_training_data.js harvestedClause).
function ownerCandidateQuery(city, baselineAggregateSql, optional = {}, venueClause = '') {
  const eventsObservedSelect = optional.events_observed
    ? 'c.events_observed          AS ctx_events_observed'
    : 'NULL::boolean              AS ctx_events_observed';
  return {
    text: `
      SELECT
        r.id           AS report_id,
        r.busy_percent,
        r.created_at,
        lc.dow         AS day_of_week,
        lc.hr          AS hour,
        lc.local_date,
        v.id           AS venue_id,
        v.city,
        v.google_place_id,
        v.google_types, v.latitude, v.longitude,
        a.venue_category, a.price_level, a.rating, a.review_count,
        COALESCE(b.baseline, 0) AS baseline_busyness,
        c.temperature               AS ctx_temperature,
        c.humidity                  AS ctx_humidity,
        c.wind_speed                AS ctx_wind_speed,
        c.weather_condition         AS ctx_weather_condition,
        c.weather_condition_code    AS ctx_weather_condition_code,
        c.is_raining                AS ctx_is_raining,
        c.has_nearby_event          AS ctx_has_nearby_event,
        c.total_nearby_events       AS ctx_total_nearby_events,
        c.total_nearby_attendance   AS ctx_total_nearby_attendance,
        c.nearest_event_distance_km AS ctx_nearest_event_distance_km,
        c.nearest_event_attendance  AS ctx_nearest_event_attendance,
        c.nearest_event_type        AS ctx_nearest_event_type,
        ${eventsObservedSelect}
      -- WEATHER AND EVENTS ONLY, and the omission is worth stating. 036 also
      -- records what Flock itself was publishing when the slider moved
      -- (served_score, served_prediction_id, served_prediction_method). No
      -- column here reads them, so no serve value has ever reached training
      -- through this query — and if one is ever added, it inherits 038's
      -- filter rather than needing its own: services/ownerReportContext.js
      -- only stores a serve the SERVER chose ('detail', matching venue-local
      -- hour), never one POST /api/crowd/batch computed from a caller's own
      -- rating and offset. Pinned by __tests__/ownerReportContext.test.js.
      FROM (SELECT * FROM venue_owner_reports
             WHERE retracted = false AND diverged = false) r
      JOIN venue_profiles vp   ON vp.google_place_id = r.google_place_id AND vp.verified = true
      JOIN ml_venues v         ON v.google_place_id = r.google_place_id
      JOIN pg_timezone_names z ON z.name = v.timezone
      LEFT JOIN venue_owner_report_context c ON c.report_id = r.id
      CROSS JOIN LATERAL (
        SELECT EXTRACT(DOW  FROM (r.created_at AT TIME ZONE z.name))::int AS dow,
               EXTRACT(HOUR FROM (r.created_at AT TIME ZONE z.name))::int AS hr,
               to_char(r.created_at AT TIME ZONE z.name, 'YYYY-MM-DD')    AS local_date
      ) lc
      LEFT JOIN LATERAL (
        SELECT t.venue_category, t.price_level, t.rating, t.review_count
          FROM ml_training_data t
         WHERE t.venue_id = v.id
         ORDER BY t.collected_at DESC NULLS LAST, t.id DESC
         LIMIT 1
      ) a ON true
      LEFT JOIN (${baselineAggregateSql}
      ) b
        ON b.google_place_id = v.google_place_id
       AND b.day_of_week = lc.dow
       AND b.hour = lc.hr
      WHERE v.city = $1
        ${venueClause}
      ORDER BY v.id, r.created_at
    `,
    values: [city],
  };
}

// Context columns arrive as pg NUMERIC strings; the CSV contract wants a
// number or an empty cell, never NaN and never a fabricated 0.
function numOrNull(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// The boolean equivalent, and the reason it exists rather than `=== true`.
function boolOrNull(v) {
  if (v === null || v === undefined) return null;
  return v === true;
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function groupOwnerVenues(rows) {
  const venues = new Map();
  for (const row of rows) {
    let v = venues.get(row.venue_id);
    if (!v) {
      v = { venue_id: row.venue_id, cells: new Map() };
      venues.set(row.venue_id, v);
    }
    const key = `${row.day_of_week}|${row.hour}|${row.local_date}`;
    const prev = v.cells.get(key);
    const at = row.created_at ? new Date(row.created_at).getTime() : 0;
    if (!prev || at >= prev.at) v.cells.set(key, { row, at });
  }
  return [...venues.values()];
}

// One venue's cells -> training rows, or the reasons why not.
function ownerVenueToTrainingRows(venueGroup) {
  const cells = [...venueGroup.cells.values()].map((c) => c.row);
  const excluded = [];
  const usable = [];

  for (const row of cells) {
    const pct = Number(row.busy_percent);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      excluded.push({ reason: 'unusable_percent', row, detail: row.busy_percent });
      continue;
    }
    if (!row.local_date) {
      excluded.push({ reason: 'no_observation_date', row });
      continue;
    }
    if (row.venue_category == null || row.venue_category === '') {
      excluded.push({ reason: 'no_venue_attributes', row });
      continue;
    }
    usable.push(row);
  }

  const distinctDays = new Set(usable.map((r) => r.local_date));
  if (usable.length < MIN_OWNER_REPORTS_FOR_ANCHOR || distinctDays.size < MIN_OWNER_REPORT_DAYS) {
    for (const row of usable) excluded.push({ reason: 'below_anchor_floor', row });
    return { rows: [], excluded, anchored: 0 };
  }

  const ownerMedian = median(usable.map((r) => Number(r.busy_percent)));

  const rows = usable.map((meta) => {
    const anchoredLabel = Math.max(0, Math.min(100, Math.round(
      Number(meta.baseline_busyness) + (Number(meta.busy_percent) - ownerMedian)
    )));
    const month = Number(meta.local_date.slice(5, 7));
    return {
      venue_id: meta.venue_id,
      day_of_week: meta.day_of_week,
      hour: meta.hour,
      month,
      season: getSeason(month),
      is_holiday: isHoliday(meta.local_date),
      is_school_break: isSchoolBreak(meta.local_date),
      venue_category: meta.venue_category,
      price_level: meta.price_level,
      rating: meta.rating,
      review_count: meta.review_count,
      // boolOrNull keeps the three states apart all the way to the CSV, and
      // events_observed below says which of them this row is in.
      temperature: numOrNull(meta.ctx_temperature),
      humidity: numOrNull(meta.ctx_humidity),
      wind_speed: numOrNull(meta.ctx_wind_speed),
      weather_condition: meta.ctx_weather_condition ?? null,
      weather_condition_code: numOrNull(meta.ctx_weather_condition_code),
      is_raining: boolOrNull(meta.ctx_is_raining),
      event_nearby: boolOrNull(meta.ctx_has_nearby_event),
      event_distance_km: numOrNull(meta.ctx_nearest_event_distance_km),
      event_size: null,
      event_type: meta.ctx_nearest_event_type ?? null,
      event_hours_until: null,
      has_nearby_event: boolOrNull(meta.ctx_has_nearby_event),
      events_observed: boolOrNull(meta.ctx_events_observed),
      nearest_event_distance_km: numOrNull(meta.ctx_nearest_event_distance_km),
      nearest_event_attendance: numOrNull(meta.ctx_nearest_event_attendance),
      total_nearby_events: numOrNull(meta.ctx_total_nearby_events),
      total_nearby_attendance: numOrNull(meta.ctx_total_nearby_attendance),
      nearest_event_type: meta.ctx_nearest_event_type ?? null,
      baseline_busyness: meta.baseline_busyness,
      // An owner's reading is an observation of ONE MOMENT.
      collection_mode: 'realtime',
      busyness_pct: anchoredLabel,
      city: meta.city,
      google_types: meta.google_types,
      latitude: meta.latitude,
      longitude: meta.longitude,
      // The feedback-as-feature channel is OFF for these rows, same reasoning
      // as the feedback path: empty records "not supplied".
      avg_user_crowd: null,
      user_feedback_count: null,
      avg_prediction_error: null,
      stored_observed_date: meta.local_date,
      label_source: OWNER_LABEL_SOURCE,
      vendor_forecast_pct: null,
    };
  });

  return { rows, excluded, anchored: usable.length, ownerMedian };
}

// Runs per city inside the export's own loop.
async function exportOwnerCity(pool, city, stream, counters, deps) {
  const { rowToCsv, baselineAggregateSql, write, optional = {}, venueClause = '' } = deps;
  const q = ownerCandidateQuery(city, baselineAggregateSql, optional, venueClause);
  const client = await pool.connect();
  let rows;
  try {
    await client.query('BEGIN READ ONLY');
    ({ rows } = await client.query(q.text, q.values));
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* already gone */ }
    throw err;
  } finally {
    client.release();
  }

  counters.candidates += rows.length;
  if (counters.candidates > OWNER_ROW_CAP) {
    const err = new Error(
      `REFUSED: more than ${OWNER_ROW_CAP} owner-reading candidate rows. This path groups `
      + 'them in memory on the assumption that owner readings stay orders of magnitude below '
      + 'the vendor corpus. Move the grouping into SQL rather than raising this cap.'
    );
    err.code = 'OWNER_ROW_CAP';
    throw err;
  }

  let chunk = '';
  for (const venueGroup of groupOwnerVenues(rows)) {
    const out = ownerVenueToTrainingRows(venueGroup);
    for (const ex of out.excluded) {
      counters.excluded[ex.reason] = (counters.excluded[ex.reason] || 0) + 1;
      if (OWNER_EXCLUSION_REASONS[ex.reason].kind === 'corrupt') {
        counters.corrupt.push({ reason: ex.reason, city, venueId: venueGroup.venue_id, detail: ex.detail });
      }
    }
    if (out.rows.length > 0) {
      counters.emitted += out.rows.length;
      counters.anchoredVenues += 1;
      for (const row of out.rows) chunk += rowToCsv(row) + '\n';
    }
  }
  if (chunk) {
    const backpressure = write(stream, chunk);
    if (backpressure) await backpressure;
  }
  return counters;
}

function newOwnerCounters() {
  return { candidates: 0, emitted: 0, anchoredVenues: 0, excluded: {}, corrupt: [] };
}

async function ownerCensus(db) {
  try {
    const { rows: [row] } = await db.query(
      `SELECT COUNT(*)::bigint AS readings,
              COUNT(*) FILTER (WHERE retracted)::bigint AS retracted,
              COUNT(*) FILTER (WHERE diverged)::bigint  AS diverged,
              COUNT(DISTINCT google_place_id)::bigint   AS venues
         FROM venue_owner_reports`
    );
    return { available: true, ...row };
  } catch {
    // Pre-migration-031 database: the table does not exist yet.
    return { available: false };
  }
}

module.exports = {
  OWNER_LABEL_SOURCE,
  OWNER_LABEL_WEIGHT,
  OWNER_ENABLE_ENV,
  MIN_OWNER_REPORTS_FOR_ANCHOR,
  MIN_OWNER_REPORT_DAYS,
  OWNER_ROW_CAP,
  OWNER_EXCLUSION_REASONS,
  ownerExportRequested,
  ownerCandidateQuery,
  groupOwnerVenues,
  ownerVenueToTrainingRows,
  exportOwnerCity,
  newOwnerCounters,
  ownerCensus,
  median,
  boolOrNull,
};
