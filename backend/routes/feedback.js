// Reports calibrate the live score and become training data, so a made-up one does real damage.
const express = require('express');
const { body } = require('express-validator');
const { authenticate, isUnverified } = require('../middleware/auth');
const pool = require('../config/database');
const { isPlaceIdShaped } = require('../utils/places');
const { validTimeZone } = require('../utils/venueZone');
const { planReportStanding, planClock, deviceZoneForPlan } = require('../utils/planReportWindow');

const router = express.Router();
router.use(authenticate);

const clock = { now: () => Date.now() };

// Advisory-lock namespace for this route.
const FEEDBACK_LOCK_NAMESPACE = 81422;

const MAX_REPORTS_PER_HOUR = 10;

// Thrown, so nobody has to remember to roll back before returning.
class Rollback extends Error {}

// Scalar guard — runs BEFORE the express-validator chain.
const { INT4_MAX, requireScalarBody: requireScalarFields, rejectInvalid } = require('../validators/shape');

// Buckets on the venue's own clock: routes/crowd.js looks these up with the venue's hour and
// weekday.
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function venueLocalDayHour(timeZone, at) {
  if (!timeZone || typeof timeZone !== 'string') return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      weekday: 'short',
      hour: 'numeric',
    }).formatToParts(at);
    const weekday = parts.find((p) => p.type === 'weekday')?.value;
    const rawHour = parts.find((p) => p.type === 'hour')?.value;

    const day = WEEKDAY_INDEX[weekday];
    let hour = parseInt(rawHour, 10);
    // Some ICU builds render midnight as "24" under hour12:false.
    if (hour === 24) hour = 0;

    if (!Number.isInteger(day) || !Number.isInteger(hour) || hour < 0 || hour > 23) return null;
    return { day, hour, source: 'venue' };
  } catch {
    // An unknown zone throws RangeError, so try the next source.
    return null;
  }
}

// A signed NFC tap, or accepted membership of a flock that met here. It names what it trusts,
// because 'gps' and 'nfc_unverified' are the reporter's own word. presenceParity.test.js compares
// this with routes/venueDashboard.js.
const VERIFIED_PRESENCE_SQL = `
  SELECT
    EXISTS (
      SELECT 1 FROM venue_checkins
      WHERE user_id = $1
        AND venue_place_id = $2
        AND created_at > NOW() - INTERVAL '3 hours'
        AND checkin_source = 'nfc'
    )
    OR EXISTS (
      SELECT 1
      FROM flock_members fm
      JOIN flocks f ON f.id = fm.flock_id
      WHERE fm.user_id = $1
        AND fm.status = 'accepted'
        -- The host's own record of who was there: attendance = 'no_show' says this person was not,
        -- so their report is not verified.
        AND fm.attendance IS DISTINCT FROM 'no_show'
        AND f.venue_id = $2
        AND f.status IS DISTINCT FROM 'cancelled'
        AND f.event_time BETWEEN (NOW() AT TIME ZONE 'UTC') - INTERVAL '12 hours'
                             AND (NOW() AT TIME ZONE 'UTC') + INTERVAL '12 hours'
        AND (
          SELECT COUNT(*) FROM flock_members m
          WHERE m.flock_id = f.id AND m.status = 'accepted'
        ) >= 2
    ) AS verified`;

// The next morning is too late for the 12 hours above.
const PLAN_FACTS_SQL = `
  SELECT f.venue_id,
         f.venue_longitude,
         EXTRACT(EPOCH FROM (f.event_time AT TIME ZONE 'UTC')) * 1000 AS event_ms,
         (f.status IN ('confirmed', 'completed') AND f.confirmed_at IS NOT NULL
          AND f.confirmed_at <= b.cutoff) AS locked_in,
         COALESCE((fm.joined_at AT TIME ZONE 'UTC') <= b.cutoff, false) AS joined_in_time,
         fm.attendance IS DISTINCT FROM 'no_show' AS not_marked_absent,
         (SELECT COUNT(*) FROM flock_members m
           WHERE m.flock_id = f.id AND m.status = 'accepted'
             AND (m.joined_at AT TIME ZONE 'UTC') <= b.cutoff)::int AS members_in_time
    FROM flocks f
    JOIN flock_members fm
      ON fm.flock_id = f.id AND fm.user_id = $2 AND fm.status = 'accepted'
   CROSS JOIN LATERAL (
     SELECT (GREATEST(f.event_time, f.created_at) AT TIME ZONE 'UTC') + INTERVAL '1 hour' AS cutoff
   ) b
   WHERE f.id = $1`;

router.post('/',
  requireScalarFields,
  [
    // Below the VARCHAR(255) columns, so too long is a 400.
    body('venue_place_id').trim()
      .isLength({ min: 1, max: 200 }).withMessage('venue_place_id is required').bail()
      // Or made-up ids would get round one report per venue per 2 hours.
      .custom((v) => isPlaceIdShaped(v)).withMessage('venue_place_id is not a valid place id'),
    body('venue_name').trim().isLength({ min: 1, max: 200 }).withMessage('venue_name is required'),
    body('crowd_level').isInt({ min: 1, max: 3 }).withMessage('crowd_level must be 1-3'),

    // values:'null' skips null AND undefined.
    body('price_worth').optional({ values: 'null' }).isBoolean().withMessage('price_worth must be a boolean'),
    body('rating').optional({ values: 'null' }).isInt({ min: 1, max: 5 }).withMessage('rating must be 1-5'),
    body('predicted_score').optional({ values: 'null' }).isInt({ min: 0, max: 100 }).withMessage('predicted_score must be 0-100'),

    // Bounds are the int4 range: outside it is a 400, not a 500.
    body('flock_id').optional({ values: 'null' })
      .isInt({ min: 1, max: INT4_MAX }).withMessage('flock_id must be a valid flock id'),

    // Optional venue-local clock hint (see venueLocalDayHour above).
    body('local_day').optional({ values: 'null' }).isInt({ min: 0, max: 6 }).withMessage('local_day must be 0-6'),
    body('local_hour').optional({ values: 'null' }).isInt({ min: 0, max: 23 }).withMessage('local_hour must be 0-23'),
    // Used when ml_venues has no zone for the venue.
    body('time_zone').optional({ values: 'null' })
      .isString().withMessage('time_zone must be a zone name').bail()
      .isLength({ min: 1, max: 64 }).withMessage('time_zone must be a zone name'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const {
        venue_place_id,
        venue_name,
        crowd_level,
        price_worth,
        rating,
        predicted_score,
        flock_id,
        local_day,
        local_hour,
        time_zone,
      } = req.body;

      const flockId = flock_id == null ? null : Number(flock_id);

      // Venue timezone, read BEFORE the transaction on purpose.
      let venueTimezone = null;
      try {
        const tzRow = await pool.query(
          `SELECT timezone FROM ml_venues WHERE google_place_id = $1 LIMIT 1`,
          [venue_place_id]
        );
        venueTimezone = tzRow.rows[0]?.timezone || null;
      } catch (tzErr) {
        console.error('[Feedback] Venue timezone lookup failed, falling back:', tzErr.message);
      }

      // Bucket keys on the venue's clock, not the server's.
      let planFacts = null;
      if (flockId !== null) {
        try {
          const pf = await pool.query(PLAN_FACTS_SQL, [flockId, req.user.id]);
          planFacts = pf.rows[0] || null;
        } catch (pfErr) {
          console.error('[Feedback] Plan lookup failed, filing under the old rule:', pfErr.message);
        }
      }

      const now = new Date(clock.now());
      const windowZone = validTimeZone(venueTimezone) || deviceZoneForPlan(time_zone, planFacts) || null;
      const planStanding = planReportStanding(planFacts, {
        venuePlaceId: venue_place_id,
        nowMs: now.getTime(),
        zone: windowZone,
      });

      // An answer the next morning is filed under the plan's start on the venue's clock
      // (observed_at, migration 136), or "packed" would count for breakfast.
      const planHour = planStanding && planStanding.counts
        ? planClock(planStanding.eventMs, windowZone)
        : null;
      const observedAt = planHour ? new Date(planStanding.eventMs) : null;

      let localClock = planHour ? { ...planHour, source: 'plan' } : venueLocalDayHour(venueTimezone, now);
      if (!localClock && local_day != null && local_hour != null) {
        localClock = { day: Number(local_day), hour: Number(local_hour), source: 'client' };
      }
      if (!localClock) {
        localClock = { day: now.getDay(), hour: now.getHours(), source: 'server' };
      }

      // Measured against the score this person was served in the last 12 hours, whatever the body
      // says. Only 'detail' rows: the others were scored from what the caller sent.
      let servedScore = null;
      let servedPredictionId = null;
      try {
        // Qualify first, then take the newest, or a batch row would hide the card's.
        const servedWindow = planHour
          ? `served_at > to_timestamp($5::double precision / 1000.0) - INTERVAL '12 hours'
              AND served_at < to_timestamp($5::double precision / 1000.0) + INTERVAL '12 hours'`
          : `served_at > NOW() - INTERVAL '12 hours'`;
        const servedParams = [req.user.id, venue_place_id, localClock.day, localClock.hour];
        if (planHour) servedParams.push(planStanding.eventMs);
        const served = await pool.query(
          `SELECT id, score FROM served_predictions
            WHERE user_id = $1 AND venue_place_id = $2
              AND ${servedWindow}
              AND source = 'detail'
              AND (prediction_method IS NULL OR prediction_method <> 'owner_report')
              AND local_day = $3 AND local_hour = $4
            ORDER BY served_at DESC
            LIMIT 1`,
          servedParams
        );
        if (served.rows[0] && Number.isInteger(served.rows[0].score)) {
          servedScore = served.rows[0].score;
          servedPredictionId = served.rows[0].id;
        }
      } catch (spErr) {
        console.error('[Feedback] Served-prediction lookup failed, falling back to client value:', spErr.message);
      }

      // For the hour the client's own clock read.
      const clientPredictedScore = predicted_score ?? null;
      const claimFitsClock = !planHour || (
        local_day != null && local_hour != null
        && Number(local_day) === localClock.day && Number(local_hour) === localClock.hour
      );
      const usableClaim = claimFitsClock ? clientPredictedScore : null;
      const resolvedPredictedScore = servedScore ?? usableClaim;
      const predictedScoreSource = servedScore != null
        ? 'server'
        : (usableClaim != null ? 'client' : null);

      // One transaction, or one account could file without limit.
      const client = await pool.connect();
      let inserted;
      let refusal = null;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1, $2)', [FEEDBACK_LOCK_NAMESPACE, req.user.id]);

        // Accepting is the only way in, so anybody who was there has the row.
        if (flockId !== null) {
          const membership = await client.query(
            `SELECT (SELECT status FROM flocks WHERE id = $1) AS flock_status FROM flock_members
              WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted' LIMIT 1`,
            [flockId, req.user.id]
          );
          if (membership.rowCount === 0) {
            refusal = { status: 403, body: { error: 'That flock is not yours to report on.' } };
            throw new Rollback();
          }
          if (membership.rows[0]?.flock_status === 'cancelled') {
            refusal = {
              status: 409,
              body: { error: 'That plan was called off, so there is no night to report on.', code: 'PLAN_CANCELLED' },
            };
            throw new Rollback();
          }
        }

        // Before the dedupe, which needs the answer.
        const verifiedCheck = await client.query(VERIFIED_PRESENCE_SQL, [req.user.id, venue_place_id]);
        // planHour is set only for a report inside the window.
        const planCounts = planHour != null;
        // Accounts are free to make, so one whose address nobody confirmed proves nothing.
        const verified = !isUnverified(req.user) && (verifiedCheck.rows[0]?.verified === true || planCounts);

        // `flock_id = NULL` matches no row.
        const replacesPlanReports = planCounts ? flockId : null;
        await client.query(
          `DELETE FROM venue_feedback
           WHERE user_id = $1
             AND venue_place_id = $2
             AND ((created_at > NOW() - INTERVAL '2 hours'
                   AND NOT (verified IS TRUE AND $4::boolean))
                  OR flock_id = $3::int)`,
          [req.user.id, venue_place_id, replacesPlanReports, !verified]
        );
        const recentCount = await client.query(
          `SELECT COUNT(*)::int AS n FROM venue_feedback
           WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
          [req.user.id]
        );
        if ((recentCount.rows[0]?.n || 0) >= MAX_REPORTS_PER_HOUR) {
          refusal = { status: 429, body: { error: 'Too many reports in a short time. Try again later.' } };
          throw new Rollback();
        }

        const result = await client.query(
          `INSERT INTO venue_feedback
            (user_id, flock_id, venue_place_id, venue_name, crowd_level, price_worth, rating, predicted_score, predicted_score_source, client_predicted_score, served_prediction_id, day_of_week, hour, verified, observed_at)
          VALUES
            ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
          RETURNING *`,
          [
            req.user.id,
            flockId,
            venue_place_id,
            venue_name,
            crowd_level,
            price_worth ?? null,
            rating ?? null,
            resolvedPredictedScore,
            predictedScoreSource,
            clientPredictedScore,
            servedPredictionId,
            localClock.day,
            localClock.hour,
            verified,
            observedAt,
          ]
        );
        inserted = result.rows[0];

        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        if (!(txErr instanceof Rollback)) throw txErr;
      } finally {
        client.release();
      }

      if (refusal) return res.status(refusal.status).json(refusal.body);

      if (planStanding && planStanding.eligible && planStanding.closesAtMs != null) {
        return res.status(201).json({
          ...inserted,
          plan_report_closes_at: new Date(planStanding.closesAtMs).toISOString(),
          plan_window_closed: planStanding.windowClosed,
        });
      }
      res.status(201).json(inserted);
    } catch (err) {
      console.error('[Feedback] Submit error:', err);
      res.status(500).json({ error: 'Failed to submit feedback' });
    }
  }
);

module.exports = router;
module.exports.__testables = { venueLocalDayHour, clock, PLAN_FACTS_SQL };
