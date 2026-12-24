const express = require('express');
const { body, param, query } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
// Shape before content — see validators/shape.js.
const { scalarOnly, rejectInvalid } = require('../validators/shape');

const router = express.Router();

// Scalars only: an array passes isLength and would be a 500 at the column.
const MAX_EVENT_ID = 2147483647;
const eventId = () => param('id').isInt({ min: 1, max: MAX_EVENT_ID }).withMessage('Invalid event id');
router.use(authenticate);

// isISO8601() checks the shape, not whether the day exists.
const CAL_DATE_RE = /^(?:(\d{4})-(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2}))(?:[T ][\s\S]*)?$/;
function toCalendarDate(value) {
  if (typeof value !== 'string') return null;
  const m = CAL_DATE_RE.exec(value.trim());
  if (!m) return null;
  const hyphenated = m[1] !== undefined;
  const [y, mo, d] = hyphenated ? [m[1], m[2], m[3]] : [m[4], m[5], m[6]];
  const [year, month, day] = [Number(y), Number(mo), Number(d)];
  if (year < 1000) return null;
  // Date.UTC, so the server's timezone does not matter.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return hyphenated ? `${y}-${mo}-${d}` : `${y}${mo}${d}`;
}
const isCalendarDate = (value) => toCalendarDate(value) !== null;

// The type, then the day, then the canonical form.
const calendarDate = (chain, label) =>
  scalarOnly(chain, label)
    .trim()
    .custom(isCalendarDate).withMessage(`Enter a real ${label} (YYYY-MM-DD)`)
    .customSanitizer(toCalendarDate);

// The client does not sort, so an early dinner has to come before a late show here.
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

// "TBD" and blank go to the end of the day.
const byDayThenTime = (a, b) => {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const ta = minutesOfDay(a.time);
  const tb = minutesOfDay(b.time);
  if (ta === null && tb === null) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  return ta - tb;
};

// node-postgres builds a DATE as local midnight.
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
  // A personal entry is one person's.
  members: 1,
});

// rowToEvent keeps six columns; the table has nine.
const CALENDAR_MAX_EVENTS = 1000;

router.get('/', [
  calendarDate(query('start').optional({ nullable: true }), 'start date'),
  calendarDate(query('end').optional({ nullable: true }), 'end date'),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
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

router.post('/', [
  scalarOnly(body('title'), 'title').trim().notEmpty().withMessage(TITLE_REQUIRED).isLength({ max: 120 }).withMessage(TITLE_TOO_LONG),
  calendarDate(body('date'), 'date'),
  scalarOnly(body('venue').optional({ nullable: true }), 'venue').trim().isLength({ max: 200 }).withMessage('Keep the place under 200 characters'),
  scalarOnly(body('time').optional({ nullable: true }), 'time').trim().isLength({ max: 20 }).withMessage(TIME_TOO_LONG),
  scalarOnly(body('color').optional({ nullable: true }), 'color').trim().isLength({ max: 30 }).withMessage(COLOR_TOO_LONG),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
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

router.put('/:id', [
  eventId(),
  scalarOnly(body('title').optional({ nullable: true }), 'title').trim().notEmpty().withMessage(TITLE_REQUIRED).isLength({ max: 120 }).withMessage(TITLE_TOO_LONG),
  calendarDate(body('date').optional({ nullable: true }), 'date'),
  scalarOnly(body('venue').optional({ nullable: true }), 'venue').trim().isLength({ max: 200 }).withMessage('Keep the place under 200 characters'),
  scalarOnly(body('time').optional({ nullable: true }), 'time').trim().isLength({ max: 20 }).withMessage(TIME_TOO_LONG),
  scalarOnly(body('color').optional({ nullable: true }), 'color').trim().isLength({ max: 30 }).withMessage(COLOR_TOO_LONG),
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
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

router.delete('/:id', [eventId()], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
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

module.exports.__rowToEvent = rowToEvent;
module.exports.__toCalendarDate = toCalendarDate;
