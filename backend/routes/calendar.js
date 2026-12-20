const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
// Shape before content — see validators/shape.js.
const { scalarOnly } = require('../validators/shape');

const router = express.Router();

// Every column this router writes is narrow and typed — title VARCHAR(120) NOT
// NULL, venue VARCHAR(200), time_label VARCHAR(20), color VARCHAR(30),
// event_date DATE — and every validator below coerces its value before testing
// it. So `{"title": ["<b>x</b>"]}` satisfied isLength({ max: 120 }), stayed an
// array in req.body, and reached node-postgres as a text[] parameter for a
// VARCHAR column: a 500 for a body shape the caller picks. `{"date": ["..."]}`
// was worse in kind, because `date.slice(0, 10)` is Array.prototype.slice on an
// array, which returns the array unchanged and hands it to a DATE column.
const MAX_EVENT_ID = 2147483647;
const eventId = () => param('id').isInt({ min: 1, max: MAX_EVENT_ID }).withMessage('Invalid event id');
router.use(authenticate);

// validator's isISO8601() is NON-STRICT by default: it checks the SHAPE of an ISO string,
// not whether the day it names exists.
const CAL_DATE_RE = /^(?:(\d{4})-(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2}))(?:[T ][\s\S]*)?$/;
function toCalendarDate(value) {
  if (typeof value !== 'string') return null;
  const m = CAL_DATE_RE.exec(value.trim());
  if (!m) return null;
  const hyphenated = m[1] !== undefined;
  const [y, mo, d] = hyphenated ? [m[1], m[2], m[3]] : [m[4], m[5], m[6]];
  const [year, month, day] = [Number(y), Number(mo), Number(d)];
  if (year < 1000) return null;
  // Date.UTC, not the local constructor: this is an existence check on a
  // calendar day, and it must not depend on the server's timezone.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return hyphenated ? `${y}-${mo}-${d}` : `${y}${mo}${d}`;
}
const isCalendarDate = (value) => toCalendarDate(value) !== null;

// Shape guard first (a number is a scalar and still breaks a string method, so the type
// has to be settled too), then the day check, then the canonicalising sanitizer.
const calendarDate = (chain, label) =>
  scalarOnly(chain, label)
    .trim()
    .custom(isCalendarDate).withMessage(`Enter a real ${label} (YYYY-MM-DD)`)
    .customSanitizer(toCalendarDate);

// A day with an early dinner and a late show rendered them backwards, and the client does
// not re-sort — App.js's getEventsForDate only filters.
const minutesOfDay = (label) => {
  const m = /^(\d{1,2}):(\d{2})\s*([AaPp])\.?[Mm]\.?$/.exec(String(label || '').trim())
    || /^(\d{1,2}):(\d{2})$/.exec(String(label || '').trim());
  if (!m) return null;
  const minutes = Number(m[2]);
  let hour = Number(m[1]);
  if (m[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  } else if (hour > 23) return null;
  if (minutes > 59) return null;
  return hour * 60 + minutes;
};

// Same day: timed plans in clock order, then anything whose label is not a time ("TBD",
// ""), which belongs at the end of the day rather than the start.
const byDayThenTime = (a, b) => {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const ta = minutesOfDay(a.time);
  const tb = minutesOfDay(b.time);
  if (ta === null && tb === null) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  return ta - tb;
};

// calendar_events table lives in migrations/003 — route-owned DDL raced the
// migration runner on fresh deployments (see REVIEW-ROUND5).

// node-postgres parses a DATE (oid 1082) with pg-types' parser, which builds `new
// Date(year, month - 1, day)` — LOCAL midnight.
const pad2 = (n) => String(n).padStart(2, '0');
const dateOnly = (v) => (typeof v === 'string'
  ? v.slice(0, 10)
  : `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`);

const rowToEvent = (r) => ({
  id: r.id,
  title: r.title,
  venue: r.venue || 'TBD',
  date: dateOnly(r.event_date),
  time: r.time_label || '',
  color: r.color || null,
  // A personal calendar entry is one person's: this is not read from a column and nothing
  // writes one.
  members: 1,
});

// rowToEvent keeps six columns; the table has nine.
const CALENDAR_MAX_EVENTS = 1000;

// GET /api/calendar?start=YYYY-MM-DD&end=YYYY-MM-DD — the signed-in user's events
router.get('/', [
  calendarDate(query('start').optional({ nullable: true }), 'start date'),
  calendarDate(query('end').optional({ nullable: true }), 'end date'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { start, end } = req.query;
    // Each bound now stands on its own.
    const conditions = ['user_id = $1'];
    const params = [req.user.id];
    if (start) { params.push(start); conditions.push(`event_date >= $${params.length}`); }
    if (end) { params.push(end); conditions.push(`event_date <= $${params.length}`); }
    const result = await pool.query(
      `SELECT id, title, venue, event_date, time_label, color FROM (
         SELECT id, title, venue, event_date, time_label, color
           FROM calendar_events
          WHERE ${conditions.join(' AND ')}
          ORDER BY event_date DESC, id DESC
          LIMIT ${CALENDAR_MAX_EVENTS}
       ) AS recent
       ORDER BY event_date, time_label`,
      params
    );
    res.json(result.rows.map(rowToEvent).sort(byDayThenTime));
  } catch (err) {
    console.error('Calendar list error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// What the create and edit chains answer, one wording for both.
const TITLE_REQUIRED = 'Title is required';
const TITLE_TOO_LONG = 'Keep the title under 120 characters';
const TIME_TOO_LONG = 'Keep the time under 20 characters';
const COLOR_TOO_LONG = 'Keep the color under 30 characters';

// POST /api/calendar — create an event
router.post('/', [
  scalarOnly(body('title'), 'title').trim().notEmpty().withMessage(TITLE_REQUIRED).isLength({ max: 120 }).withMessage(TITLE_TOO_LONG),
  calendarDate(body('date'), 'date'),
  scalarOnly(body('venue').optional({ nullable: true }), 'venue').trim().isLength({ max: 200 }).withMessage('Keep the place under 200 characters'),
  scalarOnly(body('time').optional({ nullable: true }), 'time').trim().isLength({ max: 20 }).withMessage(TIME_TOO_LONG),
  scalarOnly(body('color').optional({ nullable: true }), 'color').trim().isLength({ max: 30 }).withMessage(COLOR_TOO_LONG),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { title, date, venue, time, color } = req.body;
    const result = await pool.query(
      `INSERT INTO calendar_events (user_id, title, venue, event_date, time_label, color)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [req.user.id, title, venue || null, date, time || null, color || null]
    );
    res.status(201).json(rowToEvent(result.rows[0]));
  } catch (err) {
    console.error('Calendar create error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// PUT /api/calendar/:id — update own event
router.put('/:id', [
  eventId(),
  scalarOnly(body('title').optional({ nullable: true }), 'title').trim().notEmpty().withMessage(TITLE_REQUIRED).isLength({ max: 120 }).withMessage(TITLE_TOO_LONG),
  calendarDate(body('date').optional({ nullable: true }), 'date'),
  scalarOnly(body('venue').optional({ nullable: true }), 'venue').trim().isLength({ max: 200 }).withMessage('Keep the place under 200 characters'),
  scalarOnly(body('time').optional({ nullable: true }), 'time').trim().isLength({ max: 20 }).withMessage(TIME_TOO_LONG),
  scalarOnly(body('color').optional({ nullable: true }), 'color').trim().isLength({ max: 30 }).withMessage(COLOR_TOO_LONG),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const { title, date, venue, time, color } = req.body;
    const result = await pool.query(
      `UPDATE calendar_events SET
         title = COALESCE($1, title),
         event_date = COALESCE($2, event_date),
         venue = COALESCE($3, venue),
         time_label = COALESCE($4, time_label),
         color = COALESCE($5, color),
         updated_at = NOW()
       WHERE id = $6 AND user_id = $7 RETURNING *`,
      [title || null, date || null, venue ?? null, time ?? null, color ?? null, req.params.id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }
    res.json(rowToEvent(result.rows[0]));
  } catch (err) {
    console.error('Calendar update error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// DELETE /api/calendar/:id — delete own event
router.delete('/:id', [eventId()], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    const result = await pool.query(
      'DELETE FROM calendar_events WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('Calendar delete error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;

// `toCalendarDate` is exported beside it so the day-existence rule can be checked without
// a round trip.
module.exports.__rowToEvent = rowToEvent;
module.exports.__toCalendarDate = toCalendarDate;
