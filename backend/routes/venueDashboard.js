const express = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate, requireVerified } = require('../middleware/auth');
const { requireVenueTier } = require('../services/venueEntitlements');
// The owner's live 0-100 reading: liveness, expiry and precedence rules all
// live in ONE service (routes/crowd.js applies them to every published
// number). This router only owns the write path.
const ownerReports = require('../services/ownerReports');
const venueLabel = require('../utils/venueLabel');
const ownerReportContext = require('../services/ownerReportContext');
const { rejectIfProfane } = require('../utils/moderation');
const { upstreamSignal } = require('../utils/upstream');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText } = require('../validators/shape');
// ONE definition of "is that a place id" — routes/checkin.js, routes/flocks.js,
// routes/feedback.js and sockets/handlers.js all validate against this, and so
// does routes/venueProfile.js as of the 2026-08-14 audit.
const { isPlaceIdShaped } = require('../utils/places');
const { venueEventIsOver21, viewerKnownOver21 } = require('../utils/over21');
// Which of a venue's deals a person sees: one decision for the venue page, a
// flock's vote and Birdie (utils/venueDeals.js).
const { activeDealsForVenues } = require('../utils/venueDeals');
// When a venue event is on and whether it has passed: only a real calendar date
// can be shown to anyone (utils/venueEventDate.js says why).
const { eventDay, isUpcoming, firstUpcomingDay, soonestFirst, eventDayProblem } = require('../utils/venueEventDate');

const router = express.Router();
router.use(authenticate);

// Every :id here is a SERIAL, i.e. int4. `isInt()` with no ceiling let
// /promotions/99999999999999999999 satisfy the chain and reach Postgres, which
// answers 22003 "value out of range for type integer" — a 500 for what is
// plainly a 404. Same bound the other routers use (routes/messages.js et al).
const INT4_MAX = 2147483647;

//   Roost  what Flock can tell an owner about their own room: the forecast
//          (/intelligence), the strip against the venues around them
//          (/strip), the weekly summary (/this-week), and the advisor's cards
//          and questions (routes/advisor.js). All of them sit behind
//          requirePro, because 'pro' is the stored name for Roost.
const requirePro = requireVenueTier('pro');

// Helper: get venue profile for current user
async function getVenueCtx(userId) {
  const { rows } = await pool.query(
    'SELECT id, google_place_id, verified, category, verification_requested_at FROM venue_profiles WHERE user_id = $1',
    [userId]
  );
  return rows[0] || null;
}

// The words users actually see on this venue's own reading (the category label from
// utils/venueLabel.js), resolved down a CHAIN rather than read off one column.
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

// GET /api/venue-dashboard/promotions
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

// POST /api/venue-dashboard/promotions
// all four fields are PUBLIC UGC — /public-promotions
// serves title, description, time_slot and days to every user looking at the
// venue card — and not one of them was passed through stripHtml. The array form
// made that worse rather than merely equal: `title: ["<b>x</b>"]` satisfies
// isLength by coercion, skips .trim() (a sanitizer returns a non-string
// untouched), and is answered allowed:true by rejectIfProfane, so the one screen
// this route did run was skipped as well. It then reached VARCHAR(255) as the
// Postgres literal `{"<b>x</b>"}`. freeText settles the shape first, strips the
// markup, and measures the length AFTER stripping.
router.post('/promotions', [
  freeText(body('title'), 'title').isLength({ min: 1, max: 80 }).withMessage('Title is required (max 80 characters)'),
  freeText(body('description').optional({ nullable: true }), 'description').isLength({ max: 300 }).withMessage('Description is too long (max 300 characters)'),
  freeText(body('timeSlot').optional({ nullable: true }), 'time slot').isLength({ max: 60 }).withMessage('Time slot is too long (max 60 characters)'),
  freeText(body('days').optional({ nullable: true }), 'days').isLength({ max: 60 }).withMessage('Days is too long (max 60 characters)'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
    // all FOUR fields, not two. /public-promotions serves time_slot
    // and days to every user who opens the venue card, exactly as it serves
    // title and description, and neither was screened — so "Fri <slur>" in the
    // days field was published unscreened while the same string in the title
    // was refused. Screening runs on the STRIPPED value (freeText's sanitizer
    // has already fired), which also closes `f<b>u</b>ck`.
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

// PUT /api/venue-dashboard/promotions/:id
// Same four public fields, same guard. `optional({ nullable: true })` rather
// than `optional()` throughout: express-validator 7 skips only `undefined`, and
// the handler below already reads a null as "leave this one alone" (`title ||
// null` feeding a COALESCE), so a client that spells "no change" as an explicit
// null was being answered 400 by the chain for a request the route knows how to
// serve.
router.put('/promotions/:id', [
  param('id').isInt({ min: 1, max: INT4_MAX }),
  freeText(body('title').optional({ nullable: true }), 'title').isLength({ min: 1, max: 80 }).withMessage('Title too long (max 80 characters)'),
  freeText(body('description').optional({ nullable: true }), 'description').isLength({ max: 300 }).withMessage('Description is too long (max 300 characters)'),
  freeText(body('timeSlot').optional({ nullable: true }), 'time slot').isLength({ max: 60 }).withMessage('Time slot is too long (max 60 characters)'),
  freeText(body('days').optional({ nullable: true }), 'days').isLength({ max: 60 }).withMessage('Days is too long (max 60 characters)'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
    // Edits are the same public UGC surface as creation, across the
    // same four fields the create route screens.
    for (const field of ['title', 'description', 'timeSlot', 'days']) {
      if (req.body[field] && rejectIfProfane(res, req.body[field])) return;
    }

    // One statement, not a SELECT-then-UPDATE: `target` names the row, the
    // UPDATE simply does not fire when it is hidden, and the outer SELECT still
    // returns a row whenever the promotion exists — so "not yours / gone" (0
    // rows) stays distinguishable from "taken down" (a row whose UPDATE half is
    // missing) with no window between the check and the write. Same shape as the
    // verify route in routes/admin.js.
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
      // freeText has already made a present description a trimmed string, so
      // this is null (leave it) or text, and '' (clear it) survives the bind.
      [title || null, description ?? null, timeSlot || null, days || null, req.params.id, req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Promotion not found' });
    const row = rows[0];
    // The refusal is read off the UPDATE, never off `target_hidden` alone: the
    // missing updated row IS the refusal, and nothing else can stop the write.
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

// DELETE /api/venue-dashboard/promotions/:id
//
// routes/stories.js solved the identical problem for story deletion and these
// semantics are its, matched clause for clause (adminAuditTrail.test.js pins
// the two status lists together):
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

    // `owner_deleted_at IS NULL` keeps a second delete of a retired row a 404, which is
    // what a genuinely deleted row would answer.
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


// Can people see this event?
function eventPublicStatus(e, venue, now = new Date()) {
  if (!e) return null;
  if (e.is_hidden === true) return 'hidden';
  const day = eventDay(e.event_date);
  if (!day) return 'needs_date';
  if (!isUpcoming(day, now)) return 'past';
  if (!venue || e.google_place_id !== venue.google_place_id) return 'other_place';
  if (venue.verified !== true) return 'unverified';
  return 'shown';
}

// GET /api/venue-dashboard/events
router.get('/events', async (req, res) => {
  try {
    const venue = await getVenueCtx(req.user.id);
    if (!venue) return res.json({ events: [] });

    // Same unbounded-growth cap as the promotions list above.
    const { rows } = await pool.query(
      'SELECT * FROM venue_events WHERE venue_user_id = $1 AND owner_deleted_at IS NULL ORDER BY created_at DESC LIMIT 200',
      [req.user.id]
    );
    // `public_status` answers the other question an owner has about an event they typed
    // in, whether people can see it (eventPublicStatus above).
    const now = new Date();
    const events = rows.map((e) => ({ ...e, hidden_by_moderation: e.is_hidden === true, public_status: eventPublicStatus(e, venue, now) }));
    res.json({ events });
  } catch (err) {
    console.error('Get events error:', err);
    res.status(500).json({ error: 'Failed to get events' });
  }
});

// POST /api/venue-dashboard/events
// Event titles are the same story as promotion titles: owner-typed, read back
// on the dashboard and shown on the venue card (GET /public-events), screened
// by rejectIfProfane and by nothing else. An array skipped even that.
router.post('/events', [
  freeText(body('title'), 'title').isLength({ min: 1, max: 120 }).withMessage('Title is required (max 120 characters)'),
  freeText(body('eventDate').optional({ nullable: true }), 'event date').isLength({ max: 40 }).withMessage('Event date is too long (max 40 characters)'),
  freeText(body('eventTime').optional({ nullable: true }), 'event time').isLength({ max: 40 }).withMessage('Event time is too long (max 40 characters)'),
  scalarOnly(body('capacity').optional({ nullable: true }), 'capacity').isInt({ min: 1, max: INT4_MAX }).withMessage('Capacity must be a whole number of people'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
    // All THREE owner-typed strings, not just the title — same list, same shape and same
    // placement as the promotions routes above.
    for (const field of ['title', 'eventDate', 'eventTime']) {
      if (req.body[field] && rejectIfProfane(res, req.body[field])) return;
    }
    // A date from the picker has to be a real day within the next year. Free
    // text from an older app is not judged (utils/venueEventDate.js).
    const dateProblem = eventDayProblem(req.body.eventDate);
    if (dateProblem) return res.status(400).json({ error: dateProblem });

    const venue = await getVenueCtx(req.user.id);
    if (!venue) return res.status(404).json({ error: 'No venue profile found' });

    const { title, eventDate, eventTime, capacity } = req.body;
    // No capacity given is no capacity.
    const { rows } = await pool.query(
      `INSERT INTO venue_events (venue_user_id, google_place_id, title, event_date, event_time, capacity)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [req.user.id, venue.google_place_id, title, eventDate || null, eventTime || null, capacity == null ? null : capacity]
    );
    // The same answer GET /events gives, so the owner's list can say at once
    // whether people can see what was just saved.
    res.status(201).json({ ...rows[0], public_status: eventPublicStatus(rows[0], venue) });
  } catch (err) {
    console.error('Create event error:', err);
    res.status(500).json({ error: 'Failed to create event' });
  }
});

// PUT /api/venue-dashboard/events/:id
// An edit is the same surface as a creation, across the same three text fields
// — the promotions PUT has screened its full set since an earlier change, and
// an unscreened edit route makes a screened create route decorative: post a
// clean event, then rename the date to a slur.
router.put('/events/:id', [
  param('id').isInt({ min: 1, max: INT4_MAX }),
  freeText(body('title').optional({ nullable: true }), 'title').isLength({ min: 1, max: 120 }).withMessage('Title too long (max 120 characters)'),
  freeText(body('eventDate').optional({ nullable: true }), 'event date').isLength({ max: 40 }).withMessage('Event date is too long (max 40 characters)'),
  freeText(body('eventTime').optional({ nullable: true }), 'event time').isLength({ max: 40 }).withMessage('Event time is too long (max 40 characters)'),
  scalarOnly(body('capacity').optional({ nullable: true }), 'capacity').isInt({ min: 1, max: INT4_MAX }).withMessage('Capacity must be a whole number of people'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
    for (const field of ['title', 'eventDate', 'eventTime']) {
      if (req.body[field] && rejectIfProfane(res, req.body[field])) return;
    }
    // Same date rule as the POST: a picker date must be a real day within the
    // next year, and free text from an older app is not judged.
    const dateProblem = eventDayProblem(req.body.eventDate);
    if (dateProblem) return res.status(400).json({ error: dateProblem });

    // An endpoint that reports success for work the product declines to honour is worse
    // than one that says no.
    const { title, eventDate, eventTime, capacity } = req.body;
    // The title stays COALESCE: it cannot be empty.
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
           updated_at = NOW()
         WHERE id = $5 AND venue_user_id = $6
           AND EXISTS (SELECT 1 FROM target t WHERE t.is_hidden = false)
         RETURNING *
       )
       SELECT t.is_hidden AS target_hidden, u.*
       FROM target t LEFT JOIN upd u ON true`,
      [title || null, eventDate || null, eventTime || null, capacity == null ? null : capacity, req.params.id, req.user.id,
        sent('eventDate'), sent('eventTime'), sent('capacity')]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Event not found' });
    const row = rows[0];
    // Read off the UPDATE, never off `target_hidden` alone: the missing updated
    // row IS the refusal, and nothing else can stop the write.
    if (row.id == null) {
      return res.status(409).json({
        // Nothing in this codebase emails a content author about a takedown.
        error: 'This event was taken down by moderation and cannot be edited. Delete it and create a new one if you want to run something different.',
        code: 'CONTENT_HIDDEN',
      });
    }
    const { target_hidden: _targetHidden, ...event } = row;
    // The same answer GET /events gives (see the POST above). A failed read of
    // the venue costs the status line, never the edit that already saved.
    let venue = null;
    try {
      venue = await getVenueCtx(req.user.id);
    } catch (venueErr) {
      console.error('Event status read failed:', venueErr.message);
    }
    res.json({ ...event, public_status: venue ? eventPublicStatus(event, venue) : null });
  } catch (err) {
    console.error('Update event error:', err);
    res.status(500).json({ error: 'Failed to update event' });
  }
});

// DELETE /api/venue-dashboard/events/:id
router.delete('/events/:id', param('id').isInt({ min: 1, max: INT4_MAX }), async (req, res) => {
  try {
    // Same unenforced validator as the promotions DELETE: read it so a
    // non-numeric id is a 404 rather than a Postgres 500.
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

//   A flock whose event_time was two hours ago is standing in the building. The
//   app already has one definition of "this flock is at this venue right now" —
//   routes/checkin.js accepts a check-in for `NOW() BETWEEN event_time -
//   INTERVAL '3 hours' AND event_time + INTERVAL '12 hours'` — and there must
//   not be a second. Reusing the tail of that window means the feed stops
//   showing a group at exactly the moment the app stops letting that group
//   check in. Cutting at NOW() instead would drop the party mid-visit, which is
//   the one moment the owner most wants it on screen.
const {
  INCOMING_PAST_HOURS, INCOMING_AHEAD_HOURS, listIncomingFlocks, partyOf,
} = require('../services/incomingFlocks');

// GET /api/venue-dashboard/incoming-flocks — flocks coming to this venue, or
// still deciding with it in the running (the rule above). Free on every plan,
// inside the 12-hour / 7-day window above; only verification gates it (below).
router.get('/incoming-flocks', async (req, res) => {
  try {
    const venue = await getVenueCtx(req.user.id);
    if (!venue || !venue.google_place_id) return res.json({ flocks: [] });
    if (!venue.verified) return res.json({ flocks: [], unverified: true });

    // Group names are not neutral strings.
    const rows = await listIncomingFlocks(venue.google_place_id);

    res.json({
      // The heading the venue reads, built here rather than selected.
      flocks: rows.map((f) => {
        const n = partyOf(f);
        return { ...f, title: n > 0 ? `Party of ${n}` : 'A group' };
      }),
      // The window is published because the list alone cannot distinguish "no group is
      // coming" from "the feed only looks a day ahead".
      window: { pastHours: INCOMING_PAST_HOURS, aheadHours: INCOMING_AHEAD_HOURS },
      unattributed: await countUnattributedVotes(venue),
    });
  } catch (err) {
    console.error('Get incoming flocks error:', err);
    res.status(500).json({ error: 'Failed to get incoming flocks' });
  }
});

// `venue_votes.venue_id` is the Google place id and it is NULLABLE and
// best-effort. sockets/handlers.js writes it with
// `COALESCE(EXCLUDED.venue_id, venue_votes.venue_id)` precisely because the
// client re-sends its current pick without an id whenever the tally moves, so
// rows arrive carrying `venue_name` and nothing else. The feed above joins on
// the id, so those votes are invisible to the owner they belong to.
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
// The page's own time, at the precision the cursor compares in. Selected by
// both review lists and taken off every row before the response.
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

// `views` carries `venue_user_id <> $2` and a long note about not letting an
// owner move a figure we charge them to read. The star rating never got the
// same reasoning, and it is the number CONSUMERS choose a venue by: nothing on
// the submit path compared req.user.id to the claim on the place being rated,
// so a verified owner could post themselves five stars and it landed in both
// aggregates, rendered as an ordinary customer review under their own name and
// photo. One owner POST took a 1.0 venue to 3.0.
//
// Interpolated rather than parameterised because it is a module constant with
// no request data anywhere in it, exactly as routes/feedback.js keeps
// VERIFIED_PRESENCE_SQL. It correlates on vr, so every read that uses it must
// alias venue_reviews as vr.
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

// GET /api/venue-dashboard/reviews — get Flock reviews for this venue
router.get('/reviews', async (req, res) => {
  try {
    const venue = await getVenueCtx(req.user.id);
    if (!venue || !venue.google_place_id) return res.json({ reviews: [], stats: null });

    const limit = reviewPageSize(req.query.limit);

    // Aggregates in SQL over the full set.
    const statsResult = await pool.query(
      // Same JOIN as the list below, so the two can never disagree about which rows count
      // (venue_reviews.user_id is nullable; the join is the rule).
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
      // Same visibility predicate as the stats above, for the same reason the JOIN is
      // duplicated: the two must never disagree about which rows count.
      `SELECT vr.id, vr.rating, vr.text, vr.venue_reply, vr.venue_replied_at,
              vr.created_at, vr.user_id, vr.venue_reply_user_id, u.name,
              (vr.venue_reply IS NOT NULL AND vr.venue_replied_at IS NULL) AS reply_needs_review,
              -- A reply moderation took down (migration 114) is still the
              -- owner's to read, flagged, so the dashboard can say why the
              -- public card no longer shows it.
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
        // Rounded the same way the old .toFixed(1) rounded, so the displayed
        // number does not move for venues that already had fewer than 50.
        average: total > 0 ? parseFloat(Number(s.average).toFixed(1)) : 0,
        total,
        distribution: [s.r1 || 0, s.r2 || 0, s.r3 || 0, s.r4 || 0, s.r5 || 0],
      },
      // The list is a page; `total` above is the real count, and `hasMore` says whether
      // rows lie below this page.
      hasMore,
      nextBefore,
    });
  } catch (err) {
    console.error('Get reviews error:', err);
    res.status(500).json({ error: 'Failed to get reviews' });
  }
});

// POST /api/venue-dashboard/reviews/:id/reply — venue owner replies to a review
// `reply` is the single most publicly-visible string this router writes: it
// rides the verified badge on the venue card in /public-reviews, addressed to
// every user who reads that venue's reviews. It had no stripHtml, and
// `reply: ["<img src=x onerror=…>"]` also walked past the rejectIfProfane call
// two lines below — the only screen it had.
router.post('/reviews/:id/reply', [
  param('id').isInt({ min: 1, max: INT4_MAX }),
  freeText(body('reply'), 'reply').isLength({ min: 1, max: 1000 }).withMessage('Reply is required (max 1000 characters)'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    // An unverified claim on the same place id must never write a reply that later rides
    // the legitimate owner's verified badge.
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

// POST /api/venue-dashboard/submit-review — any verified user can review a venue
//
// The presence gate has two branches and they are not equally reachable from an
// unverified account. The flock branch already implies a verified one, because
// routes/flocks.js mounts requireVerified on create, join, invite-link and
// rerun, and routes/guest.js on the invite-link join, so there is no way to
// become an accepted member of anything without a confirmed address. The NFC
// branch had no such floor, and the NFC credential is a STATIC HMAC over the
// place id: one signed tap URL, once leaked or photographed off a tag, is a
// permanent transferable proof of presence at that venue for anybody who holds
// it. That was priced when a tap only gated a crowd report, which expires in
// hours and moves a number nobody is billed for. It now also gates a review.
router.post('/submit-review', requireVerified, [
  // shape, not only width. This id is STORED (venue_reviews
  // .google_place_id) and it is the key the public venue card aggregates on, so
  // an unshaped one mints a review row for a "venue" that no flock can name
  // (routes/flocks.js validates flocks.venue_id with this same predicate) and
  // that utils/places.isKnownVenue will never recognise. Same rule
  // routes/feedback.js already enforces on venue_place_id, which is the file
  // this route's presence check is kept in step with.
  scalarOnly(body('googlePlaceId'), 'place id').trim().isLength({ min: 1, max: 200 }).withMessage('Place ID is required').bail()
    .custom(isPlaceIdShaped).withMessage('Place ID is not a valid place id'),
  scalarOnly(body('rating'), 'rating').isInt({ min: 1, max: 5 }).withMessage('Rating 1-5 required'),
  freeText(body('text').optional({ nullable: true }), 'review').isLength({ max: 1000 }).withMessage('Review is too long (max 1000 characters)'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const { googlePlaceId, rating, text } = req.body;
    // Reviews are UGC — same text screen as every other user-writable field.
    if (text && rejectIfProfane(res, text)) return;

    // This is the same trust rule venue_feedback.verified uses (routes/
    // feedback.js VERIFIED_PRESENCE_SQL): an HMAC-signed NFC tap ('nfc';
    // unsigned URL visits are stored as 'nfc_unverified' by migration 004 and
    // prove nothing), OR accepted membership in a flock that met at this venue.
    //
    // Keep this clause in step with feedback.js — __tests__/presenceParity
    // .test.js compares the two statements clause by clause.
    //
    // DELIBERATE DIFFERENCES, kept on purpose (the test above asserts these too,
    // so they cannot be "fixed" into a false equivalence):
    //   * Windows. Feedback is a LIVE crowd report, so it trusts a 3-hour tap
    //     and a ±12-hour event. A review is written after the fact, often the
    //     next morning, so presence counts for 30 days on both signals.
    //     Reviewing while you are still there also works: the event window
    //     keeps feedback's 12-hour lead.
    //   * The third EXISTS below has no counterpart in feedback.js, because
    //     feedback INSERTs and this route UPSERTs. See the note on it.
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
         -- This route is an upsert: the same POST edits an existing review.
         -- Presence is proved when the review is FIRST written, and it would be
         -- absurd to lock someone out of correcting their own words two months
         -- later. Rows that predate this rule keep their author's edit rights
         -- for the same reason nothing backfills them away.
         OR EXISTS (
           SELECT 1 FROM venue_reviews
           WHERE user_id = $1 AND google_place_id = $2
         ) AS visited,
         -- THE ANTI-SELF-DEALING HALF, and it rides the same statement on
         -- purpose: it answers with the same two inputs ($1, $2) and it must be
         -- impossible for one of the two to be evaluated without the other.
         -- venue_profiles.user_id is UNIQUE (migration 001), so this is a
         -- single-row index probe, not a scan.
         --
         -- Ownership is asked FIRST in the JavaScript below, ahead of presence.
         -- An owner can always arrange to have been at their own venue, so
         -- refusing them on presence grounds would be both wrong and confusing;
         -- the reason they cannot review it is that they are it.
         EXISTS (
           SELECT 1 FROM venue_profiles
           WHERE user_id = $1 AND google_place_id = $2
         ) AS owns_venue`,
      [req.user.id, googlePlaceId]
    );
    // Refused for ANY claim on this place id held by this account, verified or not,
    // because an unverified claim is still this account asserting that it IS the
    // business.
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

    // RETIRED, NOT DELETED, AND THAT IS THE WHOLE CHANGE HERE.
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

// shaped, not merely bounded — the same predicate routes/feedback.js
// puts on its own public per-venue read (GET /api/feedback/venue/:placeId), so
// the two user-facing venue-card reads no longer disagree about what a place id
// is. Nothing legitimate is refused: every venue a user can actually be at
// reached them through a flock, and routes/flocks.js already validates
// flocks.venue_id against this predicate.
const placeIdParam = param('placeId').isString().isLength({ min: 1, max: 255 })
  .withMessage('placeId required').bail()
  .custom(isPlaceIdShaped).withMessage('placeId is not a valid place id');

// GET /api/venue-dashboard/public-reviews/:placeId — get reviews for any venue (for user-facing venue cards)
router.get('/public-reviews/:placeId', placeIdParam, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const limit = reviewPageSize(req.query.limit);

    // Aggregate over every visible row, with the SAME visibility rules as the list below
    // so the two cannot disagree.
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

    // venue_reply comes from whoever claimed the place, so expose it publicly only when
    // that claim is verified.
    const cursor = reviewCursor(req.query.before);
    const listParams = cursor
      ? [req.params.placeId, req.user.id, cursor.at, cursor.id, limit + 1]
      : [req.params.placeId, req.user.id, limit + 1];
    const pageRead = pool.query(
      `SELECT vr.id, vr.rating, vr.text,
              -- The reply is the business speaking in public; a banned owner
              -- no longer speaks (see the promotions read), and neither does
              -- one who no longer holds the place. Both CASEs.
              -- And a reply moderation took down (migration 114) is withheld
              -- like one its author no longer stands behind.
              CASE WHEN vr.venue_replied_at IS NOT NULL AND ${REPLY_BY_CURRENT_OWNER} AND vr.venue_reply_hidden = false
                THEN vr.venue_reply ELSE NULL END AS venue_reply,
              CASE WHEN ${REPLY_BY_CURRENT_OWNER} AND vr.venue_reply_hidden = false
                THEN vr.venue_replied_at ELSE NULL END AS venue_replied_at,
              -- No avatar column: the card draws (name || '?').charAt(0) in a
              -- circle, never an image, and this one is an uncapped base64 data
              -- URL up to MAX_AVATAR_DATA_URL_BYTES on a page of up to
              -- REVIEW_PAGE_MAX rows. vr.user_id stays: the report control on
              -- each review row is addressed to it.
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

//   1. THE OWNER'S OWN VIEWS DO NOT COUNT. The owner opening their own venue
//      card in the consumer app is the cheapest self-inflation there is, and it
//      also happens by accident — an owner checking that a promotion looks
//      right inflates the metric they are checking. Enforced in the UPDATE
//      (`venue_user_id <> $2`) rather than by an early return, so it holds per
//      ROW for every promotion in the batch and cannot be lost to a later edit
//      that reorders the JavaScript above it. `<>` and not IS DISTINCT FROM on
//      purpose: a NULL venue_user_id would then be counted, and such a row can
//      never be served at all (the public SELECT INNER JOINs venue_profiles on
//      that column), so the only difference the two spellings could ever make
//      is on a row nobody can see.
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

// GET /api/venue-dashboard/public-promotions/:placeId — get active promotions for a venue (user-facing)
router.get('/public-promotions/:placeId', placeIdParam, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    // Which deals this person sees is decided in utils/venueDeals.js, which a flock's
    // vote and Birdie read too, so the three cannot drift.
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

// GET /api/venue-dashboard/public-events/:placeId — a venue's upcoming events,
// read by the "Happening here" section of the venue card. Signed-in users only,
// like every route in this file (router.use(authenticate) at the top).
//
//     An event typed as free text by the old editor ("Friday") is never shown,
//     because nobody can say which Friday it meant or whether it has passed;
//   * not reported by THIS viewer. Somebody who reports an event stops seeing
//     it at once and on every read after, while the report waits for a
//     moderator. Everyone else stops when a moderator takes it down
//     (is_hidden above, and the venue_content room in routes/admin.js);
//   * not about drinks, unless we know the viewer is 21 (utils/over21.js).
router.get('/public-events/:placeId', placeIdParam, async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const { rows } = await pool.query(
      `SELECT e.id, e.title, e.event_date, e.event_time FROM venue_events e
       JOIN venue_profiles vp ON vp.user_id = e.venue_user_id
         AND vp.google_place_id = e.google_place_id
         AND vp.verified = true
       JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
       WHERE e.google_place_id = $1
         AND COALESCE(e.is_hidden, false) = false
         AND e.owner_deleted_at IS NULL
         AND btrim(e.event_date) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND btrim(e.event_date) >= $2
         AND NOT EXISTS (
           SELECT 1 FROM content_reports cr
           WHERE cr.content_type = 'venue_event' AND cr.content_id = e.id AND cr.reporter_id = $3
         )
       ORDER BY btrim(e.event_date) ASC, e.created_at ASC, e.id ASC
       LIMIT 50`,
      [req.params.placeId, firstUpcomingDay(), req.user.id]
    );
    let served = soonestFirst(rows.filter((e) => eventDay(e.event_date) !== null));
    // Same rule and the same economy as the promotions read: the birthday is
    // read only when a drink event is in the set.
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
// The night Roost's week uses: the venue's curve, and the small hours that
// carry an evening on (/intelligence's week).
const advisorFacts = require('../services/advisorFacts');
// A forecast strip's hour label ("1 AM") as an hour of the day, or null.
function hourOfLabel(label) {
  const m = /^(\d{1,2})\s*(AM|PM)$/i.exec(String(label === null || label === undefined ? '' : label).trim());
  if (!m) return null;
  return (Number(m[1]) % 12) + (m[2].toUpperCase() === 'PM' ? 12 : 0);
}
// the owner dashboard scored on Railway's UTC clock. venueLocalNow +
// weekdayOffset move scoring onto the venue's wall clock, same as routes/crowd.js.
const crowdEngine = require('../services/crowdEngine');
// The venue's IANA zone off a Places payload (utils/venueZone.js).
const { placeTimeZone } = require('../utils/venueZone');
// these Places fetches bypassed the shared paid-call budget that
// venueSearch and crowd.js are both charged against.
const {
  allowPlacesSearch, placesRetryAfter, PER_USER_HOURLY,
} = require('../utils/placesBudget');
const { recordPlacesResult } = require('../utils/placesHealth');
const { waitPhrase, refusalBody } = require('../utils/retryAfter');
const GOOGLE_KEY = process.env.GOOGLE_PLACES_API_KEY;
// "Too many venue lookups right now. Try again in a little while." was the
// answer to both legs of utils/placesBudget.js on a screen a venue is paying
// for. Neither half was true of both legs:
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
// `clock`, for an owner's forecast, is the venue's own clock as its lookup
// gave it ({ utcOffsetMinutes, timeZone }), read back by dayTurned below.
const cacheSet = (k, data, clock = null) => {
  intelCache.set(k, { ts: Date.now(), data, ...(clock ? { clock } : {}) });
  // unbounded before — one entry per place id the owner can relink to.
  if (intelCache.size > INTEL_MAX) {
    const now = Date.now();
    for (const [key, v] of intelCache) {
      if (now - v.ts > INTEL_TTL) intelCache.delete(key);
    }
    // Fresh-but-oversized: evict oldest first (same pattern as crowd.js).
    while (intelCache.size > INTEL_MAX) intelCache.delete(intelCache.keys().next().value);
  }
};

// THE SERVER'S HOUR, NOT THE VENUE'S, for exactly the reason routes/crowd.js
// gives at its own cache key: the venue's clock arrives as utcOffsetMinutes from
// the paid lookup this cache exists to avoid, so it cannot be read before the
// key is built. On a whole-hour offset the two roll together; where they do not,
// the entry is keyed on a number that does not describe the venue. Nothing in
// the key is chosen by the caller, which is the other half of why crowd.js
// keys this way.
const cacheClock = () => {
  const d = new Date();
  return `${d.getHours()}:${d.getDay()}`;
};
const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// True when the venue's own day has turned since the forecast under `k` was
// built: its today is not the venue's today any more.
function dayTurned(k) {
  const hit = intelCache.get(k);
  if (!hit || !hit.clock || !hit.data || !hit.data.today) return false;
  const local = crowdEngine.venueLocalNow(hit.clock.utcOffsetMinutes, new Date(), hit.clock.timeZone);
  return Boolean(local) && SHORT_WEEKDAYS[local.day] !== hit.data.today.weekday;
}

// A read, never a lookup: Roost reads the days of a venue outside the corpus on it
// (services/advisorFacts.js venueTimeZone).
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

// Returned instead of a venue when the shared Places budget is spent, so the
// route can answer 429 rather than pretend Google was unreachable.
const BUDGET_EXCEEDED = Symbol('places_budget_exceeded');

// Google Places v1 returns price as an enum; the crowd model and the rule
// engine both want the legacy 0-4 number. Same map as routes/crowd.js,
// routes/publicCrowd.js, routes/badge.js and routes/ai.js.
function priceLevelToNum(priceLevel) {
  const map = {
    'PRICE_LEVEL_FREE': 0,
    'PRICE_LEVEL_INEXPENSIVE': 1,
    'PRICE_LEVEL_MODERATE': 2,
    'PRICE_LEVEL_EXPENSIVE': 3,
    'PRICE_LEVEL_VERY_EXPENSIVE': 4,
  };
  return map[priceLevel] ?? null;
}

async function fetchVenueBasics(placeId, userId) {
  if (!GOOGLE_KEY) return null;
  // charge the shared budget before every paid upstream call.
  if (!allowPlacesSearch(userId)) return BUDGET_EXCEEDED;
  // ENCODED, same reason as routes/crowd.js fetchVenueFromGoogle: a `/../` or a
  // `?` in this id re-points the call at a different Google endpoint carrying
  // our API key.
  //
  // An earlier change UPDATE — the sentence that used to be here ("nothing on that write
  // path constrains it to utils/places.isPlaceIdShaped") is no longer true, and
  // it is why routes/venueProfile.js was fixed rather than this line hardened
  // further: the encoding was covering for a missing validation instead of
  // being belt and braces. Both venue-profile routes now validate against the
  // shared predicate, so a value written today cannot contain any of these
  // characters at all.
  const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
    headers: {
      'X-Goog-Api-Key': GOOGLE_KEY,
      // Dropping it reverts both to the server clock — mirrors the crowd.js field mask.
      'X-Goog-FieldMask': 'id,displayName,rating,userRatingCount,priceLevel,types,primaryType,location,currentOpeningHours,utcOffsetMinutes,timeZone',
    },
    signal: upstreamSignal('places'), // an earlier change — see utils/upstream.js
  });
  const p = await r.json();
  if (p.error) return null;
  return {
    place_id: p.id,
    name: p.displayName?.text || '',
    rating: p.rating || null,
    user_ratings_total: p.userRatingCount || 0,
    // We paid for this field on every call and then threw it away.
    price_level: priceLevelToNum(p.priceLevel),
    types: p.types || [],
    // Google's one word for what the place is ('cafe', 'brewery'), or null
    // when the listing does not carry one.
    primary_type: typeof p.primaryType === 'string' && p.primaryType ? p.primaryType : null,
    location: p.location || null,
    isOpen: p.currentOpeningHours?.openNow ?? null,
    // The listing's opening hours for the days ahead, one window list per weekday
    // (crowdEngine.buildHoursByDay), or null when it lists none.
    hoursByDay: crowdEngine.buildHoursByDay(p.currentOpeningHours?.periods),
    // Nullable: Google omits it for some places, and callers fall back to the
    // server clock when it is null.
    utcOffsetMinutes: p.utcOffsetMinutes != null ? p.utcOffsetMinutes : null,
    // The venue's IANA zone, or null; preferred over the offset wherever set.
    timeZone: placeTimeZone(p),
  };
}

// One definition, shared with routes/advisor.js (utils/verificationCopy.js).
const { unverifiedReason, liveNumberRefusal } = require('../utils/verificationCopy');

// Read through venueIntelligence below, which checks the venue first and shares a build
// already under way.
async function buildIntelligence(placeId, userId, clockKey) {
  const venue = await fetchVenueBasics(placeId, userId);
  if (venue === BUDGET_EXCEEDED) return BUDGET_EXCEEDED;
  if (!venue) return null;

  const lat = venue.location?.latitude;
  const lng = venue.location?.longitude;
  const weather = (lat && lng) ? await getWeather(lat, lng).catch(() => null) : null;

  const now = new Date();
  // Score on the VENUE's wall clock, not Railway's UTC. Same contract as
  // routes/crowd.js: venueLocalNow turns Google's utcOffsetMinutes into the
  // hour/day the doors actually run on, and weekdayOffset lands the base date
  // on the venue's own weekday (nearest match) so the holiday / special-night
  // features and the 6-day outlook walk the venue's calendar, not the
  // server's. Falls back to the server clock when Google gives us no offset.
  const venueClock = crowdEngine.venueLocalNow(venue.utcOffsetMinutes, now, venue.timeZone);
  const localHour = venueClock ? venueClock.hour : now.getHours();
  const localDay = venueClock ? venueClock.day : now.getDay();
  const venueBase = new Date(now);
  venueBase.setDate(venueBase.getDate() + crowdEngine.weekdayOffset(venueBase.getDay(), localDay));
  const scoreTime = new Date(venueBase);
  scoreTime.setHours(localHour, 0, 0, 0);

  // THE TWO HALVES OF TODAY, TOGETHER. Same venue, same weather object, and
  // neither reads the other — `current` becomes the dial and `todayHourly` the
  // bars, and the response object below is the first thing that touches
  // either. predictHourlyForecast internally awaits init(), a weather forecast,
  // an event prefetch and eighteen per-hour predictions, so awaiting the
  // single-hour score in front of it put a whole prediction pass on this
  // route's response time for no ordering anybody needs. The /strip route in
  // this same file already runs exactly this pair under one Promise.all (see
  // scoreOne).
  const [scored, todayHourly] = await Promise.all([
    mlPredictor.predictBusyness(venue, weather, scoreTime),
    // Full day today, 6 AM start.
    mlPredictor.predictHourlyForecast(venue, weather, 6, 18, venueBase),
  ]);
  const current = await mlPredictor.agreeWithStrip(scored, todayHourly, venue, weather, scoreTime);

  // The days are six disjoint date windows, so the event prefetch buys the same six
  // lookups either way, and weatherService coalesces its forecast by key.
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
  // The hours each day is read on, fit to the venue: its listed hours, else
  // the window for its kind (dayScanHours below).
  const fit = { listed: listedOpenHours(venue.hoursByDay), kind: weekAheadKind(venue), curveTail: nightTail };
  const scans = days.map((day) => dayScanHours(day.getDay(), fit));
  const runs = await Promise.all(days.map((day, i) => {
    // A day the listing has the venue closed is not forecast at all.
    if (!scans[i].length) return [];
    const { start, count } = scanRun(scans[i]);
    return mlPredictor.predictHourlyForecast(venue, weather, start, count, day);
  }));
  // Mapped over `days` rather than pushed from the resolved order, so the week
  // the owner reads stays in date order whatever order the six settled in.
  const week = days.map((day, i) => {
    const date = day.toISOString().slice(0, 10);
    const weekday = day.toLocaleDateString('en-US', { weekday: 'short' });
    // Closed all day by the venue's own listed hours: no peak to draw.
    if (!scans[i].length) return { date, weekday, peakScore: null, peakHour: null, method: null, closed: true };
    const read = scanEntries(runs[i], scans[i]);
    // How busy that hour is stays the model's number, read at the hour just named, so the
    // pair the owner reads describes one hour rather than two.
    const peak = peakOf(read);
    return {
      date,
      weekday,
      peakScore: peak ? (peak.bar.score ?? null) : null,
      peakHour: peak ? (peak.bar.hour ?? null) : null,
      // What made the peak's number, the way `now` carries its method: 'ml', or a
      // rule_engine* category prior for a venue with no curve of its own.
      method: peak ? (peak.bar.predictionMethod || null) : null,
      // A peak in the small hours belongs to this evening's night, and the
      // tile says so ("at 1 AM that night"), never the next day's.
      ...(peak && peak.next ? { afterMidnight: true } : {}),
    };
  });
  // for a venue with no crowd history from this same entry
  // (advisorFacts.buildTodayProjection).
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
  // At 1 AM on a Sunday a bar listed until 2 AM on Saturday nights is open, and today
  // here is Sunday, which its listing may have shut.
  if (fit.listed && advisorFacts.nightTailHours(fit.listed, localDay).includes(localHour)) {
    today = { ...today, nightInProgress: true };
  }
  // THE SMALL HOURS, midnight to 5 AM on the venue's clock (recheck,
  // 2026-11-06). Roost reads this so "tomorrow" asked then may be the coming
  // daytime, when the calendar's tomorrow is a day the venue is shut on
  // (routes/advisor.js shutDayAnswer). The tile does not read it. A half-hour
  // offset can hold it up to thirty minutes past 5 AM, the life of this
  // hour's entry (THE CLOCK IN THE KEY above cacheClock).
  if (localHour < 5) today = { ...today, smallHours: true };
  // The words the card and the Biggest tile use: 'evening' when every day
  // ahead is read on evening hours, 'day' when any is not.
  const scanned = scans.filter((s) => s.length);
  const peakWindow = scanned.length
    ? (scanned.every((s) => scanWindow(s) === 'evening') ? 'evening' : 'day')
    : (fit.kind === 'day' ? 'day' : 'evening');

  const result = {
    available: true,
    venue: { name: venue.name, placeId: venue.place_id },
    now: { score: current.score, label: current.label, method: current.predictionMethod || (current.dataSourcesUsed?.includes('ml_model') ? 'ml' : 'rule_engine') },
    // `baselineScore` is a SERVE-PATH field, dropped here exactly as
    // routes/crowd.js drops it from the consumer card: it is the number
    // orderingAxis ranks on, and publishing it invites a client to re-derive
    // an ordering of its own beside the one the server already decided. The
    // published level per hour is the model's, which is what these bars are.
    todayHourly: todayHourly.map(({ baselineScore, ...bar }) => bar),
    week,
    // Today's peak on today's hours, for "Tonight's Peak" (or "Today's").
    today,
    // 'evening' when every day ahead was read on evening hours, else 'day',
    // so the card and the Biggest tile say "evening" and "night" only then.
    peakWindow,
    // Roost answers a venue with no crowd history from this week and from `today` only
    // for the first two (advisorFacts.projectionFacts).
    scanFrom: fit.listed ? 'hours' : (fit.kind ? 'kind' : 'default'),
    // The dashboard prints it under every bar of the strip as "Flock crowd model v...",
    // and the current hour's qualifiers describe that hour's arithmetic, not the strip's.
    model: current.modelVersion ? String(current.modelVersion).split('+')[0] : null,
    // Which arithmetic made the dial's number when a serving switch changed it
    // (crowdEngine.describeServedArithmetic).
    ...(crowdEngine.describePublishedArithmetic(current)
      ? { numberSource: crowdEngine.describePublishedArithmetic(current) }
      : {}),
    generatedAt: new Date().toISOString(),
  };
  cacheSet(`intel:${placeId}:${clockKey}`, result, { utcOffsetMinutes: venue.utcOffsetMinutes, timeZone: venue.timeZone });
  return result;
}

// `ctx` is the venue_profiles row (google_place_id, verified). Answers the
// published result, BUDGET_EXCEEDED when the shared Places budget refused the
// lookup, or null when the venue is not linked and verified or the listing
// could not be read.
async function venueIntelligence(ctx, userId) {
  // The cache is keyed by place id, so a check after cacheGet would hand an unverified
  // claimant the verified owner's forecast (the gate note above unverifiedReason).
  if (!ctx?.google_place_id || !ctx.verified) return null;
  const placeId = ctx.google_place_id;
  // The hour is in the key because `now` below is an hour-granular score:
  // see THE CLOCK IN THE KEY above cacheClock.
  const clockKey = cacheClock();
  const cached = cacheGet(`intel:${placeId}:${clockKey}`);
  // A forecast built before the venue's own midnight is yesterday's
  // (dayTurned above): it is built again, under the same key.
  if (cached && !dayTurned(`intel:${placeId}:${clockKey}`)) return cached;
  // A finished result, or a build already under way for this venue and hour: ONE BUILD
  // FOR THE THREE THAT ASK AT ONCE.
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
  // Only a result is kept: a refused or failed lookup is asked again next
  // time, as it always was.
  if (!result || result === BUDGET_EXCEEDED) intelCache.delete(key);
  return result;
}

// GET /api/venue-dashboard/intelligence — the owner's own forecast
router.get('/intelligence', requirePro, async (req, res) => {
  try {
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      // No control on the venue side writes google_place_id (onboarding requires one, so
      // this is an API-made or legacy row), and "Edit Profile" is a consumer screen.
      return res.json({ available: false, reason: 'No Google listing is linked to this venue yet, so forecasts are off. Write to social@flockcorp.com to link one.' });
    }
    if (!ctx.verified) return res.json({ available: false, unverified: true, reason: unverifiedReason(ctx) });

    const result = await venueIntelligence(ctx, req.user.id);
    if (result === BUDGET_EXCEEDED) return budgetRefusal(res, req.user.id);
    // The two above it (no listing, unverified) are settled, and a retry button under a
    // settled fact is a button that lies.
    if (!result) return res.json({ available: false, code: 'lookup_failed', reason: 'Could not reach your Google listing right now' });
    res.json(result);
  } catch (err) {
    console.error('Venue intelligence error:', err);
    res.status(500).json({ error: 'Failed to build venue intelligence' });
  }
});

// Bars, clubs and restaurants compare against whichever of those three the listing
// carries, as they always have.
const STRIP_NIGHTLIFE_TYPES = ['bar', 'night_club', 'restaurant'];
// Nearly every listing carries some of them, they say nothing about what a place competes
// as, and searchNearby does not take them as a filter.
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

// Each day is now read on hours the venue keeps: * its own opening hours, when its Google
// listing has them.
const DAYTIME_TYPES = new Set([
  'cafe', 'coffee_shop', 'coffee_stand', 'coffee_roastery', 'tea_house', 'juice_shop', 'acai_shop',
  'bakery', 'bagel_shop', 'donut_shop', 'breakfast_restaurant', 'brunch_restaurant',
  'cafeteria', 'deli', 'sandwich_shop', 'cat_cafe', 'dog_cafe',
]);
const EVENING_FIRST_HOUR = 17;
// The day, for a daytime kind with no hours listed: 6 AM to 5 PM, the hours
// before the evening this card read for everyone.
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

/**
 * The hours one weekday is read on, in clock order: [{ h, next }], `next` for the small
 * hours after midnight that carry its night on.
 */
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

// The one forecast run that covers a day's hours: from its first hour to its
// last, a split day's gap included (scanEntries leaves the gap out).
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

// The peak of those bars on the one ordering axis (crowdEngine.orderingAxis),
// the first of equals, or null.
function peakOf(entries) {
  if (!entries.length) return null;
  const rank = crowdEngine.orderingAxis(entries.map((e) => e.bar)).valueOf;
  let at = 0;
  entries.forEach((e, i) => { if (rank(e.bar) > rank(entries[at].bar)) at = i; });
  return entries[at];
}

// GET /api/venue-dashboard/strip — you vs the venues around you, tonight for
// bars, clubs and restaurants and over the whole day for any other kind of
// place (stripPeakWindow).
router.get('/strip', requirePro, async (req, res) => {
  try {
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      return res.json({ available: false, reason: 'No Google listing is linked to this venue yet, so the strip view is off. Write to social@flockcorp.com to link one.' });
    }
    if (!ctx.verified) return res.json({ available: false, unverified: true, reason: unverifiedReason(ctx) });
    // The hour is in the key because `you` and every competitor row below carry a
    // current-hour score: see THE CLOCK IN THE KEY above cacheClock.
    const clockKey = cacheClock();
    const cached = cacheGet(`strip:${ctx.google_place_id}:${clockKey}`);
    if (cached) return res.json(cached);
    if (!GOOGLE_KEY) return res.json({ available: false, reason: 'Search unavailable right now' });

    const me = await fetchVenueBasics(ctx.google_place_id, req.user.id);
    if (me === BUDGET_EXCEEDED) return budgetRefusal(res, req.user.id);
    if (!me?.location) return res.json({ available: false, reason: 'Could not reach your Google listing right now' });

    // Same-category venues within walking distance. Decided before the search
    // is charged, so a listing with no kind to compare buys no search.
    const includedTypes = stripComparisonTypes(me);
    if (!includedTypes) {
      return res.json({
        available: false,
        reason: 'Your Google listing does not say what kind of place this is, so there is nothing to compare it against.',
      });
    }
    // searchNearby is a second paid call — charge it separately.
    if (!allowPlacesSearch(req.user.id)) return budgetRefusal(res, req.user.id);
    const nearbyRes = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': GOOGLE_KEY,
        // places.timeZone: Nearby Search Pro, the tier of utcOffsetMinutes, so free on
        // this Enterprise mask; same reason as the owner's own lookup.
        'X-Goog-FieldMask': 'places.id,places.displayName,places.types,places.location,places.priceLevel,places.rating,places.userRatingCount,places.currentOpeningHours,places.utcOffsetMinutes,places.timeZone',
      },
      body: JSON.stringify({
        includedTypes,
        maxResultCount: 8,
        locationRestriction: {
          circle: { center: { latitude: me.location.latitude, longitude: me.location.longitude }, radius: 1500 },
        },
      }),
      signal: upstreamSignal('places'), // an earlier change
    });
    // The verdict is read from the RESPONSE as well as from the body.
    let nearby = null;
    try { nearby = await nearbyRes.json(); } catch { /* not JSON: handled below */ }

    // (Same rule routes/publicCrowd.js already follows for its two searches, and
    // the same one fetchVenueBasics above follows for the owner's own listing.)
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
      // Each venue is scored on ITS OWN wall clock (same contract as
      // routes/crowd.js), not Railway's UTC. Competitors sit beside `me` so
      // they share a zone in practice, but reading the offset per venue keeps
      // this correct regardless, and lets trueEventInstant land the event
      // window on the real instant. Server clock is the fallback when Google
      // gave us no offset. The zone first, when Google sent one.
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
      // Same rule as the dial on /intelligence: the row's number and its peak agree on
      // whether the venue has a curve (mlPredictor.agreeWithStrip).
      const current = await mlPredictor.agreeWithStrip(scored, hours, v, weather, scoreTime);
      const peak = hours.reduce((a, b) => (b.score > a.score ? b : a), { score: -1 });
      return {
        name: v.name,
        score: current.score,
        label: current.label,
        peakScore: peak.score ?? null,
        peakHour: peak.hour ?? null,
        // A rule-engine row is a CATEGORY PRIOR — the same figure for every same-category
        // venue — and dressing one as a model reading is exactly how the strip lies.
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
      // Rows below the gap still show their numbers — the numbers are honest — they just
      // carry no ranking sentence.
      competitors: scored.map((c) => ({ ...c, orderingClaim: stripOrderingClaim(you, c) })),
      // Published so the dashboard can say WHY two venues are not ranked
      // instead of leaving a gap the owner reads as a bug.
      orderingMinGap: STRIP_ORDERING_MIN_GAP,
      // 'evening' or 'day': the hours every peak above was read from, so the
      // dashboard's words ("tonight", "today") match the numbers.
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

// ─── THE STRIP HEDGE ─────────────────────────────────────────────────────────
const STRIP_ORDERING_MIN_GAP = 25;

// 'busier' / 'quieter' = the competitor relative to you.
function stripPeakMethod(row) {
  return typeof row.peakLiveReadings === 'boolean' ? row.peakMethod : row.method;
}

function stripOrderingClaim(you, competitor) {
  if (!you || !competitor) return null;
  if (stripPeakMethod(you) !== 'ml' || stripPeakMethod(competitor) !== 'ml') return null;
  // == null before Number(): Number(null) is 0, and "no peak" scored as
  // "empty" would claim 'quieter' about a venue nothing was measured for.
  if (you.peakScore == null || competitor.peakScore == null) return null;
  const mine = Number(you.peakScore);
  const theirs = Number(competitor.peakScore);
  if (!Number.isFinite(mine) || !Number.isFinite(theirs)) return null;
  const gap = theirs - mine;
  if (Math.abs(gap) < STRIP_ORDERING_MIN_GAP) return null;
  return gap > 0 ? 'busier' : 'quieter';
}

// None of these three routes may ever take requireVenueTier (pinned as source text by
// __tests__/ownerBusyReports .test.js).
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

// GET /api/venue-dashboard/busy-now — what users currently see from you.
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

// POST /api/venue-dashboard/busy-now { percent }
router.post('/busy-now', [
  scalarOnly(body('percent'), 'percent').isInt({ min: 0, max: 100 }).withMessage('percent must be a whole number from 0 to 100'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const ctx = await getVenueCtx(req.user.id);
    if (!ctx?.google_place_id) {
      return res.status(400).json({ error: 'No Google listing is linked to this venue yet. Write to social@flockcorp.com to link one.' });
    }
    if (!ctx.verified) {
      return res.status(403).json({ error: liveNumberRefusal(ctx) });
    }

    // Same shape routes/safety.js an earlier change and routes/feedback.js an earlier change use
    // for the same bug, down to the one-argument hashtext('domain:id') lock
    // form: a serialised read-then-write per user, with a distinct namespace
    // string so it collides with nothing else. A CTE would NOT have fixed this
    // — under READ COMMITTED both transactions still read a snapshot taken
    // before either insert, and there is no counter row here to take a row
    // lock on, because the table is an append-only log.
    const client = await pool.connect();
    let inserted;
    let refusal = null;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('owner_busy:' || $1::text))", [String(req.user.id)]);

      // wait_seconds: how long until the newest reading is a minute old, which is when
      // the next one is allowed.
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

      // The rollback path below is for real failures.
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    if (refusal) return res.status(refusal.status).json(refusal.body);

    // The capture never blocks and never fails this response — a missing source stores
    // NULLs.
    if (inserted?.id != null) {
      ownerReportContext
        .captureOwnerReportContext(inserted.id, { placeId: ctx.google_place_id, userId: req.user.id })
        .catch(() => { /* capture never rejects; belt and braces */ });
    }
    const state = await ownerBusyState(ctx.google_place_id);
    // Same shape as the GET, attribution included: the dashboard replaces its
    // whole busy-now state with this response.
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

    // Cached on the same 60-minute clock as /intelligence and /strip, through the same
    // two helpers, keyed the same way.
    const weekKey = `week:${placeId}:${req.user.id}`;
    const cached = cacheGet(weekKey);
    if (cached) return res.json(cached);

    // Four aggregates, one venue, fourteen days. Week-over-week comes from one
    // scan per table with FILTER rather than two round trips.
    const [votes, feedback, reviews, readings] = await Promise.all([
      pool.query(
        `SELECT COUNT(DISTINCT flock_id) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS this_week,
                COUNT(DISTINCT flock_id) FILTER (WHERE created_at < NOW() - INTERVAL '7 days')::int AS last_week
           FROM venue_votes
          WHERE venue_id = $1 AND created_at >= NOW() - INTERVAL '14 days'`,
        [placeId]
      ),
      pool.query(
        // verified = true — the same restriction every other reader of this
        // table carries (routes/crowd.js, the export): unverified reports move
        // no number anyone sees, including this one.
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
        // The other four apply this constant and its own comment says it exists so the
        // rule is "one constant and not four hand-copied clauses".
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
        // "Your own live numbers": the readings THIS account posted, and only while it is
        // the place's verified, unbanned owner.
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

    // This is the one field on this panel that is an average of what IDENTIFIABLE PEOPLE
    // said, published to a party who can put names to them.
    const reporters = feedback.rows[0]?.reporters ?? 0;
    const avgLevelShown = reporters >= crowdEngine.MIN_CALIBRATION_REPORTERS;
    const avgLevelValue = (avgLevelShown && feedback.rows[0]?.avg_level != null)
      ? coarsenLevel(feedback.rows[0].avg_level)
      : null;

    const result = {
      available: true,
      windowDays: 7,
      // A count of FLOCKS, not of votes: five friends voting in one group is
      // one group considering you.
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
        // Never the reporter COUNT itself — that is the number the floor is hiding
        // behind, and "2 of 3 reporters" re-identifies just as well as the average does.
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

// The view window is process-wide state, so a test that cannot reset it or see its bound
// is a test that can only assert the happy path.
module.exports.__test = {
  recentPromotionViews,
  claimPromotionViews,
  VIEW_DEDUPE_MS,
  VIEW_DEDUPE_MAX,
  // The strip hedge (__tests__/stripHedge.test.js): the claim rule and its
  // threshold, so the test asserts the shipped arithmetic, not a copy.
  stripOrderingClaim,
  STRIP_ORDERING_MIN_GAP,
  // The live number's one-a-minute wording (__tests__/ownerSurfaceHardening.test.js).
  oneAMinuteRefusal,
  // What the strip compares a venue against, and over which hours
  // (__tests__/stripComparisonSet.test.js).
  stripComparisonTypes,
  stripPeakWindow,
  STRIP_PEAK_WINDOWS,
  // The owner's forecast cache, so a test can hold an entry's clock
  // (__tests__/lastNightVerdict.test.js).
  intelCache,
};
