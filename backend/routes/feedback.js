// Crowd reports from people at a venue. They calibrate the live score and become
// training data, so a fabricated one does real damage.
const express = require('express');
const { body, param, validationResult } = require('express-validator');
const { authenticate } = require('../middleware/auth');
const pool = require('../config/database');
const { isPlaceIdShaped } = require('../utils/places');
const { validTimeZone } = require('../utils/venueZone');
const { planReportStanding, planClock, deviceZoneForPlan } = require('../utils/planReportWindow');

const router = express.Router();
router.use(authenticate);

const clock = { now: () => Date.now() };

// flock_id lands in an INTEGER (int4) column.
const INT4_MAX = 2147483647;

// Advisory-lock namespace for this route.
const FEEDBACK_LOCK_NAMESPACE = 81422;

const MAX_REPORTS_PER_HOUR = 10;

// Returning a response from inside the try instead would work, but every future edit
// would have to remember to roll back first — this cannot be forgotten.
class Rollback extends Error {}

// Scalar guard — runs BEFORE the express-validator chain.
const { requireScalarBody: requireScalarFields } = require('../validators/shape');

// day_of_week / hour are BUCKET KEYS, not timestamps: routes/crowd.js looks
// feedback up with `day_of_week = $localDay AND hour BETWEEN $localHour-1 AND
// $localHour+1`, where localDay/localHour are the VENUE's wall clock.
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
    // An unknown/garbage zone throws RangeError. Fall through to the next
    // source rather than 500-ing a feedback submission over a timezone string.
    return null;
  }
}

//   1. An HMAC-SIGNED NFC tap. routes/checkin.js only stores checkin_source
//      'nfc' when the tap URL carries a valid signature under NFC_TAG_SECRET;
//      an unsigned URL visit is stored as 'nfc_unverified'. This is an
//      ALLOWLIST (= 'nfc'), not a blocklist: the older `<> 'manual'` shape
//      would have trusted 'nfc_unverified' and 'gps', both of which are
//      self-asserted.
//
// __tests__/presenceParity.test.js compares the two statements clause by clause
// and pins BOTH halves — the parity and the three differences — so neither file
// can drift, and neither can be "unified" into a false equivalence. Change a
// condition here and read that test before assuming the other file should
// follow.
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
        -- The host's own record of who was there. A cancelled flock is
        -- excluded a line below because it is an explicit "we did not go", and
        -- attendance = 'no_show' is that same statement about one person: the
        -- host slid "done" and un-ticked them. Without this the app marked a
        -- report VERIFIED, and fed it to the live crowd calibration and the ML
        -- export, from somebody its own roster says was not in the room.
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

// is answered after a plan, the next morning included, and the 12 hours above shut at 9
// AM for a 9 PM plan.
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
    // Length caps sit below the VARCHAR(255) columns these land in, so an
    // over-long value is a 400 and never a Postgres 22001 turned into a 500.
    body('venue_place_id').trim()
      .isLength({ min: 1, max: 200 }).withMessage('venue_place_id is required').bail()
      // Same shape rule routes/checkin.js and sockets/handlers.js enforce
      // (utils/places.js). Without it any string at all became a venue in this
      // table, and the per-venue dedupe below keys on it — so fabricated ids
      // were a free way to sidestep "one report per venue per 2 hours".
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
    // The reporter's device zone (IANA name), the plan window's clock when ml_venues has
    // no zone for the venue.
    body('time_zone').optional({ values: 'null' })
      .isString().withMessage('time_zone must be a zone name').bail()
      .isLength({ min: 1, max: 64 }).withMessage('time_zone must be a zone name'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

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

      // "How was it?" asks about the night, and now counts when answered the
      // morning after. Bucketed on the moment of filing, a 9 AM answer that the
      // bar was packed would be read by routes/crowd.js as Saturday 8-10 AM
      // evidence ("packed" at breakfast) and paired with the morning's
      // predicted score in the error feature mlPredictor averages. So a report
      // the window counts takes the plan's start on the venue's clock for its
      // bucket and stores that instant as observed_at (migration 136), which is
      // what the training export dates it by. An answer sent during the night
      // itself is inside the window too, so it takes the start hour as well.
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

      // routes/crowd.js records every score it publishes in served_predictions
      // (one row per user+venue, newest wins); if this user was served a score
      // for this venue in the last 12 hours, THAT is the prediction their
      // report is measured against, whatever the request body says. 12 hours
      // rather than the NFC check-in's 3: feedback is post-hangout by design,
      // and the score acted on was read before the hangout — the same forward
      // window the flock-presence clause uses, for the same reason.
      //
      //   source = 'detail' — an ALLOWLIST of the one write path whose inputs
      //     are the server's. POST /api/crowd/batch scores venues out of a
      //     CLIENT-ASSEMBLED body — rating, review count and utcOffsetMinutes
      //     included — so a caller could post a real bar with rating 1.0 at a
      //     4am offset, have the server publish ~5 and record it, then report
      //     "packed" here and watch their own inputs come back wearing
      //     'server' provenance. Batch rows, and the detail card's own
      //     fallback when Google gave no offset and the CALLER's clock was
      //     used ('detail_client_clock'), are refused as provenance and fall
      //     back to 'client'. NULL (every row written before 038) is refused
      //     by construction: NULL = 'detail' is NULL, never true.
      let servedScore = null;
      let servedPredictionId = null;
      try {
        // Newest QUALIFYING serve wins: the reality-check widget sits ON the
        // venue card, so the score on screen at submit time is the most recent
        // one served. The log is append-only (see routes/crowd.js), so this
        // ORDER BY is what picks "what was on screen" out of the night's serve
        // history — and the two clauses above it decide what is allowed into
        // that history in the first place. Newest-qualifying rather than
        // newest-then-check: a batch row minted a second ago must not shadow
        // the trustworthy card serve underneath it, or an attacker disables
        // server provenance for any venue at will by scrolling a vote list.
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

      // The client's claim is the score on its screen when it filed, for the hour its own
      // clock read (local_day/local_hour).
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

      // Unlimited reports let a single account own a venue's live calibration AND poison
      // future training labels.
      const client = await pool.connect();
      let inserted;
      let refusal = null;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1, $2)', [FEEDBACK_LOCK_NAMESPACE, req.user.id]);

        // The cost of tightening is zero, and that is checkable rather than a
        // judgement call. There is no 'maybe', no 'attended', no intermediate
        // value in that CHECK constraint — accepting is the only way to become
        // part of a flock (routes/flocks.js writes 'accepted' on join and
        // nowhere else). Anyone who was actually at the hangout has an
        // 'accepted' row. No honest submitter loses anything.
        //
        // Why it matters even though the row is inert today. Nothing reads
        // venue_feedback.flock_id — not routes/crowd.js, not
        // services/mlPredictor.js, not routes/venueDashboard.js, not
        // scripts/ml/train/export_training_data.js — and every one of those
        // filters `verified = true`, which an unaccepted invitee cannot get.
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

        // Whether this report counts, settled BEFORE the dedupe below, which needs the
        // answer.
        const verifiedCheck = await client.query(VERIFIED_PRESENCE_SQL, [req.user.id, venue_place_id]);
        // The plan window counts exactly the reports filed under the plan's hour:
        // planHour is set only for a report inside the window, with a zone to read the
        // hour in (above).
        const planCounts = planHour != null;
        const verified = verifiedCheck.rows[0]?.verified === true || planCounts;

        // $3 is NULL unless the window counts this report, and `flock_id = NULL` matches
        // no row; with $4 false the 2 hours are the plain dedupe.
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

// Verified rows only. This endpoint is the public-facing number for a venue,
// and it was the one reader that did not filter: routes/crowd.js,
// services/mlPredictor.js and the training export all restrict to
// verified = true, while this aggregated everything. So the flag was doing its
// job in three places out of four, and the fourth was the one a person reads.
router.get('/venue/:placeId',
  param('placeId').trim()
    .isLength({ min: 1, max: 200 }).withMessage('placeId is required').bail()
    .custom((v) => isPlaceIdShaped(v)).withMessage('placeId is not a valid place id'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const placeId = req.params.placeId;

      // One scan, verified and unverified counted separately.
      const overall = await pool.query(
        `SELECT
          COUNT(*) FILTER (WHERE verified)::int AS total_feedback,
          COUNT(*) FILTER (WHERE NOT COALESCE(verified, false))::int AS unverified_excluded,
          ROUND(AVG(crowd_level) FILTER (WHERE verified)::numeric, 1) AS avg_crowd_level,
          ROUND(AVG(rating) FILTER (WHERE verified)::numeric, 1) AS avg_rating,
          ROUND(
            100.0 * COUNT(*) FILTER (WHERE verified AND price_worth = true)
            / NULLIF(COUNT(*) FILTER (WHERE verified AND price_worth IS NOT NULL), 0), 0
          ) AS price_worth_percent
        FROM venue_feedback
        WHERE venue_place_id = $1`,
        [placeId]
      );

      // Breakdown by day of week — same verified-only rule.
      const byDay = await pool.query(
        `SELECT
          day_of_week,
          ROUND(AVG(crowd_level)::numeric, 1) AS avg_crowd_level,
          COUNT(*)::int AS count
        FROM venue_feedback
        WHERE venue_place_id = $1 AND verified = true
        GROUP BY day_of_week
        ORDER BY day_of_week`,
        [placeId]
      );

      const byDayOfWeek = {};
      for (const row of byDay.rows) {
        byDayOfWeek[row.day_of_week] = {
          avgCrowdLevel: parseFloat(row.avg_crowd_level),
          count: row.count,
        };
      }

      const row = overall.rows[0];
      res.json({
        placeId,
        verifiedOnly: true,
        totalFeedback: row.total_feedback,
        unverifiedExcluded: row.unverified_excluded,
        avgCrowdLevel: row.avg_crowd_level != null ? parseFloat(row.avg_crowd_level) : null,
        avgRating: row.avg_rating != null ? parseFloat(row.avg_rating) : null,
        priceWorthPercent: row.price_worth_percent != null ? parseFloat(row.price_worth_percent) : null,
        byDayOfWeek,
      });
    } catch (err) {
      console.error('[Feedback] Aggregate error:', err);
      res.status(500).json({ error: 'Failed to fetch feedback' });
    }
  }
);

module.exports = router;
module.exports.__testables = { venueLocalDayHour, clock, PLAN_FACTS_SQL };
