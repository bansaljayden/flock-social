'use strict';
// Export ML training data from PostgreSQL to CSV for the Python training pipeline.

const fs = require('fs');
const path = require('path');

const { CITIES, getSeason, isHoliday, isSchoolBreak } = require('../config');
const ownerLabels = require('./ownerLabelExport');

const HOLDOUT_CITIES = ['miami', 'tokyo', 'barcelona'];

// This file does NOT map anything onto it.
const EVENT_TYPE_VOCABULARY = ['music', 'sports', 'arts', 'family', 'other'];

// Mirrors buildBaselines.HOUR_AXIS_VENUE_LOCAL, collectWeekly's literal and the value
// migration 023 stamps.
const HOUR_AXIS_VENUE_LOCAL = 'venue_local';

// Every run prints how many venues and rows the choice covered.
const HARVESTED_STATUS = 'harvested';
const INCLUDE_HARVESTED_FLAG = '--include-harvested';
const INCLUDE_QUARANTINED_FLAG = '--include-quarantined';
const labelQuarantine = require('../../../services/labelQuarantine');

// The WHERE-clause fragment for ml_venues under `alias`: empty when harvested
// venues are included, otherwise the exclusion serving applies.
function harvestedClause(alias, includeHarvested) {
  return includeHarvested ? '' : `AND ${alias}.besttime_status IS DISTINCT FROM '${HARVESTED_STATUS}'`;
}

// Rows per FETCH from the server-side cursor.
const FETCH_SIZE = 20000;

// Realtime rows only — weekly rows are a synthetic "typical week", their insert time is
// meaningless as an observation date.
const dateFmtCache = {};
function observedDate(row) {
  if (row.collection_mode !== 'realtime') return '';
  if (row.stored_observed_date) {
    const d = row.stored_observed_date;
    // pg returns DATE as a JS Date at local midnight; format its calendar
    // fields directly rather than through toISOString(), which would shift it.
    if (d instanceof Date) {
      if (Number.isNaN(d.getTime())) return '';
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${d.getFullYear()}-${m}-${day}`;
    }
    return String(d).slice(0, 10);
  }
  if (!row.collected_at) return '';
  const tz = CITIES[row.city]?.tz;
  if (!tz) return '';
  if (!dateFmtCache[tz]) {
    dateFmtCache[tz] = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    });
  }
  return dateFmtCache[tz].format(new Date(row.collected_at)); // YYYY-MM-DD
}

// The production baseline, as one aggregate.
const BASELINE_AGGREGATE_SQL = `
        SELECT v2.google_place_id, t2.day_of_week, t2.hour,
               ROUND(AVG(t2.busyness_pct)) AS baseline
        FROM ml_training_data t2
        JOIN ml_venues v2 ON t2.venue_id = v2.id
        WHERE t2.collection_mode = 'weekly'
          AND t2.hour_axis = '${HOUR_AXIS_VENUE_LOCAL}'
          AND t2.busyness_pct IS NOT NULL
          AND v2.city = $1
        GROUP BY v2.google_place_id, t2.day_of_week, t2.hour`;

// `optional` names the columns this query may select only if the database has them.
function cityQuery(city, optional = {}, { includeHarvested = false } = {}) {
  // `column` is the ml_training_data column preflight() probed for; `alias` is what the
  // row object is keyed on.
  const has = (column, expr, alias = column) =>
    (optional[column] === false ? `NULL AS ${alias}` : expr);
  const rowHourStart = optional.observed_date === false
    ? "date_trunc('hour', t.collected_at)"
    : `CASE WHEN t.observed_date IS NOT NULL AND tz.name IS NOT NULL
                 THEN (t.observed_date + make_interval(hours => t.hour::int)) AT TIME ZONE tz.name
                 ELSE date_trunc('hour', t.collected_at) END`;
  return {
    text: `
      SELECT
        -- venue_id is what prepare_features.smooth_baseline_hours
        -- keys the neighbouring-hour baseline blend on. Without it the block
        -- was silently skipped, so the model learned deltas against RAW
        -- baselines while mlPredictor.getBaseline serves a smoothed one
        -- (current*0.6 + prev*0.2 + next*0.2). Exported as an identifier only —
        -- prepare_features excludes it from the feature set.
        t.venue_id,
        t.day_of_week, t.hour, t.month, t.season,
        t.is_holiday, t.is_school_break,
        t.venue_category, t.price_level, t.rating, t.review_count,
        t.temperature, t.humidity, t.wind_speed,
        t.weather_condition, t.weather_condition_code, t.is_raining,
        t.event_nearby, t.event_distance_km, t.event_size, t.event_type, t.event_hours_until,
        t.has_nearby_event, t.nearest_event_distance_km, t.nearest_event_attendance,
        t.total_nearby_events, t.total_nearby_attendance, t.nearest_event_type,
        -- The anchor production serves. See the header block.
        COALESCE(b.baseline, 0) AS baseline_busyness,
        t.collection_mode,
        -- collection_mode='realtime' only says WHEN the row was
        -- taken, not whether the number is an observation. collectRealtime.js
        -- falls back to BestTime's own forecast when live data is unavailable,
        -- and those rows used to be exported as is_realtime=1 and weighted 1.0
        -- in training — a vendor's prediction carrying more confidence than
        -- anything else in the corpus. label_source records the truth.
        ${has('label_source', 't.label_source')},
        -- BestTime's forecast for the same moment, stored by
        -- collectRealtime.js on every realtime row whatever its label_source.
        -- Carried to the CSV as-is; see the header block for why it is not a
        -- feature. Absent on a database that has not applied migration 025, and
        -- selecting a column that does not exist is a hard SQL error, so it is
        -- probed like the other optionals rather than assumed.
        ${has('vendor_forecast_pct', 't.vendor_forecast_pct')},
        -- whether the six event columns above are a measurement.
        -- enrichWithEvents.js writes it from migration 045 onward; NULL on
        -- every row enriched before that, and NULL is the honest value for
        -- them, because an observed false and a defaulted false left the same bytes.
        -- Probed like the other optionals: selecting a column that does not
        -- exist is a hard SQL error, and a database that has not booted 045
        -- must still export.
        ${has('events_observed', 't.events_observed')},
        -- 2026-09-26 (migration 094): what BestTime's live answer said the
        -- reading is about, the hour it starts and whether the venue was
        -- open, and the vendor's own local clock at the call. Carried, never
        -- featurised; probed like the other optionals.
        ${has('live_hour_start', 't.live_hour_start')},
        ${has('live_venue_open', 't.live_venue_open')},
        ${has('live_local_time', 't.live_local_time')},
        t.collected_at,
        ${has('observed_date', 't.observed_date AS stored_observed_date', 'stored_observed_date')},
        t.busyness_pct,
        v.city, v.google_types, v.latitude, v.longitude,
        -- User feedback aggregates per venue
        COALESCE(fb.avg_user_crowd, 0) AS avg_user_crowd,
        COALESCE(fb.user_feedback_count, 0) AS user_feedback_count,
        COALESCE(fb.avg_prediction_error, 0) AS avg_prediction_error
      FROM ml_training_data t
      JOIN ml_venues v ON t.venue_id = v.id
      LEFT JOIN (${BASELINE_AGGREGATE_SQL}
      ) b
        ON b.google_place_id = v.google_place_id
       AND b.day_of_week = t.day_of_week
       AND b.hour = t.hour
      -- Postgres's own list of zone names: only a name in it reaches AT TIME
      -- ZONE (rowHourStart above). Unique by name, so no row is multiplied.
      LEFT JOIN pg_timezone_names tz ON tz.name = v.timezone
      CROSS JOIN LATERAL (SELECT ${rowHourStart} AS hour_start) rm
      -- ONE ROW PER REPORTER PER VENUE, ONLY RECENT ONES, AND ONLY WHAT EXISTED
      -- BEFORE THE ROW'S OWN HOUR, in parity with
      -- services/mlPredictor.getUserFeedback. Without the dedupe a single
      -- verified account can be 100% of a venue's feature values (one row per
      -- person per venue per two hours is allowed, forever), and without the
      -- window nothing ages out, so one report steers that venue's anchor for
      -- good. The published score has carried all of these guards for rounds;
      -- the features had none of them on either side.
      --
      -- THE CUTOFF IS THE ROW'S HOUR, NOT TODAY (PRE-RETRAIN-AUDIT finding 13,
      -- closed 2026-10-14). Serving reads the reports of the 28 days before
      -- the moment it scores, so a training row may read only the reports of
      -- the 28 days before ITS moment: created strictly before the start of
      -- its hour. This used to be one aggregate per venue over the 28 days
      -- before the export ran, joined to every row of the venue whatever its
      -- date, so a September reading carried October's reports, and
      -- avg_prediction_error (a report minus the score shown) is a label proxy.
      -- No verified report existed when it was fixed, so no exported value
      -- changed; the leak would have armed with the first one.
      --
      -- verified and the owner-card exclusion are applied BEFORE the per-user
      -- dedupe, as getUserFeedback applies them, so a reporter's newest
      -- QUALIFYING report is the one that counts. Unverified rows let Sybil
      -- accounts poison training features (REVIEW-ROUND5), and a report left
      -- against a card whose score came from the venue's own live slider is not
      -- model error.
      LEFT JOIN LATERAL (
        SELECT AVG(fq.crowd_level)::numeric(4,1) AS avg_user_crowd,
          COUNT(*)::int AS user_feedback_count,
          AVG((CASE fq.crowd_level WHEN 1 THEN 20 WHEN 2 THEN 50 ELSE 80 END) - fq.predicted_score)::numeric(5,2) AS avg_prediction_error
        FROM (
          SELECT DISTINCT ON (f2.user_id) f2.crowd_level, f2.predicted_score
            FROM venue_feedback f2
           WHERE f2.venue_place_id = v.google_place_id
             AND f2.verified = true
             AND f2.created_at < rm.hour_start
             AND f2.created_at > rm.hour_start - INTERVAL '28 days'
             AND NOT EXISTS (
               SELECT 1 FROM served_predictions sp
                WHERE sp.id = f2.served_prediction_id
                  AND sp.prediction_method = 'owner_report'
             )
           ORDER BY f2.user_id, f2.created_at DESC
        ) fq
      ) fb ON true
      WHERE t.busyness_pct IS NOT NULL AND v.city = $1
        -- Unreachable while preflight() stands, and deliberately kept: if the
        -- refusal above is ever softened, a legacy-axis weekly row must still
        -- not reach the CSV. A row on the BestTime bucket axis is a row whose
        -- hour column means something else.
        AND (t.collection_mode <> 'weekly' OR t.hour_axis = '${HOUR_AXIS_VENUE_LOCAL}')
        -- Harvested venues only when asked for; see HARVESTED_STATUS above.
        ${harvestedClause('v', includeHarvested)}
      ORDER BY t.venue_id, t.day_of_week, t.hour
    `,
    values: [city],
  };
}

function escapeCsv(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  // \r as well as \n: a lone CR inside a field breaks a CSV reader exactly the
  // way a LF does, and pandas reads this file with the default dialect.
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

// HANDOFF — prepare_features.py MUST change before a 'user_report' row can train, and
// this file does not make that change (it belongs to the Python pipeline): 1.
function labelProvenance(row) {
  if (row.collection_mode !== 'realtime') return 'weekly';
  if (row.label_source === 'live' || row.label_source === 'forecast') return row.label_source;
  if (row.label_source === FEEDBACK_LABEL_SOURCE) return FEEDBACK_LABEL_SOURCE;
  // The handoff tier argued for it is OWNER_LABEL_WEIGHT (0.10); prepare_features.py
  // refuses the value by name until its ladder gains that tier.
  if (row.label_source === ownerLabels.OWNER_LABEL_SOURCE) return ownerLabels.OWNER_LABEL_SOURCE;
  return 'unknown';
}

// labelProvenance() above MASKS: a weekly row reports 'weekly' whatever the column says,
// and anything outside {live, forecast} reports 'unknown'.
function labelSource(row) {
  const v = row.label_source;
  if (v === null || v === undefined) return '';
  return String(v);
}

// NULL now writes the EMPTY field, exactly as vendorForecastPct does for numbers, and
// pandas reads it as NaN.
function boolField(v) {
  if (v === null || v === undefined) return '';
  return v ? 1 : 0;
}

// This is a CARRIED column, not a feature, and the distinction is the whole design.
function eventsObserved(row) {
  const v = row.events_observed;
  if (v === null || v === undefined) return '';
  return v ? 1 : 0;
}

// The ONLY thing this function exists to guarantee is that a missing value and a value of
// zero do not collapse into each other.
function vendorForecastPct(row) {
  const v = row.vendor_forecast_pct;
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? n : String(v);
}


// The value written into the `label_source` column of the CSV for these rows, and (via
// labelProvenance) into `label_provenance`.
const FEEDBACK_LABEL_SOURCE = 'user_report';

// One row per (venue, dow, hour, local date) needs at least this many DISTINCT reporters.
const MIN_FEEDBACK_REPORTERS = 3;

// This cap is what stops that assumption from becoming an out-of-memory crash in silence:
// crossing it REFUSES the run and says to move the grouping into SQL.
const FEEDBACK_ROW_CAP = 2000000;

const FEEDBACK_ENABLE_ENV = 'FLOCK_EXPORT_FEEDBACK_LABELS';
const FEEDBACK_CROWD_MAP_ENV = 'FLOCK_FEEDBACK_CROWD_MAP';

// `venue_feedback.crowd_level` is 1 / 2 / 3, rendered in the app as "Quiet" / "Moderate"
// / "Very Busy".
const FEEDBACK_MAP_REQUIRED_MESSAGE =
  `REFUSED: ${FEEDBACK_ENABLE_ENV} is set but ${FEEDBACK_CROWD_MAP_ENV} is not. `
  + 'There is no default and there must not be one. crowd_level is a 3-point human '
  + 'perception (Quiet/Moderate/Very Busy) and busyness_pct is BestTime\'s percentage of a '
  + "venue's own typical peak; they are different quantities, and the {1:20, 2:50, 3:80} "
  + 'constants in crowdEngine.js are a display convention for a card, not a measurement. '
  + 'Because this is a delta model, a 3-valued point label makes `delta = map(level) - '
  + 'baseline` almost perfectly anti-correlated with the baseline, so the model would learn '
  + '"predict minus the anchor" from human reports. Measure the mapping first: join verified '
  + 'reports to BestTime observations of the same (venue, dow, hour, date) and read off the '
  + 'conditional distribution. Then pass e.g. '
  + `${FEEDBACK_CROWD_MAP_ENV}='{"1":18,"2":47,"3":79}' with those measured numbers.`;

// Parse and validate the operator-supplied mapping. Every rejection below is a
// value that would otherwise become a silent label.
function parseFeedbackCrowdMap(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    const err = new Error(FEEDBACK_MAP_REQUIRED_MESSAGE);
    err.code = 'FEEDBACK_MAP_MISSING';
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${FEEDBACK_CROWD_MAP_ENV} is not valid JSON: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${FEEDBACK_CROWD_MAP_ENV} must be a JSON object keyed by crowd_level.`);
  }
  const keys = Object.keys(parsed).sort();
  // Exactly the domain of the CHECK constraint on venue_feedback.crowd_level.
  if (keys.join(',') !== '1,2,3') {
    throw new Error(
      `${FEEDBACK_CROWD_MAP_ENV} must have exactly the keys "1", "2", "3" `
      + `(venue_feedback.crowd_level's CHECK domain); got [${keys.join(', ')}]. `
      + 'A partial map would silently discard a whole level of report.'
    );
  }
  const map = {};
  for (const k of ['1', '2', '3']) {
    const v = parsed[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) {
      throw new Error(
        `${FEEDBACK_CROWD_MAP_ENV}["${k}"] must be a number in 0-100 (a busyness_pct); got ${JSON.stringify(v)}.`
      );
    }
    map[Number(k)] = v;
  }
  if (!(map[1] < map[2] && map[2] < map[3])) {
    throw new Error(
      `${FEEDBACK_CROWD_MAP_ENV} must be strictly increasing in crowd_level `
      + `(got ${map[1]}, ${map[2]}, ${map[3]}). crowd_level is an ORDINAL — `
      + '1 is quieter than 2 is quieter than 3 — and a non-monotone map asserts otherwise.'
    );
  }
  return map;
}

function feedbackExportRequested(env = process.env) {
  const v = env[FEEDBACK_ENABLE_ENV];
  return v === '1' || v === 'true' || v === 'yes';
}

// ml_training_data.hour has been on the venue-local clock since migration 023.
function feedbackMomentSql(alias, observedAt) {
  return observedAt
    ? `COALESCE(${alias}.observed_at, ${alias}.created_at)`
    : `${alias}.created_at`;
}

function feedbackCandidateQuery(city, { includeHarvested = false, observedAt = false } = {}) {
  const moment = feedbackMomentSql('f', observedAt);
  return {
    text: `
      SELECT
        f.id           AS feedback_id,
        f.user_id,
        f.crowd_level,
        f.day_of_week,
        f.hour,
        f.created_at,
        to_char(${moment} AT TIME ZONE z.name, 'YYYY-MM-DD') AS local_date,
        (EXTRACT(DOW  FROM (${moment} AT TIME ZONE z.name))::int = f.day_of_week
         AND EXTRACT(HOUR FROM (${moment} AT TIME ZONE z.name))::int = f.hour) AS clock_agrees,
        v.id           AS venue_id,
        v.city,
        v.google_place_id,
        v.google_types, v.latitude, v.longitude,
        a.venue_category, a.price_level, a.rating, a.review_count,
        COALESCE(b.baseline, 0) AS baseline_busyness
      -- verified = true is applied HERE, at the source, rather than in the
      -- WHERE clause forty lines down: an unverified report must not be able to
      -- reach any join, any aggregate or any reader in this query, and a filter
      -- that sits beside the table it protects cannot be separated from it by a
      -- later edit. Every other reader of this table in the codebase carries the
      -- same restriction (routes/crowd.js, services/mlPredictor.js,
      -- routes/venueDashboard.js) and __tests__/arrayShapeSweep.test.js pins
      -- that none of them lose it.
      FROM (SELECT * FROM venue_feedback WHERE verified = true) f
      JOIN ml_venues v         ON v.google_place_id = f.venue_place_id
      JOIN pg_timezone_names z ON z.name = v.timezone
      -- Venue-level attributes are not on venue_feedback and not on ml_venues;
      -- they are stamped onto each ml_training_data row at collection. Take the
      -- most recent one for this venue. A venue with no corpus row at all has
      -- no category, no baseline and no place in the category-baseline maps, so
      -- it is excluded by name below rather than exported with nulls.
      LEFT JOIN LATERAL (
        SELECT t.venue_category, t.price_level, t.rating, t.review_count
          FROM ml_training_data t
         WHERE t.venue_id = v.id
         ORDER BY t.collected_at DESC NULLS LAST, t.id DESC
         LIMIT 1
      ) a ON true
      -- The SAME anchor definition every other row in this file gets. A
      -- feedback row trains as a delta against the number production serves, or
      -- it trains against nothing.
      LEFT JOIN (${BASELINE_AGGREGATE_SQL}
      ) b
        ON b.google_place_id = v.google_place_id
       AND b.day_of_week = f.day_of_week
       AND b.hour = f.hour
      WHERE v.city = $1
        -- A venue the CSV leaves out trains on no label at all, reports included.
        ${harvestedClause('v', includeHarvested)}
      ORDER BY v.id, f.day_of_week, f.hour, local_date
    `,
    values: [city],
  };
}

// Group candidate rows into one training row per (venue, dow, hour, date), one vote per
// reporter.
function groupFeedbackCells(rows) {
  const cells = new Map();
  for (const row of rows) {
    const key = `${row.venue_id}|${row.day_of_week}|${row.hour}|${row.local_date}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = { key, meta: row, votes: new Map() };
      cells.set(key, cell);
    }
    const voter = row.user_id == null ? `anon:${row.feedback_id}` : `u:${row.user_id}`;
    const prev = cell.votes.get(voter);
    const at = row.created_at ? new Date(row.created_at).getTime() : 0;
    if (!prev || at >= prev.at) cell.votes.set(voter, { row, at });
  }
  return [...cells.values()];
}

// Every exclusion reason this path can produce.
const FEEDBACK_EXCLUSION_REASONS = {
  no_observation_date: { kind: 'absence', why: 'created_at (and observed_at) is NULL, so the venue-local date of the report is unknowable and the row cannot be dated, holiday-stamped or joined to a moment' },
  no_venue_attributes: { kind: 'absence', why: 'the venue has no ml_training_data row, so it has no venue_category — it is in none of the category-baseline cells and cannot be featurised' },
  below_reporter_floor: { kind: 'absence', why: `fewer than ${MIN_FEEDBACK_REPORTERS} distinct reporters for the venue-hour-date; one 3-point tap is a 60-point-wide opinion` },
  clock_disagreement: { kind: 'corrupt', why: 'the stored day_of_week/hour disagree with the moment of the report (observed_at, else created_at) rendered in the venue timezone — migration 021 has not been applied to this database, so the bucket keys are on the UTC clock and the row would be a second clock in the hour column' },
  unmappable_crowd_level: { kind: 'corrupt', why: "crowd_level is outside venue_feedback's CHECK domain of 1-3, so something wrote past the constraint and no mapping covers it" },
};

// Build the training row for one grouped cell, or say why not.
function feedbackCellToTrainingRow(cell, crowdMap) {
  const meta = cell.meta;
  const votes = [...cell.votes.values()].map((v) => v.row);

  for (const v of votes) {
    if (v.clock_agrees === false) return { excluded: 'clock_disagreement', cell };
    if (!Object.prototype.hasOwnProperty.call(crowdMap, v.crowd_level)) {
      return { excluded: 'unmappable_crowd_level', cell, detail: v.crowd_level };
    }
  }
  if (!meta.local_date) return { excluded: 'no_observation_date', cell };
  if (meta.venue_category == null || meta.venue_category === '') {
    return { excluded: 'no_venue_attributes', cell };
  }
  if (votes.length < MIN_FEEDBACK_REPORTERS) return { excluded: 'below_reporter_floor', cell };

  const mean = votes.reduce((s, v) => s + crowdMap[v.crowd_level], 0) / votes.length;
  const busyness = Math.round(mean);
  const month = Number(meta.local_date.slice(5, 7));

  return {
    reporters: votes.length,
    row: {
      venue_id: meta.venue_id,
      day_of_week: meta.day_of_week,
      hour: meta.hour,
      // From the report's OWN venue-local date. Not a guess and not the
      // insert-time UTC month audit finding 5 was about.
      month,
      season: getSeason(month),
      is_holiday: isHoliday(meta.local_date),
      is_school_break: isSchoolBreak(meta.local_date),
      venue_category: meta.venue_category,
      price_level: meta.price_level,
      rating: meta.rating,
      review_count: meta.review_count,
      // Nothing recorded either at the moment the report describes, and both are
      // unrecoverable after the fact.
      temperature: null,
      humidity: null,
      wind_speed: null,
      weather_condition: null,
      weather_condition_code: null,
      is_raining: null,
      event_nearby: null,
      event_distance_km: null,
      event_size: null,
      event_type: null,
      event_hours_until: null,
      has_nearby_event: null,
      events_observed: false,
      nearest_event_distance_km: null,
      nearest_event_attendance: null,
      total_nearby_events: null,
      total_nearby_attendance: null,
      nearest_event_type: null,
      baseline_busyness: meta.baseline_busyness,
      collection_mode: 'realtime',
      busyness_pct: busyness,
      city: meta.city,
      google_types: meta.google_types,
      latitude: meta.latitude,
      longitude: meta.longitude,
      avg_user_crowd: null,
      user_feedback_count: null,
      avg_prediction_error: null,
      stored_observed_date: meta.local_date,
      label_source: FEEDBACK_LABEL_SOURCE,
      // BestTime was never asked about this moment. Empty, not 0.
      vendor_forecast_pct: null,
    },
  };
}

async function feedbackCensus(db, hasVerifiedColumn, { observedAt = false } = {}) {
  if (!hasVerifiedColumn) {
    return { available: false };
  }
  // The report's moment, as feedbackCandidateQuery reads it (migration 136).
  const moment = feedbackMomentSql('f', observedAt);
  const { rows: [row] } = await db.query(
    `SELECT
       COUNT(*)::bigint AS verified_rows,
       COUNT(*) FILTER (WHERE v.id IS NOT NULL)::bigint AS in_ml_venues,
       COUNT(*) FILTER (WHERE z.name IS NOT NULL)::bigint AS with_usable_timezone,
       COUNT(*) FILTER (
         WHERE z.name IS NOT NULL
           AND ${moment} IS NOT NULL
           AND NOT (EXTRACT(DOW  FROM (${moment} AT TIME ZONE z.name))::int = f.day_of_week
                AND EXTRACT(HOUR FROM (${moment} AT TIME ZONE z.name))::int = f.hour)
       )::bigint AS clock_disagreements
     FROM venue_feedback f
     LEFT JOIN ml_venues v         ON v.google_place_id = f.venue_place_id
     LEFT JOIN pg_timezone_names z ON z.name = v.timezone
     WHERE f.verified = true`
  );
  return { available: true, observedAt: Boolean(observedAt), ...row };
}

const FEEDBACK_CLOCK_REFUSAL_MESSAGE =
  'REFUSED: verified venue_feedback rows whose stored (day_of_week, hour) disagree with '
  + 'the moment of the report (observed_at, else created_at) rendered in their venue timezone. '
  + 'Those bucket keys are on the UTC clock '
  + '(routes/feedback.js wrote EXTRACT(DOW/HOUR FROM NOW()) before the venue-local fix), so '
  + 'exporting them would put a second clock in the hour column — the disease migration 023 '
  + 'cured for ml_training_data, and the exact risk PRE-RETRAIN-AUDIT finding 13 raised '
  + 'against this export path. Apply migration 021_backfill_feedback_local_buckets.sql '
  + '(it runs on server boot and is idempotent), then export again.';

// Export every eligible feedback cell for one city onto `stream`. Returns
// counters; the caller aggregates and reports them.
async function exportFeedbackCity(pool, city, stream, crowdMap, counters, { includeHarvested = false, observedAt = false } = {}) {
  const q = feedbackCandidateQuery(city, { includeHarvested, observedAt });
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
  if (counters.candidates > FEEDBACK_ROW_CAP) {
    const err = new Error(
      `REFUSED: more than ${FEEDBACK_ROW_CAP} verified feedback candidate rows. This path `
      + 'groups them in memory on the assumption that verified feedback stays orders of '
      + 'magnitude below the vendor corpus. That assumption has expired — move the '
      + 'per-(venue, dow, hour, date) grouping into SQL rather than raising this cap.'
    );
    err.code = 'FEEDBACK_ROW_CAP';
    throw err;
  }

  let chunk = '';
  for (const cell of groupFeedbackCells(rows)) {
    counters.cells += 1;
    const out = feedbackCellToTrainingRow(cell, crowdMap);
    if (out.excluded) {
      counters.excluded[out.excluded] = (counters.excluded[out.excluded] || 0) + 1;
      if (FEEDBACK_EXCLUSION_REASONS[out.excluded].kind === 'corrupt') {
        counters.corrupt.push({ reason: out.excluded, city, key: cell.key, detail: out.detail });
      }
      continue;
    }
    counters.emitted += 1;
    counters.reporters += out.reporters;
    chunk += rowToCsv(out.row) + '\n';
  }
  if (chunk) {
    const backpressure = write(stream, chunk);
    if (backpressure) await backpressure;
  }
  return counters;
}

function newFeedbackCounters() {
  return { candidates: 0, cells: 0, emitted: 0, reporters: 0, excluded: {}, corrupt: [] };
}

function rowToCsv(row) {
  const types = row.google_types || [];
  return [
    row.venue_id,
    row.day_of_week,
    row.hour,
    row.month,
    row.season,
    row.is_holiday ? 1 : 0,
    row.is_school_break ? 1 : 0,
    row.venue_category,
    row.price_level,
    row.rating,
    row.review_count,
    row.temperature,
    row.humidity,
    row.wind_speed,
    row.weather_condition,
    row.weather_condition_code,
    boolField(row.is_raining),
    boolField(row.event_nearby),
    row.event_distance_km,
    row.event_size,
    row.event_type,
    row.event_hours_until,
    boolField(row.has_nearby_event),
    row.nearest_event_distance_km,
    row.nearest_event_attendance,
    row.total_nearby_events,
    row.total_nearby_attendance,
    row.nearest_event_type,
    row.baseline_busyness,
    row.collection_mode === 'realtime' ? 1 : 0,
    row.busyness_pct,
    row.city,
    types[0] || '',
    types[1] || '',
    types[2] || '',
    row.latitude,
    row.longitude,
    row.avg_user_crowd,
    row.user_feedback_count,
    row.avg_prediction_error,
    observedDate(row),
    labelProvenance(row),
    labelSource(row),
    vendorForecastPct(row),
    eventsObserved(row),
    liveHourStart(row),
    boolField(row.live_venue_open),
    row.live_local_time,
  ].map(escapeCsv).join(',');
}

// 2026-09-26: BestTime's analysis.hour_start for a live reading, an hour of the
// day or nothing. Anything else is written as empty rather than guessed at.
function liveHourStart(row) {
  const v = row.live_hour_start;
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : '';
}

// The corpus contract, 48 columns, in exactly this order.
const HEADER = [
  'venue_id',
  'day_of_week', 'hour', 'month', 'season',
  'is_holiday', 'is_school_break',
  'venue_category', 'price_level', 'rating', 'review_count',
  'temperature', 'humidity', 'wind_speed',
  'weather_condition', 'weather_condition_code', 'is_raining',
  'event_nearby', 'event_distance_km', 'event_size', 'event_type', 'event_hours_until',
  'has_nearby_event', 'nearest_event_distance_km', 'nearest_event_attendance',
  'total_nearby_events', 'total_nearby_attendance', 'nearest_event_type',
  'baseline_busyness', 'is_realtime',
  'busyness_pct',
  'city',
  'google_type_1', 'google_type_2', 'google_type_3',
  'latitude', 'longitude',
  'avg_user_crowd', 'user_feedback_count', 'avg_prediction_error',
  'observed_date', 'label_provenance',
  'label_source', 'vendor_forecast_pct',
  'events_observed',
  'live_hour_start', 'live_venue_open', 'live_local_time',
].join(',');

const UNDECLARED_WEEKLY_MESSAGE =
  'REFUSED: ml_training_data still holds weekly rows that do not declare '
  + `hour_axis = '${HOUR_AXIS_VENUE_LOCAL}'. Their hour column is a BestTime array index, `
  + 'six hours off the venue clock, so their delta labels, their baseline groups and the '
  + 'category baselines shipped in model_metadata.json would all be wrong. Apply migration '
  + '023_backfill_ml_weekly_local_hours.sql (it runs on server boot), re-run '
  + '`node scripts/ml/buildBaselines.js`, then export again.';

// Optional columns, each with the reason it may be absent.
const OPTIONAL_COLUMNS = {
  label_source: 'collectRealtime.js writes it; without it every realtime label is "unknown"',
  observed_date: 'collectRealtime.js writes it; without it the date is derived from collected_at',
  hour_axis: 'migration 023 adds it; without it NO weekly row can declare its axis',
  vendor_forecast_pct: 'migration 025 adds it; without it the vendor forecast column is empty '
    + 'on every row and a "live" label cannot be checked against the counterfactual',
  events_observed: 'migration 045 adds it; without it NO row can say whether its '
    + 'has_nearby_event is a measurement or the column default, which is the state the '
    + 'whole 3.9M-row corpus is already in',
  live_hour_start: 'migration 094 adds it; without it no live reading says which hour BestTime '
    + 'measured it for',
  live_venue_open: 'migration 094 adds it; without it no live reading says whether BestTime '
    + 'had the venue open',
  live_local_time: 'migration 094 adds it; without it no live reading carries the vendor clock',
};

async function columnsPresent(db, table) {
  const { rows } = await db.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1`,
    [table]
  );
  return new Set(rows.map((r) => r.column_name));
}

// Everything that has to be true BEFORE a two-hour export starts, checked in
// one round trip each. Returns { optional, undeclaredWeekly, calendarGaps }.
async function preflight(db, log = console.log) {
  const present = await columnsPresent(db, 'ml_training_data');
  const optional = {};
  for (const [name, why] of Object.entries(OPTIONAL_COLUMNS)) {
    optional[name] = present.has(name);
    if (!optional[name]) log(`[Export] NOTE: ml_training_data.${name} does not exist — ${why}`);
  }

  // The axis gate. EXISTS, not COUNT: this table is millions of rows.
  let undeclaredWeekly = true;
  if (optional.hour_axis) {
    const { rows: [{ undeclared }] } = await db.query(
      `SELECT EXISTS (
         SELECT 1 FROM ml_training_data
          WHERE collection_mode = 'weekly'
            AND hour_axis IS DISTINCT FROM $1
       ) AS undeclared`,
      [HOUR_AXIS_VENUE_LOCAL]
    );
    undeclaredWeekly = undeclared;
  }

  // Not a refusal: FLOCK_CALENDAR_POLICY=drop is a legitimate (if unreleasable) way to
  // run without these.
  const { rows: [calendarGaps] } = await db.query(
    `SELECT COUNT(*)::bigint AS total,
            COUNT(*) FILTER (WHERE month IS NULL OR month = 0)::bigint AS no_month,
            COUNT(*) FILTER (WHERE season IS NULL OR season = '')::bigint AS no_season
       FROM ml_training_data
      WHERE busyness_pct IS NOT NULL`
  );

  // Restricted to realtime rows because that is the only population either column
  // describes; a weekly row leaving both NULL is the design, not a gap.
  const provenance = await labelCoverage(db, optional);
  const rt = Number(provenance.realtime_rows);
  if (rt > 0) {
    const pct = (n) => ((Number(n) / rt) * 100).toFixed(1);
    log(`[Export] Label provenance: ${rt} realtime rows — `
      + `${provenance.named} named live/forecast (${pct(provenance.named)}%), `
      + `${provenance.with_vendor_forecast} carry a vendor forecast `
      + `(${pct(provenance.with_vendor_forecast)}%).`);
    if (Number(provenance.named) === 0) {
      log('[Export] NOTE: every realtime row exports as label_provenance=unknown and an empty '
        + 'vendor_forecast_pct. That is the recorded state of the pre-2026-08-15 corpus and it '
        + 'is not recoverable (migration 025 header). The columns are carried, not featurised, '
        + 'so this costs the retrain nothing — it only means the vendor-distance question '
        + 'stays unanswerable until collectRealtime.js has run again.');
    }
  }

  // the event-provenance census, said out loud on every export.
  const events = await eventProvenanceCensus(db, optional);
  if (events.total > 0) {
    const share = ((events.zeroEventRows / events.total) * 100).toFixed(1);
    log(`[Export] Event provenance: ${events.observed} of ${events.total} labelled rows record `
      + `that their event state was measured, ${events.unavailable} record that it could not be, `
      + `${events.total - events.observed - events.unavailable} record nothing either way.`);
    if (events.zeroEventCities.length > 0) {
      log(`[Export] WARNING: ${events.zeroEventCities.length} of ${events.cities} cities hold `
        + `ZERO rows with a nearby event: ${events.zeroEventRows} rows, ${share}% of the corpus. `
        + 'A city where every single row says "no event" is a statement about Ticketmaster '
        + 'collection coverage, not about the city, and the model reads it as the second one. '
        + `Cities: ${events.zeroEventCities.map((c) => `${c.city} (${c.rows})`).join(', ')}`);
    }
    if (!optional.events_observed) {
      log('[Export] NOTE: ml_training_data has no events_observed column, so every row exports '
        + 'with the provenance field empty. That is the honest reading of the pre-045 corpus: '
        + 'an observed false and a defaulted false left identical bytes and no backfill can '
        + 'separate them. Apply migration 045 and re-run enrichWithEvents.js to make FUTURE '
        + 'rows separable. See MODEL-METRICS.md before weighting these rows.');
    }
  }

  const feedbackColumns = await columnsPresent(db, 'venue_feedback');
  const feedback = await feedbackCensus(db, feedbackColumns.has('verified'), {
    observedAt: feedbackColumns.has('observed_at'),
  });
  if (!feedback.available) {
    log('[Export] NOTE: venue_feedback has no `verified` column (migration 003). The '
      + 'feedback-label path is disabled: an unverified report must never become a '
      + 'training label.');
  } else {
    log(`[Export] Feedback labels: ${feedback.verified_rows} verified venue_feedback rows — `
      + `${feedback.in_ml_venues} at a venue in ml_venues, `
      + `${feedback.with_usable_timezone} of those with a usable timezone.`);
    if (Number(feedback.verified_rows) === 0) {
      log('[Export] NOTE: no verified feedback exists yet, so the only label source in this '
        + 'corpus is BestTime. Until that changes the model can only be rewarded for agreeing '
        + `with one vendor. The path is built and dormant; set ${FEEDBACK_ENABLE_ENV}=1 with a `
        + `measured ${FEEDBACK_CROWD_MAP_ENV} once there are rows.`);
    }
  }

  // A database on 036 but not 044 exports owner rows with the provenance field empty,
  // which is the truth about them.
  const ownerContextColumns = await columnsPresent(db, 'venue_owner_report_context');
  const ownerContext = { events_observed: ownerContextColumns.has('events_observed') };
  if (ownerContextColumns.size > 0 && !ownerContext.events_observed) {
    log('[Export] NOTE: venue_owner_report_context has no events_observed column (migration '
      + '044). Owner-label rows export with an empty events_observed: a stored false there '
      + 'may be a Ticketmaster answer or may be a timeout, and nothing recorded which.');
  }

  // prepare_features.py maps those two by their exact reading and refuses any other; this
  // is where the export says so before a two-hour run rather than after.
  const eventTypes = await eventTypeCensus(db);
  if (eventTypes.values.length > 0) {
    log(`[Export] Event types: ${eventTypes.values.map((v) => `${v.type} (${v.rows})`).join(', ')}.`);
    if (eventTypes.outside.length > 0) {
      log(`[Export] WARNING: ${eventTypes.outside.length} nearest_event_type value(s) fall outside `
        + `the etype vocabulary [${EVENT_TYPE_VOCABULARY.join(', ')}]: `
        + `${eventTypes.outside.map((v) => `${v.type} (${v.rows})`).join(', ')}. The CSV carries `
        + 'them as stored. prepare_features.py maps the two legacy values eventService.js '
        + 'used to write (concert -> music, film -> other) and REFUSES any other by name.');
    }
  }

  return { optional, undeclaredWeekly, calendarGaps, provenance, feedback, events, ownerContext, eventTypes };
}

// A few thousand rows carry one, so the aggregate is cheap even though the scan is the
// same full pass the other censuses make.
async function eventTypeCensus(db) {
  const { rows } = await db.query(
    `SELECT nearest_event_type AS type, COUNT(*)::bigint AS rows
       FROM ml_training_data
      WHERE busyness_pct IS NOT NULL AND nearest_event_type IS NOT NULL
      GROUP BY nearest_event_type
      ORDER BY rows DESC, nearest_event_type`
  );
  const values = rows.map((r) => ({ type: String(r.type), rows: Number(r.rows) }));
  const outside = values.filter((v) => !EVENT_TYPE_VOCABULARY.includes(v.type.trim().toLowerCase()));
  return { values, outside };
}

// COUNT(vendor_forecast_pct), not a SUM over a truthiness test: COUNT of a column counts
// NON-NULLS, so a stored forecast of 0 is counted.
async function labelCoverage(db, optional) {
  const named = optional.label_source
    ? `COUNT(*) FILTER (WHERE label_source IN ('live', 'forecast'))::bigint`
    : '0::bigint';
  const vendored = optional.vendor_forecast_pct
    ? 'COUNT(vendor_forecast_pct)::bigint'
    : '0::bigint';
  const { rows: [row] } = await db.query(
    `SELECT COUNT(*)::bigint AS realtime_rows,
            ${named} AS named,
            ${vendored} AS with_vendor_forecast
       FROM ml_training_data
      WHERE collection_mode = 'realtime' AND busyness_pct IS NOT NULL`
  );
  return row;
}

async function eventProvenanceCensus(db, optional) {
  const observed = optional.events_observed
    ? `COUNT(*) FILTER (WHERE t.events_observed IS TRUE)::bigint`
    : '0::bigint';
  const unavailable = optional.events_observed
    ? `COUNT(*) FILTER (WHERE t.events_observed IS FALSE)::bigint`
    : '0::bigint';
  const { rows } = await db.query(
    `SELECT v.city,
            COUNT(*)::bigint AS rows,
            COUNT(*) FILTER (WHERE t.has_nearby_event IS TRUE)::bigint AS with_event,
            ${observed} AS observed,
            ${unavailable} AS unavailable
       FROM ml_training_data t
       JOIN ml_venues v ON t.venue_id = v.id
      WHERE t.busyness_pct IS NOT NULL
      GROUP BY v.city`
  );
  const total = rows.reduce((s, r) => s + Number(r.rows), 0);
  const zeroEventCities = rows
    .filter((r) => Number(r.with_event) === 0)
    .sort((a, b) => Number(b.rows) - Number(a.rows));
  return {
    cities: rows.length,
    total,
    withEvent: rows.reduce((s, r) => s + Number(r.with_event), 0),
    observed: rows.reduce((s, r) => s + Number(r.observed), 0),
    unavailable: rows.reduce((s, r) => s + Number(r.unavailable), 0),
    zeroEventCities,
    zeroEventRows: zeroEventCities.reduce((s, r) => s + Number(r.rows), 0),
  };
}

// fs.WriteStream.write() returns false when its buffer is full and the rest is held in
// memory until the OS catches up.
function write(stream, chunk) {
  if (stream.write(chunk)) return null;
  return new Promise((resolve, reject) => {
    const onDrain = () => { stream.removeListener('error', onError); resolve(); };
    const onError = (err) => { stream.removeListener('drain', onDrain); reject(err); };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

function finished(stream) {
  return new Promise((resolve, reject) => {
    const onFinish = () => { stream.removeListener('error', onError); resolve(); };
    const onError = (err) => { stream.removeListener('finish', onFinish); reject(err); };
    stream.once('finish', onFinish);
    stream.once('error', onError);
  });
}

let cursorSeq = 0;

// Stream one city through a server-side cursor.
function isQuarantinedRow(row) {
  return row.collection_mode === 'realtime'
    && labelSource(row) === 'live'
    && labelQuarantine.isQuarantinedDate(observedDate(row));
}

async function exportCity(pool, city, stream, optional, onRows,
  { includeHarvested = false, includeQuarantined = false, quarantined = null } = {}) {
  const q = cityQuery(city, optional, { includeHarvested });
  const name = `flock_export_cur_${++cursorSeq}`;
  const client = await pool.connect();
  let rows = 0;
  let written = 0;
  try {
    // Explicit READ ONLY on top of the connection-level default: the guarantee
    // should not depend on how the pool was constructed.
    await client.query('BEGIN READ ONLY');
    await client.query(`DECLARE ${name} NO SCROLL CURSOR FOR ${q.text}`, q.values);
    for (;;) {
      const batch = await client.query(`FETCH FORWARD ${FETCH_SIZE} FROM ${name}`);
      if (batch.rows.length === 0) break;
      let chunk = '';
      for (const row of batch.rows) {
        if (!includeQuarantined && isQuarantinedRow(row)) {
          if (quarantined) quarantined.rows += 1;
          continue;
        }
        chunk += rowToCsv(row) + '\n';
        written += 1;
      }
      const backpressure = write(stream, chunk);
      if (backpressure) await backpressure;
      rows += batch.rows.length;
      if (onRows) onRows(rows);
    }
    await client.query(`CLOSE ${name}`);
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* the transaction is already gone */ }
    throw err;
  } finally {
    client.release();
  }
  // Rows written: a quarantined row is read and counted, never written.
  return written;
}

// How many venues and labelled rows the harvested choice covers, read before anything is
// written so the log says what the CSV does and does not hold.
async function harvestedCensus(db) {
  const { rows: [r] } = await db.query(
    `SELECT COUNT(DISTINCT v.id)::bigint AS venues, COUNT(t.id)::bigint AS rows
       FROM ml_venues v
       LEFT JOIN ml_training_data t ON t.venue_id = v.id AND t.busyness_pct IS NOT NULL
      WHERE v.besttime_status = '${HARVESTED_STATUS}'`
  );
  return { venues: Number(r.venues), rows: Number(r.rows) };
}

async function runExport({ pool, outDir = __dirname, log = console.log, includeHarvested = false, includeQuarantined = false } = {}) {
  const started = Date.now();
  const trainPath = path.join(outDir, 'training_data.csv');
  const holdoutPath = path.join(outDir, 'holdout_data.csv');
  const trainTmp = `${trainPath}.partial`;
  const holdoutTmp = `${holdoutPath}.partial`;

  // FIRST, before anything can fail: the previous run's files go.
  for (const p of [trainPath, holdoutPath, trainTmp, holdoutTmp]) {
    fs.rmSync(p, { force: true });
  }

  const pre = await preflight(pool, log);
  if (pre.undeclaredWeekly) {
    const err = new Error(UNDECLARED_WEEKLY_MESSAGE);
    err.code = 'UNDECLARED_HOUR_AXIS';
    throw err;
  }
  const gaps = pre.calendarGaps;
  if (Number(gaps.no_month) > 0 || Number(gaps.no_season) > 0) {
    log(`[Export] WARNING: ${gaps.no_month} of ${gaps.total} labelled rows carry no month and `
      + `${gaps.no_season} carry no season. prepare_features.py REFUSES THE WHOLE RUN on `
      + 'the first such row (month=0 with four zero season one-hots is a point inference '
      + 'can never produce), so this export would be an hour spent on a CSV it will reject. '
      + 'Migration 024 stamps both from collected_at — apply it, or accept a run under '
      + 'FLOCK_CALENDAR_POLICY=drop, which is not shippable.');
  }

  const harvested = await harvestedCensus(pool);
  log(`[Export] Harvested venues (besttime_status '${HARVESTED_STATUS}'): ${harvested.venues} venues, `
    + `${harvested.rows} labelled rows, ${includeHarvested
      ? `INCLUDED (${INCLUDE_HARVESTED_FLAG}). Serving leaves them out of the neighbour box until their status `
        + 'changes, so a model trained on this CSV ships only with that change (RETRAIN.md, "Venue Filter harvest").'
      : `EXCLUDED, as serving excludes them from the neighbour box. ${INCLUDE_HARVESTED_FLAG} includes them for a retrain that measures them.`}`);

  log('[Export] Finding cities with data...');
  const { rows: cityRows } = await pool.query(
    `SELECT DISTINCT v.city FROM ml_training_data t JOIN ml_venues v ON t.venue_id = v.id WHERE t.busyness_pct IS NOT NULL ORDER BY v.city`
  );
  const cities = cityRows.map((r) => r.city);
  log(`[Export] Found ${cities.length} cities: ${cities.join(', ')}`);

  const trainStream = fs.createWriteStream(trainTmp);
  const holdoutStream = fs.createWriteStream(holdoutTmp);
  let trainCount = 0;
  let holdoutCount = 0;
  const quarantinedCounts = {};
  log(`[Export] Label quarantine: ${labelQuarantine.WINDOWS.map((w) => `${w.id} (${w.fromDate}..${w.throughDate})`).join(', ')}; `
    + (includeQuarantined
      ? `its live rows are INCLUDED (${INCLUDE_QUARANTINED_FLAG}); prepare_features.py refuses this export unless told otherwise.`
      : `its live rows are left out. ${INCLUDE_QUARANTINED_FLAG} keeps them for an analysis.`));
  const cityCounts = {};

  // Resolved BEFORE a single byte is written: an operator who set the flag without a
  // mapping must find out in the first second, not after a two-hour vendor export.
  const feedbackEnabled = feedbackExportRequested();
  let crowdMap = null;
  const feedbackCounters = newFeedbackCounters();
  if (feedbackEnabled) {
    if (!pre.feedback.available) {
      const err = new Error(
        `REFUSED: ${FEEDBACK_ENABLE_ENV} is set but venue_feedback has no \`verified\` column, `
        + 'so unverified reports could not be excluded. Apply migration 003.'
      );
      err.code = 'FEEDBACK_UNVERIFIABLE';
      throw err;
    }
    crowdMap = parseFeedbackCrowdMap(process.env[FEEDBACK_CROWD_MAP_ENV]);
    log(`[Export] Feedback labels ENABLED. crowd_level -> busyness_pct map: `
      + `1=${crowdMap[1]}, 2=${crowdMap[2]}, 3=${crowdMap[3]} (operator-supplied; there is no `
      + 'default). Rows are emitted with label_source=' + FEEDBACK_LABEL_SOURCE
      + ', which prepare_features.py currently REFUSES by name — see the handoff note above '
      + 'labelProvenance(). That interlock is why this cannot silently reach training.');
  }

  const ownerEnabled = ownerLabels.ownerExportRequested();
  const ownerCounters = ownerLabels.newOwnerCounters();
  const ownerCensusResult = await ownerLabels.ownerCensus(pool);
  if (!ownerCensusResult.available) {
    log('[Export] NOTE: venue_owner_reports does not exist — migration 031 has not run on this database.');
  } else {
    log(`[Export] Owner readings in the database: ${ownerCensusResult.readings} `
      + `across ${ownerCensusResult.venues} venue(s) (${ownerCensusResult.retracted} retracted, `
      + `${ownerCensusResult.diverged} diverged). The day this stops being zero is the day the `
      + 'corpus starts growing again — BestTime froze 2026-05-18.');
  }
  if (ownerEnabled) {
    if (!ownerCensusResult.available) {
      const err = new Error(
        `REFUSED: ${ownerLabels.OWNER_ENABLE_ENV} is set but venue_owner_reports does not exist. `
        + 'Apply migration 031 (it runs on server boot).'
      );
      err.code = 'OWNER_TABLE_MISSING';
      throw err;
    }
    log(`[Export] Owner labels ENABLED. Rows are emitted with label_source=`
      + `${ownerLabels.OWNER_LABEL_SOURCE}, owner-median anchored, and prepare_features.py `
      + 'currently REFUSES that value by name. Serving baselines are untouched by design.');
  }

  try {
    await write(trainStream, HEADER + '\n');
    await write(holdoutStream, HEADER + '\n');

    for (const city of cities) {
      log(`[Export] Exporting ${city}...`);
      const isHoldout = HOLDOUT_CITIES.includes(city);
      const stream = isHoldout ? holdoutStream : trainStream;
      // A city can take minutes. Say something every 250k rows so a long export
      // is distinguishable from a hung one.
      let announced = 0;
      const cityQuarantine = { rows: 0 };
      const n = await exportCity(pool, city, stream, pre.optional, (soFar) => {
        if (soFar - announced >= 250000) {
          announced = soFar;
          log(`    ... ${soFar} rows`);
        }
      }, { includeHarvested, includeQuarantined, quarantined: cityQuarantine });
      cityCounts[city] = n;
      if (isHoldout) holdoutCount += n; else trainCount += n;
      log(`  ${n} rows ${isHoldout ? '(holdout)' : '(train)'}`);
      if (cityQuarantine.rows > 0) {
        quarantinedCounts[city] = cityQuarantine.rows;
        log(`  ${cityQuarantine.rows} live-labelled rows inside a quarantined window left out (services/labelQuarantine.json)`);
      }

      if (feedbackEnabled) {
        const before = feedbackCounters.emitted;
        await exportFeedbackCity(pool, city, stream, crowdMap, feedbackCounters, {
          includeHarvested,
          observedAt: pre.feedback.observedAt === true,
        });
        const added = feedbackCounters.emitted - before;
        if (added > 0) {
          cityCounts[city] += added;
          if (isHoldout) holdoutCount += added; else trainCount += added;
          log(`  + ${added} feedback-labelled rows`);
        }
      }

      if (ownerEnabled) {
        const before = ownerCounters.emitted;
        await ownerLabels.exportOwnerCity(pool, city, stream, ownerCounters, {
          rowToCsv,
          baselineAggregateSql: BASELINE_AGGREGATE_SQL,
          write,
          // whether migration 044's provenance column is there to
          // read. Probed once in preflight, not once per city.
          optional: pre.ownerContext,
          venueClause: harvestedClause('v', includeHarvested),
        });
        const added = ownerCounters.emitted - before;
        if (added > 0) {
          cityCounts[city] += added;
          if (isHoldout) holdoutCount += added; else trainCount += added;
          log(`  + ${added} owner-labelled rows (owner-median anchored)`);
        }
      }
    }

    // A corrupt row is never a counted skip.
    if (feedbackCounters.corrupt.length > 0) {
      const byReason = {};
      for (const c of feedbackCounters.corrupt) byReason[c.reason] = (byReason[c.reason] || 0) + 1;
      const lines = Object.entries(byReason).map(([reason, n]) =>
        `  ${n} cell(s): ${reason} — ${FEEDBACK_EXCLUSION_REASONS[reason].why}`);
      const first = feedbackCounters.corrupt[0];
      const err = new Error(
        (byReason.clock_disagreement ? FEEDBACK_CLOCK_REFUSAL_MESSAGE + '\n' : '')
        + 'REFUSED: venue_feedback cells that cannot be honestly labelled.\n'
        + lines.join('\n')
        + `\n  First offender: city=${first.city} cell=${first.key}`
        + (first.detail !== undefined ? ` detail=${first.detail}` : '')
        + '\n  These are not "absent" rows. Each one contradicts something the schema or a '
        + 'migration guarantees, and letting it become a counted skip is how a bad label '
        + 'stays invisible.'
      );
      err.code = 'FEEDBACK_CORRUPT_ROWS';
      throw err;
    }

    // Same rule, owner path: a reading outside its own CHECK domain proves the
    // constraint is missing from the database this corpus came from.
    if (ownerCounters.corrupt.length > 0) {
      const first = ownerCounters.corrupt[0];
      const err = new Error(
        'REFUSED: venue_owner_reports rows that cannot be honestly labelled.\n'
        + ownerCounters.corrupt.map((c) =>
          `  ${c.reason} — ${ownerLabels.OWNER_EXCLUSION_REASONS[c.reason].why}`).join('\n')
        + `\n  First offender: city=${first.city} venue_id=${first.venueId}`
        + (first.detail !== undefined ? ` detail=${first.detail}` : '')
      );
      err.code = 'OWNER_CORRUPT_ROWS';
      throw err;
    }

    trainStream.end();
    holdoutStream.end();
    await Promise.all([finished(trainStream), finished(holdoutStream)]);
  } catch (err) {
    trainStream.destroy();
    holdoutStream.destroy();
    fs.rmSync(trainTmp, { force: true });
    fs.rmSync(holdoutTmp, { force: true });
    throw err;
  }

  // Only now do these become the files prepare_features.py will read.
  fs.renameSync(trainTmp, trainPath);
  fs.renameSync(holdoutTmp, holdoutPath);

  const elapsedMs = Date.now() - started;
  const trainBytes = fs.statSync(trainPath).size;
  const holdoutBytes = fs.statSync(holdoutPath).size;
  const mb = (b) => (b / (1024 * 1024)).toFixed(1);

  log(`\n[Export] Training set: ${trainCount} rows → ${trainPath} (${mb(trainBytes)} MB)`);
  log(`[Export] Holdout set: ${holdoutCount} rows → ${holdoutPath} (${mb(holdoutBytes)} MB)`);
  log(`[Export] Holdout cities: ${HOLDOUT_CITIES.join(', ')}`);
  log(`[Export] Elapsed: ${(elapsedMs / 1000).toFixed(1)}s for ${trainCount + holdoutCount} rows`);
  const quarantinedTotal = Object.values(quarantinedCounts).reduce((a, b) => a + b, 0);
  log(`[Export] Quarantined live rows left out: ${quarantinedTotal}${includeQuarantined ? ` (none: ${INCLUDE_QUARANTINED_FLAG})` : ''}`);

  if (feedbackEnabled) {
    log(`\n[Export] Feedback labels: ${feedbackCounters.candidates} verified reports -> `
      + `${feedbackCounters.cells} (venue, dow, hour, date) cells -> `
      + `${feedbackCounters.emitted} rows from ${feedbackCounters.reporters} reporter-votes.`);
    const skipped = Object.entries(feedbackCounters.excluded);
    if (skipped.length === 0) {
      log('[Export]   no cells excluded.');
    } else {
      for (const [reason, n] of skipped.sort((a, b) => b[1] - a[1])) {
        log(`[Export]   excluded ${n} cell(s): ${reason} — ${FEEDBACK_EXCLUSION_REASONS[reason].why}`);
      }
    }
  }

  if (ownerEnabled) {
    log(`\n[Export] Owner labels: ${ownerCounters.candidates} readings -> `
      + `${ownerCounters.emitted} rows from ${ownerCounters.anchoredVenues} anchored venue(s).`);
    for (const [reason, n] of Object.entries(ownerCounters.excluded).sort((a, b) => b[1] - a[1])) {
      log(`[Export]   excluded ${n} reading(s): ${reason} — ${ownerLabels.OWNER_EXCLUSION_REASONS[reason].why}`);
    }
  }

  log('\n[Export] City breakdown:');
  for (const [city, count] of Object.entries(cityCounts).sort((a, b) => b[1] - a[1])) {
    const set = HOLDOUT_CITIES.includes(city) ? '(holdout)' : '(train)';
    log(`  ${city.padEnd(16)} ${String(count).padStart(8)} rows  ${set}`);
  }

  return {
    trainCount, holdoutCount, cityCounts, trainPath, holdoutPath,
    trainBytes, holdoutBytes, elapsedMs,
    harvested: { included: includeHarvested, ...harvested },
    quarantined: { included: includeQuarantined, rows: quarantinedTotal, byCity: quarantinedCounts },
    feedback: { enabled: feedbackEnabled, ...feedbackCounters },
    owner: { enabled: ownerEnabled, ...ownerCounters },
  };
}

// The pool is built HERE, not at module load.
function createPool() {
  require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });
  if (!process.env.DATABASE_URL && process.env.PGHOST) {
    const host = process.env.PGHOST;
    const port = process.env.PGPORT || 5432;
    const user = process.env.PGUSER || 'postgres';
    const pass = process.env.PGPASSWORD || '';
    const db = process.env.PGDATABASE || 'railway';
    process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${db}`;
  }
  const { Pool } = require('pg');
  return new Pool({
    connectionString: process.env.DATABASE_URL,
    // An explicit PGSSLMODE wins — see config/database.js.
    ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
    // Server-enforced read-only. Any INSERT/UPDATE/DELETE/DDL from this process
    // fails with 25006 instead of touching production.
    options: '-c default_transaction_read_only=on',
  });
}

// The two flags. Anything else is refused rather than ignored: a misspelt
// --include-harvested must not quietly produce the default export.
function parseExportArgs(argv) {
  const args = argv.slice(2);
  const unknown = args.filter((a) => a !== INCLUDE_HARVESTED_FLAG && a !== INCLUDE_QUARANTINED_FLAG);
  if (unknown.length > 0) {
    return { error: `Unknown argument ${unknown.map((a) => `"${a}"`).join(', ')}; the only ones are ${INCLUDE_HARVESTED_FLAG} and ${INCLUDE_QUARANTINED_FLAG}.` };
  }
  return { includeHarvested: args.includes(INCLUDE_HARVESTED_FLAG), includeQuarantined: args.includes(INCLUDE_QUARANTINED_FLAG) };
}

async function main(argv = process.argv) {
  const args = parseExportArgs(argv);
  if (args.error) throw new Error(args.error);
  const pool = createPool();
  try {
    await runExport({ pool, includeHarvested: args.includeHarvested, includeQuarantined: args.includeQuarantined });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[Export] Error:', err.message || err);
    process.exit(1);
  });
}

module.exports = {
  cityQuery,
  isQuarantinedRow,
  INCLUDE_QUARANTINED_FLAG,
  rowToCsv,
  HEADER,
  labelProvenance,
  labelSource,
  vendorForecastPct,
  observedDate,
  OPTIONAL_COLUMNS,
  escapeCsv,
  preflight,
  labelCoverage,
  exportCity,
  runExport,
  createPool,
  BASELINE_AGGREGATE_SQL,
  HOUR_AXIS_VENUE_LOCAL,
  // 2026-09-28: harvested venues, excluded unless asked for.
  HARVESTED_STATUS,
  INCLUDE_HARVESTED_FLAG,
  harvestedClause,
  harvestedCensus,
  parseExportArgs,
  HOLDOUT_CITIES,
  UNDECLARED_WEEKLY_MESSAGE,
  FETCH_SIZE,
  // An earlier change — venue_feedback as a label source.
  FEEDBACK_LABEL_SOURCE,
  FEEDBACK_ENABLE_ENV,
  FEEDBACK_CROWD_MAP_ENV,
  FEEDBACK_MAP_REQUIRED_MESSAGE,
  FEEDBACK_CLOCK_REFUSAL_MESSAGE,
  feedbackMomentSql,
  FEEDBACK_EXCLUSION_REASONS,
  MIN_FEEDBACK_REPORTERS,
  FEEDBACK_ROW_CAP,
  parseFeedbackCrowdMap,
  feedbackExportRequested,
  feedbackCandidateQuery,
  groupFeedbackCells,
  feedbackCellToTrainingRow,
  feedbackCensus,
  exportFeedbackCity,
  newFeedbackCounters,
  // event provenance carried rather than fabricated.
  boolField,
  eventsObserved,
  eventProvenanceCensus,
  // the etype vocabulary, and the census that names what sits outside it.
  EVENT_TYPE_VOCABULARY,
  eventTypeCensus,
};
