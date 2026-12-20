// Owner busy reports: the venue's own 0-100 "we are at X% right now".
const pool = require('../config/database');
const crowdEngine = require('./crowdEngine');
const venueLabel = require('../utils/venueLabel');

const OWNER_REPORT_TTL_MINUTES = 90;
const OWNER_REPORT_TTL_MS = OWNER_REPORT_TTL_MINUTES * 60 * 1000;

const OWNER_DIVERGENCE_POINTS = 25;

const OWNER_DIVERGENCE_STRIKES = 3;
const OWNER_STRIKE_WINDOW_DAYS = 30;

const OWNER_BASIS = 'owner_report';

// Which diverged rows are strikes, over the alias `s`.
function strikeCountSql(placeRef) {
  return `(
      SELECT COALESCE(SUM(1 + FLOOR(EXTRACT(EPOCH FROM (a.last_at - a.first_at)) / ${OWNER_REPORT_TTL_MINUTES * 60})), 0)::int
        FROM (
          SELECT MIN(run.created_at) AS first_at, MAX(run.created_at) AS last_at
            FROM (
              SELECT step.created_at,
                     SUM(step.opens) OVER (ORDER BY step.created_at, step.id ROWS UNBOUNDED PRECEDING) AS assertion
                FROM (
                  SELECT s.id, s.created_at,
                         CASE WHEN LAG(s.id) OVER w IS NULL
                                OR s.created_at - LAG(s.created_at) OVER w >= INTERVAL '${OWNER_REPORT_TTL_MINUTES} minutes'
                                OR ABS(s.busy_percent - LAG(s.busy_percent) OVER w) > ${OWNER_DIVERGENCE_POINTS}
                              THEN 1 ELSE 0 END AS opens
                    FROM venue_owner_reports s
                   WHERE s.google_place_id = ${placeRef}
                     AND s.diverged = true
                     AND s.created_at > NOW() - INTERVAL '${OWNER_STRIKE_WINDOW_DAYS} days'
                  WINDOW w AS (ORDER BY s.created_at, s.id)
                ) step
            ) run
           GROUP BY run.assertion
        ) a
    )`;
}

// Verification is re-checked here, at serve time (the JOIN to venue_profiles), and that
// is not a duplicate of the write path's check.
const LIVE_OWNER_REPORTS_SQL = `
  SELECT DISTINCT ON (r.google_place_id)
         r.id, r.google_place_id, r.busy_percent, r.created_at, r.diverged,
         -- The owner's OWN word for their room, carried on the row that is
         -- already being read, so the consumer surfaces get the same first
         -- link of the attribution chain the dashboard has (routes/
         -- venueDashboard.js attributionCategory). Before this the card, the
         -- vote list and the alternatives list could only infer the noun from
         -- Google's types, so a venue Google types thinly fell back to the
         -- generic word on the card while its own dashboard printed the
         -- specific one: the two-surfaces-disagree shape, in the one field
         -- whose entire job is being exactly right about whose claim the
         -- number is.
         -- Free: the join below replaces an EXISTS over the same row.
         vp.category AS profile_category,
         -- WHEN THIS VENUE'S CURRENT ASSERTION BEGAN, which is not the same
         -- question as when this row was written.
         --
         -- The strike needs contemporaneous evidence (an earlier change above), and
         -- "contemporaneous" used to mean "after r.created_at". Since only the
         -- newest row per place is ever read, that made the write path a reset
         -- button: routes/venueDashboard.js allows one reading a minute, 48 a
         -- day, so an owner holding the same false number up could re-post it
         -- and every report filed against the reading it replaced fell outside
         -- the window, permanently, because the superseded row is never read
         -- again. The evidence window collapsed to the gap between re-posts.
         --
         -- So the window starts where the ASSERTION starts. A prior row counts
         -- as the same assertion when it says materially the same thing: the
         -- file's own definition of material is OWNER_DIVERGENCE_POINTS, the
         -- gap above which two numbers are a disagreement rather than a
         -- rounding difference. Post 95, re-post 95, re-post 93: one assertion,
         -- one window, and the reports filed at any point in it all count.
         -- Change the number by more than that and it is a different claim
         -- about the room, which starts its own window. That is the honest
         -- correction, and it is recognised by what the owner said rather than
         -- by how fast they said it.
         --
         -- No retracted predicate here, deliberately. Retraction takes the
         -- number down, which is the remedy and stays free, but it must not
         -- also wipe what the room said while the number was up: retract 95
         -- and re-post 95 a minute later and the retracted row still anchors
         -- the window. Bounded to one TTL back, so the evidence window is the
         -- nominal life of a reading no matter how often it was re-posted.
         COALESCE((
           SELECT MIN(p.created_at)
             FROM venue_owner_reports p
            WHERE p.google_place_id = r.google_place_id
              AND p.created_at <= r.created_at
              AND p.created_at > r.created_at - INTERVAL '90 minutes'
              AND ABS(p.busy_percent - r.busy_percent) <= ${OWNER_DIVERGENCE_POINTS}
         ), r.created_at) AS assertion_since,
         -- WHAT WAS ON SCREEN WHEN EACH CARRIED REPORT WAS FILED: every reading
         -- this venue posted inside one reading's life up to this one, whatever
         -- its number. The assertion walk above can reach back past a number
         -- that agreed with the room (40, then 55, 60, 65 as the room fills),
         -- and a report says how far off the reading it was filed against
         -- was, not the next one. contemporaneousReports uses this to judge
         -- each carried report against its own reading.
         COALESCE((
           SELECT json_agg(json_build_object('created_at', p.created_at, 'busy_percent', p.busy_percent))
             FROM venue_owner_reports p
            WHERE p.google_place_id = r.google_place_id
              AND p.created_at <= r.created_at
              AND p.created_at > r.created_at - INTERVAL '90 minutes'
         ), '[]'::json) AS recent_readings
    FROM venue_owner_reports r
    JOIN venue_profiles vp
      ON vp.user_id = r.venue_user_id
     AND vp.google_place_id = r.google_place_id
     AND vp.verified = true
    -- A banned owner's live number stops overriding the crowd score the
    -- moment the ban lands, not up to ninety minutes later (venue-owner
    -- audit, 2026-09-05; see the promotions read in routes/venueDashboard.js).
    JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
   WHERE r.google_place_id = ANY($1::text[])
     AND r.retracted = false
     AND r.created_at > NOW() - INTERVAL '90 minutes'
     AND ${strikeCountSql('r.google_place_id')} < ${OWNER_DIVERGENCE_STRIKES}
   ORDER BY r.google_place_id, r.created_at DESC`;

// Map of place id -> raw row.
async function getLiveOwnerReports(placeIds) {
  const ids = (Array.isArray(placeIds) ? placeIds : [placeIds]).filter(
    (id) => typeof id === 'string' && id.length > 0
  );
  if (ids.length === 0) return {};
  try {
    const { rows } = await pool.query(LIVE_OWNER_REPORTS_SQL, [ids]);
    const byPlace = {};
    for (const row of rows) byPlace[row.google_place_id] = row;
    return byPlace;
  } catch (err) {
    console.error('[OwnerReports] live-report read failed, serving predictions:', err.message);
    return {};
  }
}

// The owner's own capacity for the card (venue intake, migration 030's "how many people
// fit"), or null.
const OWNER_CAPACITY_SQL = `
  SELECT vp.capacity
    FROM venue_profiles vp
    JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
   WHERE vp.google_place_id = $1
     AND vp.verified = true
     AND vp.capacity IS NOT NULL
   ORDER BY vp.updated_at DESC NULLS LAST
   LIMIT 1`;

async function getOwnerCapacity(placeId) {
  if (typeof placeId !== 'string' || !placeId) return null;
  try {
    const { rows } = await pool.query(OWNER_CAPACITY_SQL, [placeId]);
    return rows.length ? crowdEngine.ownerCapacityMax(rows[0].capacity) : null;
  } catch (err) {
    console.error('[OwnerReports] owner capacity read failed, using the estimate:', err.message);
    return null;
  }
}

function liveOwnerReport(row, nowMs) {
  if (!row || typeof row !== 'object') return null;
  const percent = Number(row.busy_percent);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  if (row.retracted === true) return null;
  const at = row.created_at instanceof Date
    ? row.created_at.getTime()
    : Date.parse(row.created_at);
  if (!Number.isFinite(at)) return null;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (now - at >= OWNER_REPORT_TTL_MS) return null;
  return {
    percent: Math.round(percent),
    reportedAt: new Date(at).toISOString(),
    expiresAt: new Date(at + OWNER_REPORT_TTL_MS).toISOString(),
  };
}

// Does a live owner reading disagree with what the 28-day blend said?
function ownerDivergesFromReports(result, percent) {
  const cal = result?.calibration;
  if (!cal?.feedbackUsed) return false;
  const engine = Number(result.rawEngineScore);
  const drift = Number(cal.predictionDrift);
  if (!Number.isFinite(engine) || !Number.isFinite(drift)) return false;
  return Math.abs(percent - (engine + drift)) > OWNER_DIVERGENCE_POINTS;
}

// The check above is not that.
function reportRowTime(row) {
  const raw = row?.created_at;
  if (raw instanceof Date) return raw.getTime();
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : NaN;
}

function assertionWindow(ownerRow) {
  const at = reportRowTime(ownerRow);
  if (!Number.isFinite(at)) return null;
  const since = reportRowTime({ created_at: ownerRow?.assertion_since });
  const from = Number.isFinite(since)
    ? Math.min(at, Math.max(since, at - OWNER_REPORT_TTL_MS))
    : at;
  return { from, until: at + OWNER_REPORT_TTL_MS };
}

function recentReadings(ownerRow) {
  if (!Array.isArray(ownerRow?.recent_readings)) return null;
  return ownerRow.recent_readings
    .map((p) => ({ at: reportRowTime(p), percent: Number(p?.busy_percent) }))
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.percent))
    .sort((a, b) => a.at - b.at);
}

// Distinct verified reporters whose report lands inside the owner reading's own live
// window.
function contemporaneousReports(feedbackRows, ownerRow, nowMs) {
  const window = assertionWindow(ownerRow);
  if (!window) return [];
  const { from, until } = window;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const rowAt = reportRowTime(ownerRow);
  const history = recentReadings(ownerRow);
  const byReporter = new Map();
  const unattributed = [];
  for (const row of feedbackRows || []) {
    if (!row || typeof row !== 'object') continue;
    const score = crowdEngine.CROWD_LEVEL_TO_SCORE[row.crowd_level];
    if (score === undefined) continue;
    const at = reportRowTime(row);
    // A row with no readable timestamp cannot be shown to be contemporaneous,
    // so it is not. Same direction as everything else here.
    if (!Number.isFinite(at) || at < from || at > Math.min(until, now)) continue;
    let filedAgainst = null;
    if (history && at < rowAt) {
      for (const p of history) if (p.at <= at) filedAgainst = p.percent;
      // No reading known for that moment is no evidence, same direction.
      if (filedAgainst === null) continue;
    }
    const report = { score, filedAgainst };
    if (row.user_id == null) { unattributed.push(report); continue; }
    byReporter.set(String(row.user_id), report);
  }
  return [...byReporter.values(), ...unattributed];
}

// How far one report puts the room from the current reading, signed.
function reportGap(report, percent) {
  const now = report.score - percent;
  if (report.filedAgainst === null) return now;
  const then = report.score - report.filedAgainst;
  if (Math.sign(now) !== Math.sign(then)) return 0;
  return Math.abs(then) < Math.abs(now) ? then : now;
}

// The strike test itself: enough contemporaneous reporters, and their mean gap from what
// the owner asserted more than OWNER_DIVERGENCE_POINTS.
function strikeableDivergence(feedbackRows, ownerRow, percent, nowMs) {
  const reports = contemporaneousReports(feedbackRows, ownerRow, nowMs);
  if (reports.length < crowdEngine.MIN_CALIBRATION_REPORTERS) return false;
  const gap = reports.reduce((sum, r) => sum + reportGap(r, percent), 0) / reports.length;
  return Math.abs(gap) > OWNER_DIVERGENCE_POINTS;
}

// Stamp a contradicted reading (whether it is a new strike is counted in the read,
// strikeCountSql).
function markDiverged(reportId) {
  pool
    .query('UPDATE venue_owner_reports SET diverged = true WHERE id = $1 AND diverged = false', [reportId])
    .catch((err) => console.error('[OwnerReports] divergence stamp failed:', err.message));
}

// Every live reading is judged, in both branches, before either of them is chosen.
function applyOwnerReport(result, ownerRow, options = {}) {
  if (!result || typeof result !== 'object') return result;
  const live = liveOwnerReport(ownerRow, options.now);
  if (!live) return result;

  // Clients render these fields and never hardcode the words —
  // __tests__/venueLabel.test.js greps the repo to keep it that way.
  const category = venueLabel.normalizeCategory(options.category)
    || venueLabel.normalizeCategory(ownerRow.profile_category)
    || venueLabel.categoryFromTypes(options.venueTypes || result.venueTypes);
  const noun = venueLabel.venueNoun(category);
  const attribution = venueLabel.ownerAttribution(category);

  const reporters = Number.isFinite(options.reporters)
    ? options.reporters
    : (result.calibration?.feedbackUsed ? Number(result.calibration.reportCount) || 0 : 0);

  // Precedence and accountability answer different questions and are not allowed to share
  // a condition.
  if (ownerRow.id != null
      && ownerRow.diverged !== true
      && strikeableDivergence(options.feedbackRows, ownerRow, live.percent, options.now)) {
    markDiverged(ownerRow.id);
  }

  if (reporters >= crowdEngine.MIN_CALIBRATION_REPORTERS) {
    return {
      ...result,
      ownerReport: { ...live, applied: false, outrankedBy: 'user_reports', noun, attribution },
    };
  }

  const out = {
    ...result,
    score: live.percent,
    // An operator's statement about their own room is stated as fact, not
    // hedged into "Usually busy" — the hedge is for category priors.
    label: crowdEngine.publishedLabel(live.percent, { supported: true }),
    // The model's own answer stays visible beside it as rawEngineScore and modelVersion.
    predictionMethod: OWNER_BASIS,
    confidenceBasis: OWNER_BASIS,
    confidenceMeans: 'owner_asserted',
    supported: true,
    ownerReport: { ...live, applied: true, noun, attribution },
  };
  // The served arithmetic's name goes with the served number.
  delete out.numberSource;
  delete out.number_source;
  if (result.waitEstimate !== undefined) {
    out.waitEstimate = crowdEngine.estimateWait(live.percent, result.venueTypes || [], result.priceLevel ?? null);
  }
  if (result.capacity && Number.isFinite(Number(result.capacity.max))) {
    const max = Number(result.capacity.max);
    // Spread first so an owner-given capacity keeps saying so (source).
    out.capacity = { ...result.capacity, current: Math.round((max * live.percent) / 100), max };
  }
  // The best-time answer follows the number too.
  if (typeof options.bestTimeFor === 'function') {
    Object.assign(out, options.bestTimeFor(live.percent));
  }
  return out;
}

module.exports = {
  getLiveOwnerReports,
  getOwnerCapacity,
  OWNER_CAPACITY_SQL,
  liveOwnerReport,
  applyOwnerReport,
  ownerDivergesFromReports,
  assertionWindow,
  contemporaneousReports,
  strikeableDivergence,
  markDiverged,
  OWNER_REPORT_TTL_MINUTES,
  OWNER_REPORT_TTL_MS,
  OWNER_DIVERGENCE_POINTS,
  OWNER_DIVERGENCE_STRIKES,
  OWNER_STRIKE_WINDOW_DAYS,
  OWNER_BASIS,
  LIVE_OWNER_REPORTS_SQL,
  strikeCountSql,
};
