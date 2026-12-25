const express = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate, requireVerified } = require('../middleware/auth');
const { requireVenueTier } = require('../services/venueEntitlements');
// The rules for the owner's live reading are in that service. This router only writes.
const ownerReports = require('../services/ownerReports');
const venueLabel = require('../utils/venueLabel');
const ownerReportContext = require('../services/ownerReportContext');
const { rejectIfProfane } = require('../utils/moderation');
const { upstreamSignal } = require('../utils/upstream');
const { INT4_MAX, scalarOnly, freeText, rejectInvalid } = require('../validators/shape');
const { isPlaceIdShaped } = require('../utils/places');
const { venueEventIsOver21, viewerKnownOver21 } = require('../utils/over21');
// One decision for the venue page, a flock's vote and Birdie.
const { activeDealsForVenues } = require('../utils/venueDeals');
// Only a real calendar date is ever shown to anyone.
const { eventDay, isUpcoming, dayOfEvent, eventDayProblem } = require('../utils/venueEventDate');
const { listedNightsFor } = require('../services/listedNights');
const { upcomingVenueEvents } = require('../services/upcomingVenueEvents');

const router = express.Router();
router.use(authenticate);

// /intelligence, /strip, /this-week and the advisor (routes/advisor.js). 'pro' is Roost's stored
// name.
const requirePro = requireVenueTier('pro');

async function getVenueCtx(userId) {
  const { rows } = await pool.query(
    'SELECT id, google_place_id, verified, category, verification_requested_at FROM venue_profiles WHERE user_id = $1',
    [userId]
  );
  return rows[0] || null;
}

// The words users see on this venue's own reading.
async function attributionCategory(ctx) {
  const own = venueLabel.normalizeCategory(ctx?.category);
  if (own) return own;
  if (!ctx?.google_place_id) return null;
  try {
    const { rows: [v] } = await pool.query(
      'SELECT venue_category, google_types FROM ml_venues WHERE google_place_id = $1 LIMIT 1',
      [ctx.google_place_id]
    );
    return venueLabel.normalizeCategory(v?.venue_category)
      || venueLabel.categoryFromTypes(v?.google_types)
      || null;
  } catch (err) {
    console.error('[VenueDashboard] category lookup failed, labelling generically:', err.message);
    return null;
  }
}

async function ownerAttributionFor(ctx) {
  return venueLabel.ownerAttribution(await attributionCategory(ctx));
}

// ─── PROMOTIONS ──────────────────────────────────────────────────────────────

router.get('/promotions', async (req, res) => {
  try {
    const venue = await getVenueCtx(req.user.id);
    if (!venue) return res.json({ promotions: [] });

    // A generous cap bounds the worst case without hiding any realistic set.
    const { rows } = await pool.query(
      'SELECT * FROM venue_promotions WHERE venue_user_id = $1 AND owner_deleted_at IS NULL ORDER BY created_at DESC LIMIT 200',
      [req.user.id]
    );
    const promotions = rows.map((p) => ({ ...p, hidden_by_moderation: p.is_hidden === true }));
    res.json({ promotions });
  } catch (err) {
    console.error('Get promotions error:', err);
    res.status(500).json({ error: 'Failed to get promotions' });
  }
});

// Every field is public, so each goes through freeText and is measured after the strip.
router.post('/promotions', [
  freeText(body('title'), 'title').isLength({ min: 1, max: 80 }).withMessage('Title is required (max 80 characters)'),
  freeText(body('description').optional({ nullable: true }), 'description').isLength({ max: 300 }).withMessage('Description is too long (max 300 characters)'),
  freeText(body('timeSlot').optional({ nullable: true }), 'time slot').isLength({ max: 60 }).withMessage('Time slot is too long (max 60 characters)'),
  freeText(body('days').optional({ nullable: true }), 'days').isLength({ max: 60 }).withMessage('Days is too long (max 60 characters)'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    // All four are public. Screened after freeText, which also catches `f<b>u</b>ck`.
    for (const field of ['title', 'description', 'timeSlot', 'days']) {
      if (req.body[field] && rejectIfProfane(res, req.body[field])) return;
    }

    const venue = await getVenueCtx(req.user.id);
    if (!venue) return res.status(404).json({ error: 'No venue profile found' });

    const { title, description, timeSlot, days } = req.body;
    const { rows } = await pool.query(
      `INSERT INTO venue_promotions (venue_user_id, google_place_id, title, description, time_slot, days)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [req.user.id, venue.google_place_id, title, description || null, timeSlot || null, days || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error('Create promotion error:', err);
    res.status(500).json({ error: 'Failed to create promotion' });
  }
});

// nullable, because a null means "leave this one alone".
router.put('/promotions/:id', [
  param('id').isInt({ min: 1, max: INT4_MAX }),
  freeText(body('title').optional({ nullable: true }), 'title').isLength({ min: 1, max: 80 }).withMessage('Title too long (max 80 characters)'),
  freeText(body('description').optional({ nullable: true }), 'description').isLength({ max: 300 }).withMessage('Description is too long (max 300 characters)'),
  freeText(body('timeSlot').optional({ nullable: true }), 'time slot').isLength({ max: 60 }).withMessage('Time slot is too long (max 60 characters)'),
  freeText(body('days').optional({ nullable: true }), 'days').isLength({ max: 60 }).withMessage('Days is too long (max 60 characters)'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    // As public as a new one.
    for (const field of ['title', 'description', 'timeSlot', 'days']) {
      if (req.body[field] && rejectIfProfane(res, req.body[field])) return;
    }

    // One statement, so "not yours" (no row) stays apart from "taken down" (a row the UPDATE
    // skipped), with no gap to race.
    const { title, description, timeSlot, days } = req.body;
    const { rows } = await pool.query(
      `WITH target AS (
         SELECT id, COALESCE(is_hidden, false) AS is_hidden
         FROM venue_promotions WHERE id = $5 AND venue_user_id = $6 AND owner_deleted_at IS NULL
       ),
       upd AS (
         UPDATE venue_promotions SET
           title = COALESCE($1, title),
           description = CASE WHEN $2::text IS NULL THEN description ELSE NULLIF($2::text, '') END,
           time_slot = COALESCE($3, time_slot),
           days = COALESCE($4, days),
           updated_at = NOW()
         WHERE id = $5 AND venue_user_id = $6
           AND EXISTS (SELECT 1 FROM target t WHERE t.is_hidden = false)
         RETURNING *
       )
       SELECT t.is_hidden AS target_hidden, u.*
       FROM target t LEFT JOIN upd u ON true`,
      // Null leaves it, '' clears it.
      [title || null, description ?? null, timeSlot || null, days || null, req.params.id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Promotion not found' });
    const row = rows[0];
    // The missing updated row is the refusal.
    if (row.id == null) {
      return res.status(409).json({
        // Delete and re-create both work on a hidden row today, so that is what it says.
        error: 'This promotion was taken down by moderation and cannot be edited. Delete it and create a new one if you want to run something different.',
        code: 'CONTENT_HIDDEN',
      });
    }
    const { target_hidden: _targetHidden, ...promotion } = row;
    res.json(promotion);
  } catch (err) {
    console.error('Update promotion error:', err);
    res.status(500).json({ error: 'Failed to update promotion' });
  }
});

// One with an open report is retired, not deleted, as in routes/stories.js.
router.delete('/promotions/:id', param('id').isInt({ min: 1, max: INT4_MAX }), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(404).json({ error: 'Promotion not found' });
    const promotionId = parseInt(req.params.id, 10);
    const del = await pool.query(
      `DELETE FROM venue_promotions
        WHERE venue_user_id = $2
          AND (id = $1 OR owner_deleted_at IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1 FROM content_reports r
             WHERE r.content_type = 'venue_promotion'
               AND r.content_id = venue_promotions.id
               AND r.status IN ('open', 'under_review')
          )
        RETURNING id`,
      [promotionId, req.user.id]
    );
    if (del.rows.some((row) => row.id === promotionId)) return res.json({ success: true });

    // So a second delete of a retired row is a 404, as for a deleted one.
    const retired = await pool.query(
      `UPDATE venue_promotions
          SET owner_deleted_at = NOW(), active = false
        WHERE id = $1 AND venue_user_id = $2 AND owner_deleted_at IS NULL
        RETURNING id`,
      [promotionId, req.user.id]
    );
    if (retired.rows.length === 0) return res.status(404).json({ error: 'Promotion not found' });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete promotion error:', err);
    res.status(500).json({ error: 'Failed to delete promotion' });
  }
});

function eventPublicStatus(e, venue, now = new Date()) {
  if (!e) return null;
  if (e.is_hidden === true) return 'hidden';
  const day = dayOfEvent(e, now);
  if (!day) return 'needs_date';
  if (!isUpcoming(day, now)) return 'past';
  if (!venue || e.google_place_id !== venue.google_place_id) return 'other_place';
  if (venue.verified !== true) return 'unverified';
  // Its card keeps one of these from anybody not known to be 21 (GET /public-events).
  return venueEventIsOver21(e) ? 'shown_over21' : 'shown';
}

router.get('/events', async (req, res) => {
  try {
    const venue = await getVenueCtx(req.user.id);
    if (!venue) return res.json({ events: [] });

    // Same unbounded-growth cap as the promotions list above.
    const { rows } = await pool.query(
      'SELECT * FROM venue_events WHERE venue_user_id = $1 AND owner_deleted_at IS NULL ORDER BY created_at DESC LIMIT 200',
      [req.user.id]
    );
    // `public_status` says whether people can see it (eventPublicStatus).
    const now = new Date();
    const events = rows.map((e) => ({ ...e, hidden_by_moderation: e.is_hidden === true, public_status: eventPublicStatus(e, venue, now), next_date: dayOfEvent(e, now) }));
    res.json({ events });
  } catch (err) {
    console.error('Get events error:', err);
    res.status(500).json({ error: 'Failed to get events' });
  }
});

// Titles are shown on the venue card (GET /public-events), so they are screened.
router.post('/events', [
  freeText(body('title'), 'title').isLength({ min: 1, max: 120 }).withMessage('Title is required (max 120 characters)'),
  freeText(body('eventDate').optional({ nullable: true }), 'event date').isLength({ max: 40 }).withMessage('Event date is too long (max 40 characters)'),
  freeText(body('eventTime').optional({ nullable: true }), 'event time').isLength({ max: 40 }).withMessage('Event time is too long (max 40 characters)'),
  scalarOnly(body('capacity').optional({ nullable: true }), 'capacity').isInt({ min: 1, max: INT4_MAX }).withMessage('Capacity must be a whole number of people'),
  body('repeatsWeekly').optional({ nullable: true }).isBoolean({ strict: true }).withMessage('Every week is either on or off'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    // All three are typed by the owner.
    for (const field of ['title', 'eventDate', 'eventTime']) {
      if (req.body[field] && rejectIfProfane(res, req.body[field])) return;
    }
    const { title, eventDate, eventTime, capacity } = req.body;
    const repeatsWeekly = req.body.repeatsWeekly === true;
    // A picker date must be a real day within the next year. Free text from an older app is not
    // judged, except that a weekly event needs a first date.
    const dateProblem = eventDayProblem(eventDate)
      || (repeatsWeekly && !eventDay(eventDate) ? 'Pick its first date on the calendar.' : null);
    if (dateProblem) return res.status(400).json({ error: dateProblem });

    const venue = await getVenueCtx(req.user.id);
    if (!venue) return res.status(404).json({ error: 'No venue profile found' });

    // No capacity given is no capacity.
    const { rows } = await pool.query(
      `INSERT INTO venue_events (venue_user_id, google_place_id, title, event_date, event_time, capacity, repeats_weekly)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [req.user.id, venue.google_place_id, title, eventDate || null, eventTime || null, capacity == null ? null : capacity, repeatsWeekly]
    );
    // So the list can say at once whether people can see it.
    res.status(201).json({ ...rows[0], public_status: eventPublicStatus(rows[0], venue), next_date: dayOfEvent(rows[0]) });
  } catch (err) {
    console.error('Create event error:', err);
    res.status(500).json({ error: 'Failed to create event' });
  }
});

// Screened as on create, or somebody could post a clean event and rename it.
router.put('/events/:id', [
  param('id').isInt({ min: 1, max: INT4_MAX }),
  freeText(body('title').optional({ nullable: true }), 'title').isLength({ min: 1, max: 120 }).withMessage('Title too long (max 120 characters)'),
  freeText(body('eventDate').optional({ nullable: true }), 'event date').isLength({ max: 40 }).withMessage('Event date is too long (max 40 characters)'),
  freeText(body('eventTime').optional({ nullable: true }), 'event time').isLength({ max: 40 }).withMessage('Event time is too long (max 40 characters)'),
  scalarOnly(body('capacity').optional({ nullable: true }), 'capacity').isInt({ min: 1, max: INT4_MAX }).withMessage('Capacity must be a whole number of people'),
  body('repeatsWeekly').optional({ nullable: true }).isBoolean({ strict: true }).withMessage('Every week is either on or off'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    for (const field of ['title', 'eventDate', 'eventTime']) {
      if (req.body[field] && rejectIfProfane(res, req.body[field])) return;
    }
    const dateProblem = eventDayProblem(req.body.eventDate);
    if (dateProblem) return res.status(400).json({ error: dateProblem });

    const { title, eventDate, eventTime, capacity, repeatsWeekly } = req.body;
    // The title cannot be empty. An older app sends no repeatsWeekly, which leaves it alone.
    const sent = (k) => Object.prototype.hasOwnProperty.call(req.body, k);
    const { rows } = await pool.query(
      `WITH target AS (
         SELECT id, COALESCE(is_hidden, false) AS is_hidden
         FROM venue_events WHERE id = $5 AND venue_user_id = $6 AND owner_deleted_at IS NULL
       ),
       upd AS (
         UPDATE venue_events SET
           title = COALESCE($1, title),
           event_date = CASE WHEN $7::boolean THEN $2 ELSE event_date END,
           event_time = CASE WHEN $8::boolean THEN $3 ELSE event_time END,
           capacity = CASE WHEN $9::boolean THEN $4 ELSE capacity END,
           repeats_weekly = COALESCE($10::boolean, repeats_weekly),
           updated_at = NOW()
         WHERE id = $5 AND venue_user_id = $6
           AND EXISTS (SELECT 1 FROM target t WHERE t.is_hidden = false)
         RETURNING *
       )
       SELECT t.is_hidden AS target_hidden, u.*
       FROM target t LEFT JOIN upd u ON true`,
      [title || null, eventDate || null, eventTime || null, capacity == null ? null : capacity, req.params.id, req.user.id,
        sent('eventDate'), sent('eventTime'), sent('capacity'), typeof repeatsWeekly === 'boolean' ? repeatsWeekly : null]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Event not found' });
    const row = rows[0];
    // The missing updated row is the refusal.
    if (row.id == null) {
      return res.status(409).json({
        // Nothing in this codebase emails a content author about a takedown.
        error: 'This event was taken down by moderation and cannot be edited. Delete it and create a new one if you want to run something different.',
        code: 'CONTENT_HIDDEN',
      });
    }
    const { target_hidden: _targetHidden, ...event } = row;
    // A failed read of the venue costs the status line, never the saved edit.
    let venue = null;
    try {
      venue = await getVenueCtx(req.user.id);
    } catch (venueErr) {
      console.error('Event status read failed:', venueErr.message);
    }
    res.json({ ...event, public_status: venue ? eventPublicStatus(event, venue) : null, next_date: dayOfEvent(event) });
  } catch (err) {
    console.error('Update event error:', err);
    res.status(500).json({ error: 'Failed to update event' });
  }
});

router.delete('/events/:id', param('id').isInt({ min: 1, max: INT4_MAX }), async (req, res) => {
  try {
    // So an id that is not a number is a 404, not a 500.
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(404).json({ error: 'Event not found' });
    const eventId = parseInt(req.params.id, 10);
    const del = await pool.query(
      `DELETE FROM venue_events
        WHERE venue_user_id = $2
          AND (id = $1 OR owner_deleted_at IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1 FROM content_reports r
             WHERE r.content_type = 'venue_event'
               AND r.content_id = venue_events.id
               AND r.status IN ('open', 'under_review')
          )
        RETURNING id`,
      [eventId, req.user.id]
    );
    if (del.rows.some((row) => row.id === eventId)) return res.json({ success: true });

    const retired = await pool.query(
      `UPDATE venue_events
          SET owner_deleted_at = NOW()
        WHERE id = $1 AND venue_user_id = $2 AND owner_deleted_at IS NULL
        RETURNING id`,
      [eventId, req.user.id]
    );
    if (retired.rows.length === 0) return res.status(404).json({ error: 'Event not found' });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete event error:', err);
    res.status(500).json({ error: 'Failed to delete event' });
  }
});

// ─── INCOMING FLOCKS ─────────────────────────────────────────────────────────

// The end of the check-in window (routes/checkin.js), so a group stays listed while it is in the
// building.
const {
  INCOMING_PAST_HOURS, INCOMING_AHEAD_HOURS, listIncomingFlocks, partyOf,
} = require('../services/incomingFlocks');

// Coming to this venue, or still deciding with it in the running. Free on every plan; only
// verification gates it.
router.get('/incoming-flocks', async (req, res) => {
  try {
    const venue = await getVenueCtx(req.user.id);
    if (!venue || !venue.google_place_id) return res.json({ flocks: [] });
    if (!venue.verified) return res.json({ flocks: [], unverified: true });

    const rows = await listIncomingFlocks(venue.google_place_id);

    res.json({
      // The heading the venue reads, built here rather than selected.
      flocks: rows.map((f) => {
        const n = partyOf(f);
        return { ...f, title: n > 0 ? `Party of ${n}` : 'A group' };
      }),
      // So "no group is coming" can be told from "only looks this far ahead".
      window: { pastHours: INCOMING_PAST_HOURS, aheadHours: INCOMING_AHEAD_HOURS },
      unattributed: await countUnattributedVotes(venue),
    });
  } catch (err) {
    console.error('Get incoming flocks error:', err);
    res.status(500).json({ error: 'Failed to get incoming flocks' });
  }
});

// venue_votes.venue_id is nullable: a client re-sends its pick without one, so some votes carry
// only a name and the feed above cannot see them.
async function countUnattributedVotes(venue) {
  const unknown = { count: null, basis: 'venue_name_only', reason: 'lookup_failed' };
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(DISTINCT f.id)::int AS n
       FROM venue_votes vv
       JOIN flocks f ON f.id = vv.flock_id
       JOIN venue_profiles vp ON vp.id = $1
       WHERE vv.venue_id IS NULL
         AND vp.business_name IS NOT NULL
         AND LOWER(BTRIM(vv.venue_name)) = LOWER(BTRIM(vp.business_name))
         AND (f.status IS NULL OR f.status IN ('planning', 'confirmed'))
         AND f.event_time IS NOT NULL
         AND f.event_time > (NOW() AT TIME ZONE 'UTC') - INTERVAL '12 hours'
         AND f.event_time < (NOW() AT TIME ZONE 'UTC') + INTERVAL '7 days'`,
      [venue.id]
    );
    const n = rows && rows[0] ? Number(rows[0].n) : NaN;
    if (!Number.isInteger(n)) return unknown;
    return {
      count: n,
      // What the number IS, so nobody reads it as "flocks coming here".
      basis: 'venue_name_only',
      reason: 'no_place_id',
    };
  } catch (err) {
    console.error('Unattributed vote count failed:', err.message);
    return unknown;
  }
}

// ─── REVIEWS ─────────────────────────────────────────────────────────────────

// Reviews are unbounded user-generated rows.
const REVIEW_PAGE_DEFAULT = 50;
const REVIEW_PAGE_MAX = 100;
function reviewPageSize(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 1) return REVIEW_PAGE_DEFAULT;
  return Math.min(n, REVIEW_PAGE_MAX);
}

// Rows written in one statement, a bulk import or the seed, share a millisecond.
const REVIEW_CURSOR_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
function reviewCursor(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const comma = raw.lastIndexOf(',');
  if (comma < 1) return null;
  const at = raw.slice(0, comma);
  const id = parseInt(raw.slice(comma + 1), 10);
  if (!REVIEW_CURSOR_AT_RE.test(at) || Number.isNaN(new Date(at).getTime())) return null;
  if (!Number.isInteger(id) || id < 1) return null;
  return { at, id };
}
// Taken off every row before the response.
const REVIEW_CURSOR_AT = `to_char(vr.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor`;
function reviewPage(page, limit) {
  const hasMore = page.length > limit;
  const kept = hasMore ? page.slice(0, limit) : page;
  const last = kept[kept.length - 1];
  const at = last && (last.created_at_cursor || new Date(last.created_at).toISOString());
  return {
    rows: kept.map(({ created_at_cursor: _cursor, ...row }) => row),
    hasMore,
    nextBefore: hasMore && last ? `${at},${last.id}` : null,
  };
}

// An owner's own review never counts. A constant that correlates on vr, so every query using it
// aliases venue_reviews as vr.
const { hideDemoReviews } = require('../utils/demoAccounts');
const { prepared } = require('../db/prepared');
const crypto = require('crypto');

const NOT_OWNER_OF_THE_PLACE = `AND NOT EXISTS (
           SELECT 1 FROM venue_profiles vpo
           WHERE vpo.user_id = vr.user_id
             AND vpo.google_place_id = vr.google_place_id
         )`;

// Whose reply it is (migration 083).
const REPLY_BY_CURRENT_OWNER = `EXISTS (
                SELECT 1 FROM venue_profiles vp
                JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
                WHERE vp.google_place_id = vr.google_place_id AND vp.verified = true
                  AND vp.user_id = vr.venue_reply_user_id
              )`;

// The owner's half of the same rule, applied to each row of GET /reviews.
function ownReplyOnly(row, venue, userId) {
  const { venue_reply_user_id: author, ...rest } = row;
  if (venue && venue.verified === true && author != null && Number(author) === Number(userId)) return rest;
  return { ...rest, venue_reply: null, venue_replied_at: null, reply_needs_review: false, reply_hidden_by_moderation: false };
}

router.get('/reviews', async (req, res) => {
  try {
    const venue = await getVenueCtx(req.user.id);
    if (!venue || !venue.google_place_id) return res.json({ reviews: [], stats: null });

    const limit = reviewPageSize(req.query.limit);

    // Aggregates in SQL over the full set.
    const statsResult = await pool.query(
      // The same JOIN as the list below, so both count the same rows.
      `SELECT COUNT(*)::int AS total,
              AVG(vr.rating)::float AS average,
              COUNT(*) FILTER (WHERE vr.rating = 1)::int AS r1,
              COUNT(*) FILTER (WHERE vr.rating = 2)::int AS r2,
              COUNT(*) FILTER (WHERE vr.rating = 3)::int AS r3,
              COUNT(*) FILTER (WHERE vr.rating = 4)::int AS r4,
              COUNT(*) FILTER (WHERE vr.rating = 5)::int AS r5
       FROM venue_reviews vr
       JOIN users u ON u.id = vr.user_id AND u.is_banned IS NOT TRUE
       WHERE vr.google_place_id = $1
         AND COALESCE(vr.is_hidden, false) = false
         ${NOT_OWNER_OF_THE_PLACE}
         ${hideDemoReviews(req.user.id)}`,
      [venue.google_place_id]
    );
    const s = statsResult.rows[0] || {};
    const total = s.total || 0;

    const cursor = reviewCursor(req.query.before);
    const listParams = cursor
      ? [venue.google_place_id, cursor.at, cursor.id, limit + 1]
      : [venue.google_place_id, limit + 1];
    const { rows: page } = await pool.query(
      // The same visibility rule as the stats above.
      `SELECT vr.id, vr.rating, vr.text, vr.venue_reply, vr.venue_replied_at,
              vr.created_at, vr.user_id, vr.venue_reply_user_id, u.name,
              (vr.venue_reply IS NOT NULL AND vr.venue_replied_at IS NULL) AS reply_needs_review,
              -- A reply moderation took down (migration 114) is still the owner's to read, flagged,
              -- so the dashboard can say why it is gone.
              vr.venue_reply_hidden AS reply_hidden_by_moderation,
              ${REVIEW_CURSOR_AT}
       FROM venue_reviews vr
       JOIN users u ON u.id = vr.user_id AND u.is_banned IS NOT TRUE
       WHERE vr.google_place_id = $1
         AND COALESCE(vr.is_hidden, false) = false
         ${NOT_OWNER_OF_THE_PLACE}
         ${hideDemoReviews(req.user.id)}
         ${cursor ? 'AND (vr.created_at, vr.id) < ($2::timestamptz, $3::int)' : ''}
       ORDER BY vr.created_at DESC, vr.id DESC
       LIMIT ${cursor ? '$4' : '$2'}`,
      listParams
    );
    const { rows, hasMore, nextBefore } = reviewPage(page, limit);

    res.json({
      reviews: rows.map((row) => ownReplyOnly(row, venue, req.user.id)),
      stats: {
        average: total > 0 ? parseFloat(Number(s.average).toFixed(1)) : 0,
        total,
        distribution: [s.r1 || 0, s.r2 || 0, s.r3 || 0, s.r4 || 0, s.r5 || 0],
      },
      // `total` is the real count; the list is a page.
      hasMore,
      nextBefore,
    });
  } catch (err) {
    console.error('Get reviews error:', err);
    res.status(500).json({ error: 'Failed to get reviews' });
  }
});

// Shown on the public card with the verified badge.
router.post('/reviews/:id/reply', [
  param('id').isInt({ min: 1, max: INT4_MAX }),
  freeText(body('reply'), 'reply').isLength({ min: 1, max: 1000 }).withMessage('Reply is required (max 1000 characters)'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;

    // Or an unverified claim could write a reply that later carries the real owner's badge.
    const venue = await getVenueCtx(req.user.id);
    if (!venue) return res.status(403).json({ error: 'Not a venue owner' });
    if (!venue.verified) return res.status(403).json({ error: 'You can reply to reviews once your venue is verified.' });
    if (rejectIfProfane(res, req.body.reply)) return;

    const { rows } = await pool.query(
      `UPDATE venue_reviews vr SET venue_reply = $1, venue_replied_at = NOW(), venue_reply_user_id = $4, venue_reply_hidden = false
       WHERE vr.id = $2 AND vr.google_place_id = $3
         AND COALESCE(vr.is_hidden, false) = false
         AND NOT EXISTS (SELECT 1 FROM users bu WHERE bu.id = vr.user_id AND bu.is_banned IS TRUE)
         ${NOT_OWNER_OF_THE_PLACE}
         ${hideDemoReviews(req.user.id)}
       RETURNING *`,
      [req.body.reply, req.params.id, venue.google_place_id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Review not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error('Reply to review error:', err);
    res.status(500).json({ error: 'Failed to reply to review' });
  }
});

// ─── PUBLIC: User submits a review (no venue-owner auth needed) ──────────────

// requireVerified is for the NFC branch: a tag's URL never changes, so a leaked one would let any
// unconfirmed account post.
router.post('/submit-review', requireVerified, [
  // Stored, and the public card groups by it, so it must be a place id a flock could name.
  scalarOnly(body('googlePlaceId'), 'place id').trim().isLength({ min: 1, max: 200 }).withMessage('Place ID is required').bail()
    .custom(isPlaceIdShaped).withMessage('Place ID is not a valid place id'),
  scalarOnly(body('rating'), 'rating').isInt({ min: 1, max: 5 }).withMessage('Rating 1-5 required'),
  freeText(body('text').optional({ nullable: true }), 'review').isLength({ max: 1000 }).withMessage('Review is too long (max 1000 characters)'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;

    const { googlePlaceId, rating, text } = req.body;
    // Reviews are UGC — same text screen as every other user-writable field.
    if (text && rejectIfProfane(res, text)) return;

    // The rule in routes/feedback.js VERIFIED_PRESENCE_SQL, compared by presenceParity.test.js.
    // Both signals count for 30 days here, because reviews come the next morning.
    const presence = await pool.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM venue_checkins
           WHERE user_id = $1
             AND venue_place_id = $2
             AND checkin_source = 'nfc'
             AND created_at > NOW() - INTERVAL '30 days'
         )
         OR EXISTS (
           SELECT 1
           FROM flock_members fm
           JOIN flocks f ON f.id = fm.flock_id
           WHERE fm.user_id = $1
             AND fm.status = 'accepted'
             AND f.venue_id = $2
             AND f.status IS DISTINCT FROM 'cancelled'
             AND f.event_time BETWEEN (NOW() AT TIME ZONE 'UTC') - INTERVAL '30 days'
                                  AND (NOW() AT TIME ZONE 'UTC') + INTERVAL '12 hours'
             AND (
               SELECT COUNT(*) FROM flock_members m
               WHERE m.flock_id = f.id AND m.status = 'accepted'
             ) >= 2
         )
         -- The same POST edits an existing review. Presence is proved when it is first written, so
         -- an author can still correct their own words later.
         OR EXISTS (
           SELECT 1 FROM venue_reviews
           WHERE user_id = $1 AND google_place_id = $2
         ) AS visited,
         -- Whether the reviewer owns the place, in the same statement and on the same two inputs,
         -- so neither half can be asked without the other. The JavaScript below asks this first,
         -- because an owner can always have been at their own venue. venue_profiles.user_id is
         -- UNIQUE, so this is one index probe.
         EXISTS (
           SELECT 1 FROM venue_profiles
           WHERE user_id = $1 AND google_place_id = $2
         ) AS owns_venue`,
      [req.user.id, googlePlaceId]
    );
    // Any claim on this place refuses, verified or not: it still says this account is the business.
    if (presence.rows[0]?.owns_venue === true) {
      return res.status(403).json({
        error: 'You cannot review a venue you have claimed as its owner.',
        code: 'OWNER_CANNOT_REVIEW',
      });
    }
    if (presence.rows[0]?.visited !== true) {
      return res.status(403).json({
        error: 'You can review a venue after you have been there with a flock.',
        code: 'VISIT_REQUIRED',
      });
    }

    // Retired, not deleted, and that is the whole change here.
    const { rows } = await pool.query(
      `INSERT INTO venue_reviews (google_place_id, user_id, rating, text)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (google_place_id, user_id) DO UPDATE SET
         rating = EXCLUDED.rating,
         text = EXCLUDED.text,
         venue_replied_at = CASE
           WHEN EXCLUDED.rating IS DISTINCT FROM venue_reviews.rating
             OR EXCLUDED.text IS DISTINCT FROM venue_reviews.text
           THEN NULL ELSE venue_reviews.venue_replied_at END
       RETURNING *`,
      [googlePlaceId, req.user.id, rating, text || null]
    );
    const saved = rows[0];
    if (saved) {
      if (saved.venue_replied_at === null || saved.venue_reply_hidden === true) {
        saved.venue_reply = null;
        saved.venue_replied_at = null;
      }
      delete saved.venue_reply_hidden;
      delete saved.venue_reply_user_id;
    }
    res.status(201).json(saved);
  } catch (err) {
    console.error('Submit review error:', err);
    res.status(500).json({ error: 'Failed to submit review' });
  }
});

// Every real venue comes through a flock, which checks the same shape.
const placeIdParam = param('placeId').isString().isLength({ min: 1, max: 255 })
  .withMessage('placeId required').bail()
  .custom(isPlaceIdShaped).withMessage('placeId is not a valid place id');

router.get('/public-reviews/:placeId', placeIdParam, async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;

    const limit = reviewPageSize(req.query.limit);

    // The same visibility rules as the list below.
    const demoClause = hideDemoReviews(req.user.id);
    const statsRead = pool.query(
      prepared(`public-reviews-stats-${crypto.createHash('sha1').update(demoClause).digest('hex').slice(0, 12)}`,
      `SELECT COUNT(*)::int AS total, AVG(vr.rating)::float AS average
       FROM venue_reviews vr
       JOIN users u ON u.id = vr.user_id AND u.is_banned IS NOT TRUE
       WHERE vr.google_place_id = $1
         AND COALESCE(vr.is_hidden, false) = false
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = vr.user_id)
              OR (b.blocker_id = vr.user_id AND b.blocked_id = $2)
         )
         ${NOT_OWNER_OF_THE_PLACE}
         ${hideDemoReviews(req.user.id)}`),
      [req.params.placeId, req.user.id]
    );

    // Whoever claimed the place wrote it, so it is public only once that claim is verified.
    const cursor = reviewCursor(req.query.before);
    const listParams = cursor
      ? [req.params.placeId, req.user.id, cursor.at, cursor.id, limit + 1]
      : [req.params.placeId, req.user.id, limit + 1];
    const pageRead = pool.query(
      `SELECT vr.id, vr.rating, vr.text,
              -- A reply is not shown when its owner is banned, no longer holds the place, or
              -- moderation took it down (migration 114).
              CASE WHEN vr.venue_replied_at IS NOT NULL AND ${REPLY_BY_CURRENT_OWNER} AND vr.venue_reply_hidden = false
                THEN vr.venue_reply ELSE NULL END AS venue_reply,
              CASE WHEN ${REPLY_BY_CURRENT_OWNER} AND vr.venue_reply_hidden = false
                THEN vr.venue_replied_at ELSE NULL END AS venue_replied_at,
              -- No avatar: the card draws an initial. vr.user_id stays, because the report control
              -- on each row is addressed to it.
              vr.created_at, vr.user_id, u.name,
              ${REVIEW_CURSOR_AT}
       FROM venue_reviews vr
       JOIN users u ON u.id = vr.user_id AND u.is_banned IS NOT TRUE
       WHERE vr.google_place_id = $1
         AND COALESCE(vr.is_hidden, false) = false
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $2 AND b.blocked_id = vr.user_id)
              OR (b.blocker_id = vr.user_id AND b.blocked_id = $2)
         )
         ${NOT_OWNER_OF_THE_PLACE}
         ${hideDemoReviews(req.user.id)}
         ${cursor ? 'AND (vr.created_at, vr.id) < ($3::timestamptz, $4::int)' : ''}
       -- A LIMIT over a tie is a page that can drop a row and show another
       -- twice. id DESC breaks it deterministically, and it is the write order.
       ORDER BY vr.created_at DESC, vr.id DESC
       LIMIT ${cursor ? '$5' : '$3'}`,
      listParams
    );
    const [statsResult, { rows: page }] = await Promise.all([statsRead, pageRead]);
    const total = statsResult.rows[0]?.total || 0;
    const average = total > 0 ? parseFloat(Number(statsResult.rows[0].average).toFixed(1)) : 0;
    const { rows, hasMore, nextBefore } = reviewPage(page, limit);

    res.json({ reviews: rows, average, total, hasMore, nextBefore });
  } catch (err) {
    console.error('Get public reviews error:', err);
    res.status(500).json({ error: 'Failed to get reviews' });
  }
});

// The owner's own views do not count; the UPDATE says so, so it holds for the whole batch.
const VIEW_DEDUPE_MS = 30 * 60 * 1000;
const VIEW_DEDUPE_MAX = 20000;
// `${userId}:${promotionId}` -> last counted at.
const recentPromotionViews = new Map();

function claimPromotionViews(userId, ids) {
  const now = Date.now();
  const countable = [];
  for (const id of ids) {
    const key = `${userId}:${id}`;
    const seen = recentPromotionViews.get(key);
    if (seen !== undefined && now - seen < VIEW_DEDUPE_MS) continue;
    recentPromotionViews.delete(key);
    recentPromotionViews.set(key, now);
    countable.push(id);
  }
  if (recentPromotionViews.size > VIEW_DEDUPE_MAX) {
    for (const [k, ts] of recentPromotionViews) {
      if (now - ts >= VIEW_DEDUPE_MS) recentPromotionViews.delete(k);
    }
    while (recentPromotionViews.size > VIEW_DEDUPE_MAX) {
      recentPromotionViews.delete(recentPromotionViews.keys().next().value);
    }
  }
  return countable;
}

router.get('/public-promotions/:placeId', placeIdParam, async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;

    const deals = await activeDealsForVenues([req.params.placeId], { userId: req.user.id });
    const served = deals.get(req.params.placeId) || [];
    // Count the view — see the two rules above claimPromotionViews.
    if (served.length > 0) {
      const countable = claimPromotionViews(req.user.id, served.map((r) => r.id));
      if (countable.length > 0) {
        try {
          await pool.query(
            'UPDATE venue_promotions SET views = views + 1 WHERE id = ANY($1) AND venue_user_id <> $2',
            [countable, req.user.id]
          );
        } catch (viewErr) {
          console.error('Promotion view count failed:', viewErr.message);
        }
      }
    }
    res.json({ promotions: served });
  } catch (err) {
    console.error('Get public promotions error:', err);
    res.status(500).json({ error: 'Failed to get promotions' });
  }
});

// For the card's "Happening here". A drinks event shows only to somebody known to be 21
// (utils/over21.js).
router.get('/public-events/:placeId', placeIdParam, async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;

    let served = await upcomingVenueEvents(req.params.placeId, { viewerId: req.user.id });
    if (served.length === 0) served = await listedNightsFor(req.params.placeId);
    // The birthday is read only when a drinks event is in the set.
    if (served.some(venueEventIsOver21) && !(await viewerKnownOver21(pool, req.user.id))) {
      served = served.filter((e) => !venueEventIsOver21(e));
    }
    res.json({ events: served });
  } catch (err) {
    console.error('Get public events error:', err);
    res.status(500).json({ error: 'Failed to get events' });
  }
});

// Venue intelligence Real, model-powered analytics for the venue owner.

const { getWeather } = require('../services/weatherService');
const mlPredictor = require('../services/mlPredictor');
// The same nights Roost's week uses.
const advisorFacts = require('../services/advisorFacts');
// A forecast strip's hour label ("1 AM") as an hour of the day, or null.
function hourOfLabel(label) {
  const m = /^(\d{1,2})\s*(AM|PM)$/i.exec(String(label === null || label === undefined ? '' : label).trim());
  if (!m) return null;
  return (Number(m[1]) % 12) + (m[2].toUpperCase() === 'PM' ? 12 : 0);
}
// Scored on the venue's wall clock, not the server's.
const crowdEngine = require('../services/crowdEngine');
const { placeTimeZone } = require('../utils/venueZone');
// The shared paid-call budget.
const {
  allowPlacesSearch, placesRetryAfter, PER_USER_HOURLY,
} = require('../utils/placesBudget');
const { recordPlacesResult } = require('../utils/placesHealth');
const { waitPhrase, refusalBody } = require('../utils/retryAfter');
const { priceLevelToNum } = require('../utils/priceLevel');
const GOOGLE_KEY = process.env.GOOGLE_PLACES_API_KEY;
// Says which limit was reached and when it ends.
function budgetRefusal(res, userId) {
  const { leg, ms } = placesRetryAfter(userId);
  if (leg === 'global-day') {
    return res.status(429).json(refusalBody(res, ms,
      `Flock has reached its shared Google Places limit for the day. Your dashboard numbers come back ${waitPhrase(ms)}. Nothing on your account caused this.`));
  }
  if (leg === 'identity') {
    return res.status(429).json({ error: 'Sign in again to load your venue numbers.' });
  }
  return res.status(429).json(refusalBody(res, ms,
    `This account has looked up ${PER_USER_HOURLY} venues in the last hour, which is the limit. Your numbers come back ${waitPhrase(ms)}.`));
}

// 60-min cache: Google calls cost money and forecasts don't move fast.
const intelCache = new Map();
const INTEL_TTL = 60 * 60 * 1000;
const INTEL_MAX = 500;
const cacheGet = (k) => {
  const hit = intelCache.get(k);
  if (hit && Date.now() - hit.ts < INTEL_TTL) return hit.data;
  intelCache.delete(k);
  return null;
};
// `clock` and `spot` are the venue's time zone and position as its lookup gave them (dayTurned,
// cachedPosition).
const cacheSet = (k, data, clock = null, spot = null) => {
  intelCache.set(k, { ts: Date.now(), data, ...(clock ? { clock } : {}), ...(spot ? { spot } : {}) });
  if (intelCache.size > INTEL_MAX) {
    const now = Date.now();
    for (const [key, v] of intelCache) {
      if (now - v.ts > INTEL_TTL) intelCache.delete(key);
    }
    while (intelCache.size > INTEL_MAX) intelCache.delete(intelCache.keys().next().value);
  }
};

// The server's hour: the venue's clock comes from the paid lookup this cache exists to avoid.
const cacheClock = () => {
  const d = new Date();
  return `${d.getHours()}:${d.getDay()}`;
};
const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// The venue's midnight has passed since this forecast was built.
function dayTurned(k) {
  const hit = intelCache.get(k);
  if (!hit || !hit.clock || !hit.data || !hit.data.today) return false;
  const local = crowdEngine.venueLocalNow(hit.clock.utcOffsetMinutes, new Date(), hit.clock.timeZone);
  return Boolean(local) && SHORT_WEEKDAYS[local.day] !== hit.data.today.weekday;
}

// Never a lookup. For a venue outside the corpus (services/advisorFacts.js).
function cachedTimeZone(placeId) {
  if (typeof placeId !== 'string' || !placeId) return null;
  const prefix = `intel:${placeId}:`;
  for (const [k, hit] of intelCache) {
    if (k.startsWith(prefix) && hit && hit.clock && typeof hit.clock.timeZone === 'string' && hit.clock.timeZone) {
      return hit.clock.timeZone;
    }
  }
  return null;
}

// Never a lookup. For a venue outside the corpus (services/advisorFacts.js).
function cachedPosition(placeId) {
  if (typeof placeId !== 'string' || !placeId) return null;
  const prefix = `intel:${placeId}:`;
  for (const [k, hit] of intelCache) {
    if (k.startsWith(prefix) && hit && hit.spot) return hit.spot;
  }
  return null;
}

// So the route answers 429 rather than saying Google was unreachable.
const BUDGET_EXCEEDED = Symbol('places_budget_exceeded');

async function fetchVenueBasics(placeId, userId) {
  if (!GOOGLE_KEY) return null;
  // Charge the shared budget before every paid upstream call.
  if (!allowPlacesSearch(userId)) return BUDGET_EXCEEDED;
  // Encoded: a `/../` or `?` in the id would point the call, and our key, somewhere else.
  const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
    headers: {
      'X-Goog-Api-Key': GOOGLE_KEY,
      // Dropping it reverts both to the server clock — mirrors the crowd.js field mask.
      'X-Goog-FieldMask': 'id,displayName,rating,userRatingCount,priceLevel,types,primaryType,location,currentOpeningHours,utcOffsetMinutes,timeZone',
    },
    signal: upstreamSignal('places'), // see utils/upstream.js
  });
  const p = await r.json();
  if (p.error) return null;
  return {
    place_id: p.id,
    name: p.displayName?.text || '',
    rating: p.rating || null,
    user_ratings_total: p.userRatingCount || 0,
    price_level: priceLevelToNum(p.priceLevel),
    types: p.types || [],
    // 'cafe', 'brewery', or null when the listing has none.
    primary_type: typeof p.primaryType === 'string' && p.primaryType ? p.primaryType : null,
    location: p.location || null,
    isOpen: p.currentOpeningHours?.openNow ?? null,
    // One list of windows per weekday, or null when none are listed.
    hoursByDay: crowdEngine.buildHoursByDay(p.currentOpeningHours?.periods),
    // Google omits it for some places.
    utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
    // The venue's IANA zone, or null; preferred over the offset wherever set.
    timeZone: placeTimeZone(p),
  };
}

// One definition, shared with routes/advisor.js (utils/verificationCopy.js).
const { unverifiedReason, liveNumberRefusal } = require('../utils/verificationCopy');

// Called through venueIntelligence, which checks the venue and shares a build under way.
async function buildIntelligence(placeId, userId, clockKey) {
  const venue = await fetchVenueBasics(placeId, userId);
  if (venue === BUDGET_EXCEEDED) return BUDGET_EXCEEDED;
  if (!venue) return null;

  const lat = venue.location?.latitude;
  const lng = venue.location?.longitude;
  const weather = (lat && lng) ? await getWeather(lat, lng).catch(() => null) : null;

  const now = new Date();
  // The venue's wall clock and weekday, as in routes/crowd.js. The server's clock when Google gives
  // no offset.
  const venueClock = crowdEngine.venueLocalNow(venue.utcOffsetMinutes, now, venue.timeZone);
  const localHour = venueClock ? venueClock.hour : now.getHours();
  const localDay = venueClock ? venueClock.day : now.getDay();
  const venueBase = new Date(now);
  venueBase.setDate(venueBase.getDate() + crowdEngine.weekdayOffset(venueBase.getDay(), localDay));
  const scoreTime = new Date(venueBase);
  scoreTime.setHours(localHour, 0, 0, 0);

  // Together: neither reads the other, and the forecast is eighteen predictions.
  const [scored, todayHourly] = await Promise.all([
    mlPredictor.predictBusyness(venue, weather, scoreTime),
    // Full day today, 6 AM start.
    mlPredictor.predictHourlyForecast(venue, weather, 6, 18, venueBase),
  ]);
  const current = await mlPredictor.agreeWithStrip(scored, todayHourly, venue, weather, scoreTime);

  // Six separate dates, so running them together buys no extra event lookups.
  const days = [];
  for (let d = 1; d <= 6; d++) {
    const day = new Date(venueBase);
    day.setDate(day.getDate() + d);
    day.setHours(17, 0, 0, 0);
    days.push(day);
  }
  // Each evening is scanned to the end of its own night and keeps its own day's name.
  let nightTail = () => [];
  try {
    const rows = await mlPredictor.venueCurveRows(venue.place_id || placeId, userId);
    const openByDay = advisorFacts.openHoursByDay((rows || []).map((r) => ({
      day: Number(r.day_of_week), hour: Number(r.hour), baseline: Number(r.baseline),
    })));
    nightTail = (weekday) => advisorFacts.nightTailHours(openByDay, (weekday + 1) % 7);
  } catch { /* the evening alone */ }
  // Its listed hours, else the window for its kind (dayScanHours).
  const fit = { listed: listedOpenHours(venue.hoursByDay), kind: weekAheadKind(venue), curveTail: nightTail };
  const scans = days.map((day) => dayScanHours(day.getDay(), fit));
  const runs = await Promise.all(days.map((day, i) => {
    // A day the listing has the venue closed is not forecast at all.
    if (!scans[i].length) return [];
    const { start, count } = scanRun(scans[i]);
    return mlPredictor.predictHourlyForecast(venue, weather, start, count, day);
  }));
  // Over `days`, so the week stays in date order.
  const week = days.map((day, i) => {
    const date = day.toISOString().slice(0, 10);
    const weekday = day.toLocaleDateString('en-US', { weekday: 'short' });
    // Closed all day by the venue's own listed hours: no peak to draw.
    if (!scans[i].length) return { date, weekday, peakScore: null, peakHour: null, method: null, closed: true };
    const read = scanEntries(runs[i], scans[i]);
    // Read at the hour just named, so the pair describes one hour.
    const peak = peakOf(read);
    return {
      date,
      weekday,
      peakScore: peak ? (peak.bar.score ?? null) : null,
      peakHour: peak ? (peak.bar.hour ?? null) : null,
      // 'ml', or a rule_engine* prior for a venue with no curve of its own.
      method: peak ? (peak.bar.predictionMethod || null) : null,
      // The tile says "at 1 AM that night", never the next day's.
      ...(peak && peak.next ? { afterMidnight: true } : {}),
    };
  });
  // Roost's same-day answer reads this too (advisorFacts.buildTodayProjection).
  const todayScan = dayScanHours(localDay, fit);
  const todayAt = new Date(venueBase);
  todayAt.setHours(17, 0, 0, 0);
  const todayBase = { date: todayAt.toISOString().slice(0, 10), weekday: todayAt.toLocaleDateString('en-US', { weekday: 'short' }) };
  let today = { ...todayBase, peakScore: null, peakHour: null, method: null, closed: true };
  if (todayScan.length) {
    const own = todayScan.filter((x) => !x.next);
    const peak = peakOf(scanEntries(todayHourly, own));
    today = {
      ...todayBase,
      peakScore: peak ? (peak.bar.score ?? null) : null,
      peakHour: peak ? (peak.bar.hour ?? null) : null,
      method: peak ? (peak.bar.predictionMethod || null) : null,
      // 'evening' or 'day': which word the tile uses, "Tonight's" or "Today's".
      window: scanWindow(own.length ? own : todayScan),
    };
  }
  // At 1 AM on Sunday a bar open until 2 on Saturdays is open, though Sunday may be listed as shut.
  if (fit.listed && advisorFacts.nightTailHours(fit.listed, localDay).includes(localHour)) {
    today = { ...today, nightInProgress: true };
  }
  // Midnight to 5 AM at the venue, when "tomorrow" may mean the coming daytime (shutDayAnswer in
  // routes/advisor.js).
  if (localHour < 5) today = { ...today, smallHours: true };
  // 'evening' only when every day ahead is read on evening hours.
  const scanned = scans.filter((s) => s.length);
  const peakWindow = scanned.length
    ? (scanned.every((s) => scanWindow(s) === 'evening') ? 'evening' : 'day')
    : (fit.kind === 'day' ? 'day' : 'evening');

  const result = {
    available: true,
    venue: { name: venue.name, placeId: venue.place_id },
    now: { score: current.score, label: current.label, method: current.predictionMethod || (current.dataSourcesUsed?.includes('ml_model') ? 'ml' : 'rule_engine') },
    // A client given baselineScore could rank the hours its own way.
    todayHourly: todayHourly.map(({ baselineScore, ...bar }) => bar),
    week,
    // Today's peak on today's hours, for "Tonight's Peak" (or "Today's").
    today,
    peakWindow,
    // Roost answers from these only for 'hours' and 'kind' (advisorFacts.projectionFacts).
    scanFrom: fit.listed ? 'hours' : (fit.kind ? 'kind' : 'default'),
    // Printed under the strip as "Flock crowd model v...".
    model: current.modelVersion ? String(current.modelVersion).split('+')[0] : null,
    // Which arithmetic made the number when a serving switch changed it.
    ...(crowdEngine.describePublishedArithmetic(current)
      ? { numberSource: crowdEngine.describePublishedArithmetic(current) }
      : {}),
    generatedAt: new Date().toISOString(),
  };
  const spot = Number.isFinite(lat) && Number.isFinite(lng) ? { latitude: lat, longitude: lng } : null;
  cacheSet(`intel:${placeId}:${clockKey}`, result, { utcOffsetMinutes: venue.utcOffsetMinutes, timeZone: venue.timeZone }, spot);
  return result;
}

// `ctx` is the venue_profiles row. BUDGET_EXCEEDED, or null when the venue is not linked and
// verified or could not be read.
async function venueIntelligence(ctx, userId) {
  // Before the cache, which is keyed by place id: an unverified claimant must not get the owner's
  // forecast.
  if (!ctx?.google_place_id || !ctx.verified) return null;
  const placeId = ctx.google_place_id;
  // `now` below is an hour's score, so the hour is in the key.
  const clockKey = cacheClock();
  const cached = cacheGet(`intel:${placeId}:${clockKey}`);
  // Built before the venue's midnight, so it is yesterday's.
  if (cached && !dayTurned(`intel:${placeId}:${clockKey}`)) return cached;
  // Shares a build already under way.
  const key = `intel:${placeId}:${clockKey}`;
  const building = buildIntelligence(placeId, userId, clockKey);
  cacheSet(key, building);
  let result;
  try {
    result = await building;
  } catch (err) {
    intelCache.delete(key);
    throw err;
  }
  // A failed lookup is asked again next time.
  if (!result || result === BUDGET_EXCEEDED) intelCache.delete(key);
  return result;
}

router.get('/intelligence', requirePro, async (req, res) => {
  try {
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      // Nothing on the venue side sets google_place_id after onboarding.
      return res.json({ available: false, reason: 'No Google listing is linked to this venue yet, so forecasts are off. Write to social@flockcorp.com to link one.' });
    }
    if (!ctx.verified) return res.json({ available: false, unverified: true, reason: unverifiedReason(ctx) });

    const result = await venueIntelligence(ctx, req.user.id);
    if (result === BUDGET_EXCEEDED) return budgetRefusal(res, req.user.id);
    // Only this one is worth a retry button.
    if (!result) return res.json({ available: false, code: 'lookup_failed', reason: 'Could not reach your Google listing right now' });
    res.json(result);
  } catch (err) {
    console.error('Venue intelligence error:', err);
    res.status(500).json({ error: 'Failed to build venue intelligence' });
  }
});

const STRIP_NIGHTLIFE_TYPES = ['bar', 'night_club', 'restaurant'];
// On nearly every listing, and searchNearby does not take them as a filter.
const GENERIC_PLACE_TYPES = new Set([
  'establishment', 'point_of_interest', 'food', 'store', 'health', 'finance',
  'place_of_worship', 'general_contractor', 'political', 'geocode', 'premise',
  'subpremise', 'landmark', 'natural_feature', 'plus_code', 'street_address',
  'street_number', 'route', 'intersection', 'neighborhood', 'locality',
  'sublocality', 'postal_code', 'postal_town', 'country', 'continent',
  'archipelago', 'colloquial_area', 'town_square', 'floor', 'room', 'post_box',
]);
function stripComparisonTypes(venue) {
  const types = Array.isArray(venue?.types) ? venue.types : [];
  const nightlife = STRIP_NIGHTLIFE_TYPES.filter((t) => types.includes(t));
  if (nightlife.length) return nightlife;
  if (typeof venue?.primary_type === 'string' && venue.primary_type) return [venue.primary_type];
  const own = types.find((t) => typeof t === 'string' && t && !GENERIC_PLACE_TYPES.has(t)
    && !/^(administrative_area_level_|sublocality_level_|postal_code_)/.test(t));
  return own ? [own] : null;
}

// The hours the strip reads its peaks from, which follow the comparison.
const STRIP_PEAK_WINDOWS = Object.freeze({
  evening: Object.freeze({ startHour: 17, count: 7 }),
  day: Object.freeze({ startHour: 0, count: 24 }),
});
function stripPeakWindow(includedTypes) {
  const types = Array.isArray(includedTypes) ? includedTypes : [];
  return types.some((t) => STRIP_NIGHTLIFE_TYPES.includes(t)) ? 'evening' : 'day';
}

// Read on daytime hours when the listing has none.
const DAYTIME_TYPES = new Set([
  'cafe', 'coffee_shop', 'coffee_stand', 'coffee_roastery', 'tea_house', 'juice_shop', 'acai_shop',
  'bakery', 'bagel_shop', 'donut_shop', 'breakfast_restaurant', 'brunch_restaurant',
  'cafeteria', 'deli', 'sandwich_shop', 'cat_cafe', 'dog_cafe',
]);
const EVENING_FIRST_HOUR = 17;
// 6 AM to 5 PM, for a daytime kind with no hours listed.
const DAY_WINDOW = Object.freeze({ firstHour: 6, lastHour: 16 });

// 'evening' (a bar, a club or a restaurant), 'day' (a kind that trades by day), or null.
function weekAheadKind(venue) {
  const primary = typeof venue?.primary_type === 'string' ? venue.primary_type : null;
  if (primary && DAYTIME_TYPES.has(primary)) return 'day';
  if (stripPeakWindow(stripComparisonTypes(venue)) === 'evening') return 'evening';
  const types = Array.isArray(venue?.types) ? venue.types : [];
  return types.some((t) => DAYTIME_TYPES.has(t)) ? 'day' : null;
}

function listedOpenHours(hoursByDay) {
  if (!hoursByDay) return null;
  const listing = { hoursByDay };
  const days = Array.from({ length: 7 }, (_, day) => {
    const open = [];
    for (let h = 0; h < 24; h += 1) if (crowdEngine.isOpenAt(listing, h, day)) open.push(h);
    return open;
  });
  return days.some((d) => d.length) ? days : null;
}

const hoursBetween = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => ({ h: first + i, next: false }));

// In clock order. `next` marks the small hours that carry the night on.
function dayScanHours(weekday, { listed, kind, curveTail }) {
  if (listed) {
    // The day's own small hours that are last night's go to last night.
    const lastNight = new Set(advisorFacts.nightTailHours(listed, weekday));
    const open = [
      ...listed[weekday].filter((h) => !lastNight.has(h)).map((h) => ({ h, next: false })),
      ...advisorFacts.nightTailHours(listed, (weekday + 1) % 7).map((h) => ({ h, next: true })),
    ];
    if (kind === 'evening') {
      const evening = open.filter((x) => x.next || x.h >= EVENING_FIRST_HOUR);
      if (evening.length) return evening;
    }
    return open;
  }
  if (kind === 'day') return hoursBetween(DAY_WINDOW.firstHour, DAY_WINDOW.lastHour);
  return [
    ...hoursBetween(EVENING_FIRST_HOUR, 23),
    ...curveTail(weekday).map((h) => ({ h, next: true })),
  ];
}

// 'evening' when every hour read is in the evening or the night after it.
const scanWindow = (hours) => (hours.every((x) => x.next || x.h >= EVENING_FIRST_HOUR) ? 'evening' : 'day');

// From the first hour to the last, a split day's gap included.
function scanRun(hours) {
  const first = hours[0];
  const last = hours[hours.length - 1];
  return { start: first.h, count: (last.next ? 24 : 0) + last.h - first.h + 1 };
}

// The bars of a run that fall on the day's hours, each with whether it is past midnight.
function scanEntries(bars, hours) {
  if (!Array.isArray(bars) || !hours.length) return [];
  const want = new Set(hours.map((x) => (x.next ? 24 : 0) + x.h));
  const out = [];
  let prev = null;
  let next = false;
  for (const bar of bars) {
    const h = hourOfLabel(bar && bar.hour);
    if (h === null) continue;
    if (prev !== null && h < prev) next = true;
    prev = h;
    if (want.has((next ? 24 : 0) + h)) out.push({ bar, next });
  }
  return out;
}

// The first of equals, or null.
function peakOf(entries) {
  if (!entries.length) return null;
  const rank = crowdEngine.orderingAxis(entries.map((e) => e.bar)).valueOf;
  let at = 0;
  entries.forEach((e, i) => { if (rank(e.bar) > rank(entries[at].bar)) at = i; });
  return entries[at];
}

// Tonight for bars, clubs and restaurants; the whole day for anything else (stripPeakWindow).
router.get('/strip', requirePro, async (req, res) => {
  try {
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      return res.json({ available: false, reason: 'No Google listing is linked to this venue yet, so the strip view is off. Write to social@flockcorp.com to link one.' });
    }
    if (!ctx.verified) return res.json({ available: false, unverified: true, reason: unverifiedReason(ctx) });
    // Every row carries a current-hour score, so the hour is in the key.
    const clockKey = cacheClock();
    const cached = cacheGet(`strip:${ctx.google_place_id}:${clockKey}`);
    if (cached) return res.json(cached);
    if (!GOOGLE_KEY) return res.json({ available: false, reason: 'Search unavailable right now' });

    const me = await fetchVenueBasics(ctx.google_place_id, req.user.id);
    if (me === BUDGET_EXCEEDED) return budgetRefusal(res, req.user.id);
    if (!me?.location) return res.json({ available: false, reason: 'Could not reach your Google listing right now' });

    // Before the charge, so a listing with no kind to compare buys no search.
    const includedTypes = stripComparisonTypes(me);
    if (!includedTypes) {
      return res.json({
        available: false,
        reason: 'Your Google listing does not say what kind of place this is, so there is nothing to compare it against.',
      });
    }
    // SearchNearby is a second paid call — charge it separately.
    if (!allowPlacesSearch(req.user.id)) return budgetRefusal(res, req.user.id);
    const nearbyRes = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_KEY,
        // Costs nothing extra on this mask.
        'X-Goog-FieldMask': 'places.id,places.displayName,places.types,places.location,places.priceLevel,places.rating,places.userRatingCount,places.currentOpeningHours,places.utcOffsetMinutes,places.timeZone',
      },
      body: JSON.stringify({
        includedTypes,
        maxResultCount: 8,
        locationRestriction: {
          circle: { center: { latitude: me.location.latitude, longitude: me.location.longitude }, radius: 1500 },
        },
      }),
      signal: upstreamSignal('places'),
    });
    // The verdict is read from the RESPONSE as well as from the body.
    let nearby = null;
    try { nearby = await nearbyRes.json(); } catch { /* not JSON: handled below */ }

    if (!nearby || nearby.error || nearbyRes.status >= 400) {
      console.error('[VenueStrip] Places searchNearby failed:',
        nearby?.error?.message || nearby?.error?.status || `HTTP ${nearbyRes.status}`);
        recordPlacesResult(false, nearby?.error?.status || `HTTP ${nearbyRes.status}`);
      return res.json({
        available: false,
        reason: 'Could not load the venues around you right now. Try again in a few minutes.',
      });
    }

    recordPlacesResult(true);
    const weather = await getWeather(me.location.latitude, me.location.longitude).catch(() => null);
    const now = new Date();
    // One window for every row, the owner's included (see stripPeakWindow).
    const peakWindow = stripPeakWindow(includedTypes);
    const { startHour: peakStart, count: peakHours } = STRIP_PEAK_WINDOWS[peakWindow];

    const scoreOne = async (v) => {
      // Each venue on its own clock, zone first. The server's when Google gave neither.
      const clock = crowdEngine.venueLocalNow(v.utcOffsetMinutes, now, v.timeZone);
      const localHour = clock ? clock.hour : now.getHours();
      const localDay = clock ? clock.day : now.getDay();
      const base = new Date(now);
      base.setDate(base.getDate() + crowdEngine.weekdayOffset(base.getDay(), localDay));
      const scoreTime = new Date(base);
      scoreTime.setHours(localHour, 0, 0, 0);
      const [scored, hours] = await Promise.all([
        mlPredictor.predictBusyness(v, weather, scoreTime),
        mlPredictor.predictHourlyForecast(v, weather, peakStart, peakHours, base),
      ]);
      // The number and its peak agree on whether the venue has a curve.
      const current = await mlPredictor.agreeWithStrip(scored, hours, v, weather, scoreTime);
      const peak = hours.reduce((a, b) => (b.score > a.score ? b : a), { score: -1 });
      return {
        name: v.name,
        score: current.score,
        label: current.label,
        peakScore: peak.score ?? null,
        peakHour: peak.hour ?? null,
        // A rule-engine row is the same figure for every venue of its kind, so the row says which
        // it is.
        method: current.predictionMethod || null,
        // What made the peak this row draws, while a serving switch is on.
        ...(typeof peak.liveReadings === 'boolean' ? {
          peakMethod: peak.predictionMethod || null,
          peakLiveReadings: peak.liveReadings,
          ...(peak.numberSource ? { peakNumberSource: peak.numberSource } : {}),
        } : {}),
      };
    };

    const competitors = (nearby.places || [])
      .filter((p) => p.id !== me.place_id)
      .slice(0, 6)
      .map((p) => ({
        place_id: p.id,
        name: p.displayName?.text || '',
        types: p.types || [],
        location: p.location || null,
        rating: p.rating || null,
        // The field mask above now requests userRatingCount for this.
        user_ratings_total: p.userRatingCount || 0,
        price_level: priceLevelToNum(p.priceLevel),
        isOpen: p.currentOpeningHours?.openNow ?? null,
        // Scored on the competitor's own clock in scoreOne; null -> server clock.
        utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
        timeZone: placeTimeZone(p),
      }));

    const you = await scoreOne(me);
    const scored = await Promise.all(competitors.map(scoreOne));
    const result = {
      available: true,
      you,
      // Below the gap a row keeps its number and gets no ranking sentence.
      competitors: scored.map((c) => ({ ...c, orderingClaim: stripOrderingClaim(you, c) })),
      // So the dashboard can say why two venues are not ranked.
      orderingMinGap: STRIP_ORDERING_MIN_GAP,
      // So the dashboard's "tonight" or "today" matches the numbers.
      peakWindow,
      generatedAt: new Date().toISOString(),
    };
    cacheSet(`strip:${ctx.google_place_id}:${clockKey}`, result);
    res.json(result);
  } catch (err) {
    console.error('Venue strip error:', err);
    res.status(500).json({ error: 'Failed to build the strip view' });
  }
});

const STRIP_ORDERING_MIN_GAP = 25;

// 'busier' / 'quieter' = the competitor relative to you.
function stripPeakMethod(row) {
  return typeof row.peakLiveReadings === 'boolean' ? row.peakMethod : row.method;
}

function stripOrderingClaim(you, competitor) {
  if (!you || !competitor) return null;
  if (stripPeakMethod(you) !== 'ml' || stripPeakMethod(competitor) !== 'ml') return null;
  // Number(null) is 0, which would claim 'quieter' about a venue with no reading.
  if (you.peakScore == null || competitor.peakScore == null) return null;
  const mine = Number(you.peakScore);
  const theirs = Number(competitor.peakScore);
  if (!Number.isFinite(mine) || !Number.isFinite(theirs)) return null;
  const gap = theirs - mine;
  if (Math.abs(gap) < STRIP_ORDERING_MIN_GAP) return null;
  return gap > 0 ? 'busier' : 'quieter';
}

// None of these three may take requireVenueTier (ownerBusyReports.test.js).
const OWNER_REPORT_DAILY_CAP = 48;

// The one-a-minute refusal, with the wait in it.
function oneAMinuteRefusal(waitSeconds) {
  const n = Number(waitSeconds);
  if (!Number.isFinite(n) || n <= 0) return 'One update a minute. You can set a new number in under a minute.';
  const s = Math.min(60, Math.max(1, Math.ceil(n)));
  return `One update a minute. You can set a new number in ${s === 1 ? '1 second' : `${s} seconds`}.`;
}

async function ownerBusyState(placeId) {
  const byPlace = await ownerReports.getLiveOwnerReports([placeId]);
  const live = ownerReports.liveOwnerReport(byPlace[placeId]);
  const { rows: [s] } = await pool.query(
    `SELECT ${ownerReports.strikeCountSql('$1')} AS strikes`,
    [placeId]
  );
  const strikes = s?.strikes || 0;
  return { live, suppressed: strikes >= ownerReports.OWNER_DIVERGENCE_STRIKES };
}

router.get('/busy-now', async (req, res) => {
  try {
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      return res.json({ available: false, reason: 'No Google listing is linked to this venue yet, so a live number cannot be set. Write to social@flockcorp.com to link one.' });
    }
    // The live-number pair, not the forecast one.
    if (!ctx.verified) return res.json({ available: false, unverified: true, reason: liveNumberRefusal(ctx) });
    const state = await ownerBusyState(ctx.google_place_id);
    res.json({
      available: true,
      ttlMinutes: ownerReports.OWNER_REPORT_TTL_MINUTES,
      // copy quotes the real label instead of guessing one.
      attribution: await ownerAttributionFor(ctx),
      ...state,
    });
  } catch (err) {
    console.error('Get busy-now error:', err);
    res.status(500).json({ error: 'Failed to load your live number' });
  }
});

router.post('/busy-now', [
  scalarOnly(body('percent'), 'percent').isInt({ min: 0, max: 100 }).withMessage('percent must be a whole number from 0 to 100'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      return res.status(400).json({ error: 'No Google listing is linked to this venue yet. Write to social@flockcorp.com to link one.' });
    }
    if (!ctx.verified) {
      return res.status(403).json({ error: liveNumberRefusal(ctx) });
    }

    // Serialised per person: two at once would each read a snapshot from before the other's insert.
    const client = await pool.connect();
    let inserted;
    let refusal = null;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('owner_busy:' || $1::text))", [String(req.user.id)]);

      // Until the newest reading is a minute old.
      const { rows: [recent] } = await client.query(
        `SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '60 seconds')::int AS last_minute,
                COUNT(*)::int AS last_day,
                CEIL(EXTRACT(EPOCH FROM (MAX(created_at) + INTERVAL '60 seconds' - NOW())))::int AS wait_seconds
           FROM venue_owner_reports
          WHERE venue_user_id = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
        [req.user.id]
      );
      if ((recent?.last_minute || 0) > 0) {
        refusal = { status: 429, body: { error: oneAMinuteRefusal(recent?.wait_seconds) } };
      } else if ((recent?.last_day || 0) >= OWNER_REPORT_DAILY_CAP) {
        refusal = { status: 429, body: { error: 'Daily limit reached. The number falls back to the forecast on its own.' } };
      } else {
        const result = await client.query(
          `INSERT INTO venue_owner_reports (venue_user_id, google_place_id, busy_percent)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [req.user.id, ctx.google_place_id, Number(req.body.percent)]
        );
        inserted = result.rows[0];
      }

      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    if (refusal) return res.status(refusal.status).json(refusal.body);

    // Never blocks or fails this response: a missing source stores NULLs.
    if (inserted?.id != null) {
      ownerReportContext
        .captureOwnerReportContext(inserted.id, { placeId: ctx.google_place_id, userId: req.user.id })
        .catch(() => { /* capture never rejects; belt and braces */ });
    }
    const state = await ownerBusyState(ctx.google_place_id);
    // The dashboard replaces its whole busy-now state with this.
    res.status(201).json({
      available: true,
      ttlMinutes: ownerReports.OWNER_REPORT_TTL_MINUTES,
      attribution: await ownerAttributionFor(ctx),
      ...state,
    });
  } catch (err) {
    console.error('Set busy-now error:', err);
    res.status(500).json({ error: 'Failed to set your live number' });
  }
});

// DELETE /api/venue-dashboard/busy-now — the owner's own kill switch.
router.delete('/busy-now', async (req, res) => {
  try {
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) return res.status(400).json({ error: 'No linked listing' });
    const result = await pool.query(
      `UPDATE venue_owner_reports SET retracted = true
        WHERE venue_user_id = $1 AND retracted = false
          AND created_at > NOW() - INTERVAL '${ownerReports.OWNER_REPORT_TTL_MINUTES} minutes'`,
      [req.user.id]
    );
    res.json({ cleared: result.rowCount > 0 });
  } catch (err) {
    console.error('Clear busy-now error:', err);
    res.status(500).json({ error: 'Failed to clear your live number' });
  }
});

// Gated 'pro' deliberately: the weekly summary is part of Roost.
const LEVEL_GRID = 0.5;
function coarsenLevel(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.round(n / LEVEL_GRID) * LEVEL_GRID;
}

router.get('/this-week', requirePro, async (req, res) => {
  try {
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      return res.json({ available: false, reason: 'No Google listing is linked to this venue yet, so the This Week card is off. Write to social@flockcorp.com to link one.' });
    }
    if (!ctx.verified) return res.json({ available: false, unverified: true, reason: unverifiedReason(ctx) });
    const placeId = ctx.google_place_id;

    const weekKey = `week:${placeId}:${req.user.id}`;
    const cached = cacheGet(weekKey);
    if (cached) return res.json(cached);

    // One scan per table, both weeks at once.
    const [votes, feedback, reviews, readings] = await Promise.all([
      pool.query(
        `SELECT COUNT(DISTINCT flock_id) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS this_week,
                COUNT(DISTINCT flock_id) FILTER (WHERE created_at < NOW() - INTERVAL '7 days')::int AS last_week
           FROM venue_votes
          WHERE venue_id = $1 AND created_at >= NOW() - INTERVAL '14 days'`,
        [placeId]
      ),
      pool.query(
        // Presence-verified reports only, as in every other read of this table.
        `WITH win AS (
           SELECT user_id, crowd_level, created_at
             FROM venue_feedback
            WHERE venue_place_id = $1 AND verified = true
              AND created_at >= NOW() - INTERVAL '14 days'
         ),
         per_reporter AS (
           SELECT AVG(crowd_level)::numeric AS lvl
             FROM win
            WHERE created_at >= NOW() - INTERVAL '7 days'
            GROUP BY user_id
         )
         SELECT (SELECT COUNT(*) FROM win WHERE created_at >= NOW() - INTERVAL '7 days')::int AS this_week,
                (SELECT COUNT(*) FROM win WHERE created_at < NOW() - INTERVAL '7 days')::int AS last_week,
                (SELECT COUNT(*) FROM per_reporter)::int AS reporters,
                (SELECT AVG(lvl) FROM per_reporter) AS avg_level`,
        [placeId]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS this_week,
                ROUND(AVG(rating)::numeric, 1) AS avg_rating
           FROM venue_reviews vr
          WHERE vr.google_place_id = $1 AND COALESCE(vr.is_hidden, false) = false
            AND vr.created_at >= NOW() - INTERVAL '7 days'
            AND NOT EXISTS (SELECT 1 FROM users bu WHERE bu.id = vr.user_id AND bu.is_banned IS TRUE)
            ${NOT_OWNER_OF_THE_PLACE}
            -- No viewer on purpose: this summary is computed per place and shown to
            -- its owner, so demo rows stay out of it whoever the owner is.
            ${hideDemoReviews(null)}`,
        [placeId]
      ),
      pool.query(
        // Only this account's readings, and only while it is the verified, unbanned owner.
        `SELECT COUNT(*)::int AS this_week,
                ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY r.busy_percent))::int AS median_percent
           FROM venue_owner_reports r
           JOIN venue_profiles vp
             ON vp.user_id = r.venue_user_id
            AND vp.google_place_id = r.google_place_id
            AND vp.verified = true
           JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
          WHERE r.google_place_id = $1 AND r.venue_user_id = $2 AND r.retracted = false
            AND r.created_at >= NOW() - INTERVAL '7 days'`,
        [placeId, req.user.id]
      ),
    ]);

    // An average of what a few identifiable people said, so it has a floor.
    const reporters = feedback.rows[0]?.reporters ?? 0;
    const avgLevelShown = reporters >= crowdEngine.MIN_CALIBRATION_REPORTERS;
    const avgLevelValue = (avgLevelShown && feedback.rows[0]?.avg_level != null)
      ? coarsenLevel(feedback.rows[0].avg_level)
      : null;

    const result = {
      available: true,
      windowDays: 7,
      // Flocks, not votes: five friends voting is one group.
      groupsConsidering: {
        thisWeek: votes.rows[0]?.this_week ?? 0,
        lastWeek: votes.rows[0]?.last_week ?? 0,
        source: 'venue votes in group plans',
      },
      crowdReports: {
        thisWeek: feedback.rows[0]?.this_week ?? 0,
        lastWeek: feedback.rows[0]?.last_week ?? 0,
        avgLevel: avgLevelValue,
        // Published so the dashboard can say "about 2.5" rather than "2.5" and mean it.
        avgLevelPrecision: LEVEL_GRID,
        minReporters: crowdEngine.MIN_CALIBRATION_REPORTERS,
        // Never the count itself: "2 of 3 reporters" identifies as well as the average does.
        avgLevelWithheld: !avgLevelShown,
        avgLevelReason: avgLevelShown
          ? null
          : `The average stays hidden until ${crowdEngine.MIN_CALIBRATION_REPORTERS} different people have reported. Below that it would name them.`,
        source: 'verified user reports',
      },
      reviews: {
        thisWeek: reviews.rows[0]?.this_week ?? 0,
        avgRating: reviews.rows[0]?.avg_rating != null ? Number(reviews.rows[0].avg_rating) : null,
        source: 'reviews on Flock',
      },
      yourReadings: {
        thisWeek: readings.rows[0]?.this_week ?? 0,
        medianPercent: readings.rows[0]?.median_percent ?? null,
        source: 'your own live numbers',
      },
      generatedAt: new Date().toISOString(),
    };

    cacheSet(weekKey, result);
    res.json(result);
  } catch (err) {
    console.error('Venue this-week error:', err);
    res.status(500).json({ error: 'Failed to build the This Week card' });
  }
});

module.exports = router;

module.exports.venueIntelligence = venueIntelligence;
module.exports.hourOfLabel = hourOfLabel;
// The zone that forecast's lookup named, read back without a lookup.
module.exports.cachedTimeZone = cachedTimeZone;
module.exports.cachedPosition = cachedPosition;

module.exports.__test = {
  recentPromotionViews,
  claimPromotionViews,
  VIEW_DEDUPE_MAX,
  stripOrderingClaim,
  STRIP_ORDERING_MIN_GAP,
  oneAMinuteRefusal,
  stripComparisonTypes,
  stripPeakWindow,
  STRIP_PEAK_WINDOWS,
  intelCache,
};
