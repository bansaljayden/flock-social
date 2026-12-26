'use strict';

// window, the parts three files have to agree on.

const DEFAULT_LEAD_HOURS = 3;
const MIN_LEAD_HOURS = 1;
const MAX_LEAD_HOURS = 24;

// How long before the plan the question is asked.
function reconfirmLeadHours() {
  const raw = process.env.FLOCK_RECONFIRM_LEAD_HOURS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_LEAD_HOURS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_LEAD_HOURS;
  const whole = Math.round(n);
  if (whole < MIN_LEAD_HOURS || whole > MAX_LEAD_HOURS) return DEFAULT_LEAD_HOURS;
  return whole;
}

// Open, deadline, and the count over BOTH rosters.
const MEMBER_CAN_ANSWER =
  'NOT EXISTS (SELECT 1 FROM users bu WHERE bu.id = flock_members.user_id AND bu.is_banned IS TRUE)';
const RECONFIRM_STATE_SQL = `SELECT
     (f.reconfirm_opened_at IS NOT NULL AND f.status = 'confirmed'
        AND f.event_time > (NOW() AT TIME ZONE 'UTC')) AS open,
     f.event_time AS deadline,
     (SELECT COUNT(*) FROM flock_members
       WHERE flock_id = f.id AND status = 'accepted' AND reconfirmed_at IS NOT NULL
         AND reconfirmed_at >= f.reconfirm_opened_at AND ${MEMBER_CAN_ANSWER})::int
   + (SELECT COUNT(*) FROM guest_rsvps
       WHERE flock_id = f.id AND status = 'in' AND COALESCE(is_hidden, false) = false
         AND reconfirmed_at IS NOT NULL AND reconfirmed_at >= f.reconfirm_opened_at)::int AS count,
     (SELECT COUNT(*) FROM flock_members
       WHERE flock_id = f.id AND status = 'accepted' AND ${MEMBER_CAN_ANSWER})::int
   + (SELECT COUNT(*) FROM guest_rsvps
       WHERE flock_id = f.id AND status = 'in' AND COALESCE(is_hidden, false) = false)::int AS total
   FROM flocks f WHERE f.id = $1`;

const CLOSED = Object.freeze({ open: false, deadline: null, count: 0, total: 0 });

const RECONFIRM_MEMBER_WRITE_SQL = `UPDATE flock_members fm SET reconfirmed_at = NOW()
     FROM flocks f
    WHERE fm.flock_id = $1 AND fm.user_id = $2 AND fm.status = 'accepted'
      AND f.id = fm.flock_id AND f.reconfirm_opened_at IS NOT NULL AND f.status = 'confirmed'
      AND f.event_time > (NOW() AT TIME ZONE 'UTC')
      AND (fm.reconfirmed_at IS NULL OR fm.reconfirmed_at < f.reconfirm_opened_at)
    RETURNING 1`;
const RECONFIRM_GUEST_WRITE_SQL = `UPDATE guest_rsvps g SET reconfirmed_at = NOW(), updated_at = NOW()
     FROM flocks f
    WHERE g.id = $1 AND g.flock_id = $2 AND g.status = 'in' AND COALESCE(g.is_hidden, false) = false
      AND f.id = g.flock_id AND f.reconfirm_opened_at IS NOT NULL AND f.status = 'confirmed'
      AND f.event_time > (NOW() AT TIME ZONE 'UTC')
      AND (g.reconfirmed_at IS NULL OR g.reconfirmed_at < f.reconfirm_opened_at)
    RETURNING 1`;

// "Did this person answer THIS window": the same rule the count applies, for a row a
// route already holds.
function answeredWindow(reconfirmedAt, openedAt) {
  if (!reconfirmedAt || !openedAt) return false;
  const a = new Date(reconfirmedAt).getTime();
  const o = new Date(openedAt).getTime();
  return Number.isFinite(a) && Number.isFinite(o) && a >= o;
}

// `run` is the query function (pool.query, or a checked-out client's), so a
// route can ask inside its own transaction.
async function reconfirmState(run, flockId) {
  const r = await run(RECONFIRM_STATE_SQL, [flockId]);
  const row = r && r.rows && r.rows[0];
  if (!row) return CLOSED;
  return {
    open: row.open === true,
    deadline: row.deadline || null,
    count: Number(row.count) || 0,
    total: Number(row.total) || 0,
  };
}

// For a tap on a question that is not open. `deadline` is the plan's own time.
function notOpenMessage(state) {
  const at = state && state.deadline ? new Date(state.deadline).getTime() : NaN;
  return at <= Date.now()
    ? 'The plan has already started, so this question has closed.'
    : 'Flock asks this in the last few hours before a plan. Nothing to answer yet.';
}

module.exports = {
  notOpenMessage,
  reconfirmLeadHours,
  reconfirmState,
  answeredWindow,
  RECONFIRM_STATE_SQL,
  RECONFIRM_MEMBER_WRITE_SQL,
  RECONFIRM_GUEST_WRITE_SQL,
  DEFAULT_LEAD_HOURS,
  MIN_LEAD_HOURS,
  MAX_LEAD_HOURS,
};
