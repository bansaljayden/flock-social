'use strict';
// How often a friend group went out in the month before Flock and in the last month. Asked once of
// everybody.
const pool = require('../config/database');

const MAX_COUNT = 99;
const PUT_OFF_DAYS = 7;
const MAX_PUT_OFFS = 2;

// FLOCK_SURVEY is exactly "on".
const surveyOn = () => process.env.FLOCK_SURVEY === 'on';

// Role 'user' and not banned, as on the console's People card.
const MAY_ANSWER = "u.role = 'user' AND u.is_banned IS NOT TRUE";
// Only these can compare a month with Flock to the month before it.
const HAD_A_MONTH = "s.answered_at >= u.created_at + INTERVAL '1 month'";

async function surveyState(userId, db = pool) {
  if (!surveyOn()) return { state: 'closed', ask: false };
  const r = await db.query(
    `SELECT (${MAY_ANSWER}) AS may_answer, s.answered_at,
            (s.put_off_at IS NULL
             OR (s.put_off_times < ${MAX_PUT_OFFS}
                 AND s.put_off_at < NOW() - INTERVAL '${PUT_OFF_DAYS} days')) AS due
       FROM users u LEFT JOIN outing_survey s ON s.user_id = u.id
      WHERE u.id = $1`,
    [userId]
  );
  const row = r.rows[0];
  if (!row || !row.may_answer) return { state: 'closed', ask: false };
  if (row.answered_at) return { state: 'answered', ask: false };
  return { state: 'open', ask: row.due === true };
}

// False when the account may not answer, or already has and this is not said to be a change.
async function saveAnswer(userId, before, lastMonth, again = false, db = pool) {
  if (!surveyOn()) return false;
  const r = await db.query(
    `INSERT INTO outing_survey (user_id, before_count, last_month_count, answered_at)
     SELECT u.id, $2, $3, NOW() FROM users u WHERE u.id = $1 AND ${MAY_ANSWER}
     ON CONFLICT (user_id) DO UPDATE
        SET before_count = EXCLUDED.before_count,
            last_month_count = EXCLUDED.last_month_count,
            answered_at = EXCLUDED.answered_at
      WHERE outing_survey.answered_at IS NULL OR $4::boolean
     RETURNING user_id`,
    [userId, before, lastMonth, again === true]
  );
  return r.rows.length === 1;
}

async function putOff(userId, db = pool) {
  if (!surveyOn()) return;
  await db.query(
    `INSERT INTO outing_survey (user_id, put_off_at, put_off_times)
     SELECT u.id, NOW(), 1 FROM users u WHERE u.id = $1 AND ${MAY_ANSWER}
     ON CONFLICT (user_id) DO UPDATE
        SET put_off_at = NOW(), put_off_times = outing_survey.put_off_times + 1
      WHERE outing_survey.answered_at IS NULL AND outing_survey.put_off_times < ${MAX_PUT_OFFS}`,
    [userId]
  );
}

// Counts only, never a person.
async function surveyResults(db = pool) {
  const [able, pairs, month] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS n FROM users u WHERE ${MAY_ANSWER}`),
    db.query(
      `SELECT s.before_count AS before, s.last_month_count AS last_month, COUNT(*)::int AS people
         FROM outing_survey s JOIN users u ON u.id = s.user_id
        WHERE s.answered_at IS NOT NULL AND ${MAY_ANSWER}
        GROUP BY 1, 2 ORDER BY 1, 2`
    ),
    db.query(
      `SELECT COUNT(*)::int AS answered, ROUND(AVG(s.before_count), 1)::float AS before,
              ROUND(AVG(s.last_month_count), 1)::float AS last_month
         FROM outing_survey s JOIN users u ON u.id = s.user_id
        WHERE ${HAD_A_MONTH} AND ${MAY_ANSWER}`
    ),
  ]);
  const out = { on: surveyOn(), asked: able.rows[0].n, answered: 0, more: 0, same: 0, fewer: 0, averageBefore: null, averageLastMonth: null, hadAMonth: month.rows[0], pairs: pairs.rows };
  let before = 0;
  let last = 0;
  for (const p of pairs.rows) {
    out.answered += p.people;
    before += p.before * p.people;
    last += p.last_month * p.people;
    if (p.last_month > p.before) out.more += p.people;
    else if (p.last_month < p.before) out.fewer += p.people;
    else out.same += p.people;
  }
  if (out.answered > 0) {
    out.averageBefore = Math.round((before / out.answered) * 10) / 10;
    out.averageLastMonth = Math.round((last / out.answered) * 10) / 10;
  }
  return out;
}

module.exports = { surveyState, saveAnswer, putOff, surveyResults, MAX_COUNT, MAX_PUT_OFFS };
