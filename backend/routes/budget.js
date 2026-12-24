const express = require('express');
const { body, param } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');

const { pushIfOffline, pushAlways } = require('../services/pushHelper');
const { emitToFlockMembers } = require('../sockets/handlers');
const { scalarOnly, rejectInvalid } = require('../validators/shape');

const router = express.Router();
router.use(authenticate);

// Ids are INT4: a larger one would be a 500.
const INT4_MAX = 2147483647;

const reminderCooldowns = new Map();
const REMINDER_COOLDOWN_MS = 5 * 60 * 1000;
const REMINDER_SWEEP_INTERVAL_MS = 60 * 1000;
const REMINDER_MAX_ENTRIES = 10000;
let lastReminderSweep = 0;

// NUMERIC(8,2), so the only question is whether to show the cents.
const formatMoney = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

// The published ceiling is BANDED, never the raw MIN.
const CEILING_BANDS = [
  { from: 50, step: 10 },
  { from: 5, step: 5 },
  { from: 1, step: 1 },
];
const SUB_DOLLAR_CEILING = 0.01;

// Any flock of three sharers could work the split out.
const SKIP_COUNT_MIN_OTHERS = 3;
function publishableSkipCount(skipCount, totalMembers) {
  return (totalMembers - 1) >= SKIP_COUNT_MIN_OTHERS ? skipCount : null;
}

// Published once, when the budget settles: again after one more answer would show what that person
// can spend. So somebody who joins later cannot submit.
function settledCeiling(budgetLocked, cachedCeiling) {
  if (!budgetLocked) return null;
  return bandCeiling(cachedCeiling);
}

// Only people still in the plan count toward the three. routes/venues.js counts votes the same way.
const MEMBER_SUBMISSIONS = `budget_submissions bs
           JOIN flock_members bm ON bm.flock_id = bs.flock_id AND bm.user_id = bs.user_id
            AND bm.status = 'accepted'`;

// Present while the budget is open; a guest on a link can answer too (migration 071). Every
// threshold of three counts accounts only, or a throwaway guest could make the three.
const PRESENT_ANSWERS = `budget_submissions bs
           LEFT JOIN flock_members bm ON bm.flock_id = bs.flock_id AND bm.user_id = bs.user_id
            AND bm.status = 'accepted'
           LEFT JOIN guest_rsvps bg ON bg.id = bs.guest_rsvp_id AND bg.flock_id = bs.flock_id
            AND bg.status = 'in' AND COALESCE(bg.is_hidden, false) = false
           JOIN (SELECT 1) present ON (bm.id IS NOT NULL OR bg.id IS NOT NULL)`;

// Accepted members plus guests who are a visible 'in', as the roster shows.
const GUEST_ANSWERERS_SQL = `SELECT COUNT(*) AS total FROM guest_rsvps
   WHERE flock_id = $1 AND status = 'in' AND COALESCE(is_hidden, false) = false`;
// A banned member who never answered can never sign in to answer, so they are not waited for. One
// who answered before the ban counts on both sides.
const MEMBER_ANSWERERS_SQL = `SELECT COUNT(*) AS total FROM flock_members WHERE flock_id = $1 AND status = 'accepted'
   AND (NOT EXISTS (SELECT 1 FROM users bu WHERE bu.id = flock_members.user_id AND bu.is_banned IS TRUE)
        OR EXISTS (SELECT 1 FROM budget_submissions ba
                    WHERE ba.flock_id = flock_members.flock_id AND ba.user_id = flock_members.user_id))`;
async function answeringPopulation(run, flockId) {
  const memberResult = await run(MEMBER_ANSWERERS_SQL, [flockId]);
  const guestResult = await run(GUEST_ANSWERERS_SQL, [flockId]);
  const members = parseInt((memberResult.rows && memberResult.rows[0] && memberResult.rows[0].total) || 0);
  const guests = parseInt((guestResult.rows && guestResult.rows[0] && guestResult.rows[0].total) || 0);
  return { total: members + guests, members, guests };
}

// Who shared when it settled: a number that vanished when somebody left would say they had shared
// one. flockRef is a column named in this codebase, never request input.
const settledSharersOf = (flockRef) => `(SELECT COUNT(*) FROM budget_submissions bs
     WHERE bs.flock_id = ${flockRef} AND bs.skipped = false AND bs.user_id IS NOT NULL)`;
const SETTLED_SHARERS_SQL = `SELECT COUNT(*)::int AS n FROM budget_submissions bs
   WHERE bs.flock_id = $1 AND bs.skipped = false AND bs.user_id IS NOT NULL`;
async function settledCrowdHolds(run, flockId) {
  const r = await run(SETTLED_SHARERS_SQL, [flockId]);
  return Number((r && r.rows && r.rows[0] && r.rows[0].n) || 0) >= 3;
}
// For a reader that has not read the flock row (routes/billing.js).
const SETTLED_NUMBER_SHOWN_SQL = `SELECT f.budget_locked, f.budget_ceiling,
          (f.budget_locked IS TRUE AND ${settledSharersOf('f.id')} >= 3) AS shown
   FROM flocks f WHERE f.id = $1`;
async function settledNumberShown(run, flockId) {
  const r = await run(SETTLED_NUMBER_SHOWN_SQL, [flockId]);
  return !!(r && r.rows && r.rows[0] && r.rows[0].shown === true);
}
// Or null. An estimate bill serves this and never the stored figure, which in an old row can be one
// person's answer.
async function shownCeiling(run, flockId) {
  const r = await run(SETTLED_NUMBER_SHOWN_SQL, [flockId]);
  const row = r && r.rows && r.rows[0];
  if (!row || row.shown !== true) return null;
  return settledCeiling(row.budget_locked, row.budget_ceiling);
}

function bandCeiling(raw) {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? raw : parseFloat(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  for (const { from, step } of CEILING_BANDS) {
    if (n >= from) return Math.floor(n / step) * step;
  }
  return SUB_DOLLAR_CEILING;
}

function sweepReminderCooldowns(now) {
  if (now - lastReminderSweep < REMINDER_SWEEP_INTERVAL_MS && reminderCooldowns.size <= REMINDER_MAX_ENTRIES) return;
  lastReminderSweep = now;
  for (const [key, ts] of reminderCooldowns) {
    if (now - ts >= REMINDER_COOLDOWN_MS) reminderCooldowns.delete(key);
  }
  // Every entry lives as long, so the oldest is nearest to expiring.
  while (reminderCooldowns.size > REMINDER_MAX_ENTRIES) {
    reminderCooldowns.delete(reminderCooldowns.keys().next().value);
  }
}

// Both doors, member and guest, write their row and then run this under the flock's lock.
async function settleIfComplete(client, flockId) {
  const ceilingResult = await client.query(
    `SELECT MIN(amount) AS ceiling FROM ${PRESENT_ANSWERS}
     WHERE bs.flock_id = $1 AND skipped = false`,
    [flockId]
  );
  // Banded on the way in, so every reader of the cached column gets the band and never one person's
  // amount.
  const ceiling = bandCeiling(ceilingResult.rows[0].ceiling);

  // non_skip_count is members who shared; the other two count everyone present.
  const countResult = await client.query(
    `SELECT
       COUNT(*) AS total_submissions,
       COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count,
       COUNT(*) FILTER (WHERE skipped = true) AS skip_count
     FROM ${PRESENT_ANSWERS} WHERE bs.flock_id = $1`,
    [flockId]
  );
  const countRow = countResult.rows[0];

  // Read Committed snapshots each statement, so every caller holds the plan's row FOR UPDATE.
  const population = await answeringPopulation((q, p) => client.query(q, p), flockId);
  const totalMembers = population.total;

  // Once, with everybody in and at least three amounts: the last moment with no earlier number to
  // subtract. Later answers meet budget_locked and are refused.
  const everyoneAnswered = totalMembers > 0
    && parseInt(countRow.total_submissions) >= totalMembers;
  const settledNow = everyoneAnswered && parseInt(countRow.non_skip_count) >= 3 && !!ceiling;
  if (settledNow) {
    await client.query(
      'UPDATE flocks SET budget_locked = true, budget_ceiling = $2, updated_at = NOW() WHERE id = $1',
      [flockId, ceiling]
    );
  }
  return { ceiling, countRow, totalMembers, memberCount: population.members, settledNow };
}

// isReady means a number could be published, which the Lock button reads. The number itself goes
// out only with the answer that settled it.
function answerPayload({ countRow, ceiling, totalMembers, memberCount, settledNow }) {
  const submissionCount = parseInt(countRow.total_submissions);
  const skipCount = parseInt(countRow.skip_count);
  const nonSkipCount = parseInt(countRow.non_skip_count);
  const crowd = Number.isFinite(Number(memberCount)) ? Number(memberCount) : 0;
  return {
    ceiling: settledNow ? ceiling : null,
    submissionCount,
    totalMembers,
    isReady: nonSkipCount >= 3,
    skipCount: settledNow ? publishableSkipCount(skipCount, crowd) : null,
    budgetLocked: settledNow,
  };
}

// memberCount is who can make the three, so the app can say "no group number in a flock this size".
// Any member can read it off the flock.
async function emitAnswer(io, flockId, payload, memberCount) {
  if (!io) return;
  const members = Number.isFinite(Number(memberCount)) ? { memberCount: Number(memberCount) } : {};
  await emitToFlockMembers(io, flockId, 'budget_updated', { flockId, ...payload, ...members })
    .catch((e) => console.error('budget_updated fan-out failed:', e.message));
}

// Once per flock, after the response. `exceptUserId` is the member who just answered.
async function pushBudgetSet(io, flockId, ceiling, exceptUserId) {
  if (!ceiling) return;
  try {
    const flockNameResult = await pool.query('SELECT name FROM flocks WHERE id = $1', [flockId]);
    const flockName = flockNameResult.rows[0]?.name || 'Flock';
    const membersResult = exceptUserId != null
      ? await pool.query(
        "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
        [flockId, exceptUserId]
      )
      : await pool.query(
        "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
        [flockId]
      );
    await Promise.allSettled(
      membersResult.rows.map((m) => pushIfOffline(io, m.user_id,
        'Budget set!',
        `Group budget: up to $${formatMoney(ceiling)} for ${flockName}`,
        { type: 'budget_ready', flockId: String(flockId) }
      ))
    );
  } catch (pushErr) {
    console.error('Budget set push fan-out failed:', pushErr.message);
  }
}

router.post('/:flockId/submit',
  [
    param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'),
    // `["50"]` would reach a DECIMAL column, and `["false"]` would read as true.
    scalarOnly(body('amount').optional({ checkFalsy: true }), 'amount')
      .isFloat({ min: 0.01, max: 10000 }).withMessage('Amount must be between $0.01 and $10,000'),
    // isBoolean() accepts 'false' and '0', and `!!'false'` is true.
    scalarOnly(body('skipped').optional({ values: 'null' }), 'skip flag').isBoolean().toBoolean(),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;
      const { amount, skipped } = req.body;

      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      if (!skipped && (!amount || amount <= 0)) {
        return res.status(400).json({ error: 'Amount is required when not skipping' });
      }

      // One transaction under the flock's lock.
      const client = await pool.connect();
      let countRow;
      let ceiling;
      let totalMembers = 0;
      let memberCount = 0;
      let settledNow = false;
      try {
        await client.query('BEGIN');

        const flockCheck = await client.query(
          'SELECT budget_enabled, budget_locked, status FROM flocks WHERE id = $1 FOR UPDATE',
          [flockId]
        );
        if (flockCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Flock not found' });
        }
        if (flockCheck.rows[0].status === 'completed' || flockCheck.rows[0].status === 'cancelled') {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: 'This plan is finished and cannot accept budget submissions',
            code: 'FLOCK_CLOSED',
          });
        }
        if (!flockCheck.rows[0].budget_enabled) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Budget matching is not enabled for this flock' });
        }
        if (flockCheck.rows[0].budget_locked) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Budget has been locked' });
        }

        await client.query(
          `INSERT INTO budget_submissions (flock_id, user_id, amount, skipped, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (flock_id, user_id) DO UPDATE
           SET amount = $3, skipped = $4, updated_at = NOW()`,
          [flockId, userId, skipped ? null : amount, !!skipped]
        );

        ({ ceiling, countRow, totalMembers, memberCount, settledNow } = await settleIfComplete(client, flockId));

        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      const payload = answerPayload({ countRow, ceiling, totalMembers, memberCount, settledNow });
      const io = req.app.get('io');
      await emitAnswer(io, flockId, payload, memberCount);
      // What "a flock this size" is judged on.
      res.json({ submitted: true, ...payload, memberCount, userSubmitted: true });
      await pushBudgetSet(io, flockId, payload.ceiling, userId);
    } catch (err) {
      console.error('Budget submit error:', err);
      res.status(500).json({ error: 'Failed to submit budget' });
    }
  }
);

router.get('/:flockId',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // The count before the ceiling: the other way round, a third answer landing between the two
      // would reveal a number made from two.
      const countResult = await pool.query(
        `SELECT
           COUNT(*) AS total_submissions,
           COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count,
           COUNT(*) FILTER (WHERE skipped = true) AS skip_count
         FROM ${PRESENT_ANSWERS} WHERE bs.flock_id = $1`,
        [flockId]
      );

      const flockResult = await pool.query(
        'SELECT budget_enabled, budget_context, budget_locked, budget_ceiling, ghost_mode_enabled FROM flocks WHERE id = $1',
        [flockId]
      );
      if (flockResult.rows.length === 0) {
        return res.status(404).json({ error: 'Flock not found' });
      }
      const flock = flockResult.rows[0];
      const submissionCount = parseInt(countResult.rows[0].total_submissions);
      const nonSkipCount = parseInt(countResult.rows[0].non_skip_count);

      // As the settle counts them.
      const population = await answeringPopulation((q, p) => pool.query(q, p), flockId);
      const totalMembers = population.total;

      const userResult = await pool.query(
        'SELECT amount, skipped FROM budget_submissions WHERE flock_id = $1 AND user_id = $2',
        [flockId, userId]
      );
      const userSubmission = userResult.rows[0] || null;

      // Open: three present members who shared. Settled: the crowd it settled over, so somebody
      // leaving moves nothing (budgetCeilingReadParity.test.js).
      const isReady = flock.budget_locked
        ? await settledCrowdHolds((q, p) => pool.query(q, p), flockId)
        : nonSkipCount >= 3;

      const visibleCeiling = isReady ? settledCeiling(flock.budget_locked, flock.budget_ceiling) : null;
      // Published once, by the answer that settles it: members leave afterwards, and a change would
      // have a name attached.
      const visibleSkipCount = null;

      res.json({
        budgetEnabled: flock.budget_enabled,
        budgetContext: flock.budget_context,
        budgetLocked: flock.budget_locked,
        ceiling: visibleCeiling,
        submissionCount,
        totalMembers,
        memberCount: population.members,
        isReady,
        skipCount: visibleSkipCount,
        userSubmitted: !!userSubmission,
        userAmount: userSubmission && !userSubmission.skipped ? parseFloat(userSubmission.amount) : null,
        userSkipped: userSubmission ? userSubmission.skipped : false,
      });
    } catch (err) {
      console.error('Budget status error:', err);
      res.status(500).json({ error: 'Failed to get budget status' });
    }
  }
);

router.post('/:flockId/lock',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // Before anything else, so a stranger gets one answer for a real flock and a made-up one.
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      const client = await pool.connect();
      let ceiling;
      try {
        await client.query('BEGIN');

        const flockResult = await client.query(
          'SELECT creator_id, budget_enabled, budget_locked FROM flocks WHERE id = $1 FOR UPDATE',
          [flockId]
        );
        if (flockResult.rows.length === 0) {
          await client.query('ROLLBACK');
          // A race: it was deleted after the membership check.
          return res.status(404).json({ error: 'Flock not found' });
        }
        if (flockResult.rows[0].creator_id !== userId) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only the flock creator can lock the budget' });
        }
        if (!flockResult.rows[0].budget_enabled) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Budget matching is not enabled for this flock' });
        }
        // The published number is now the first one, permanently.
        if (flockResult.rows[0].budget_locked) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Budget has been locked' });
        }

        const countResult = await client.query(
          `SELECT COUNT(*)::int AS n FROM ${MEMBER_SUBMISSIONS}
           WHERE bs.flock_id = $1 AND skipped = false`,
          [flockId]
        );
        if ((countResult.rows[0]?.n || 0) < 3) {
          await client.query('ROLLBACK');
          // The ceiling is a minimum, so over fewer than three it shows one person's budget. The
          // screen above counts skips as submitted, so this says so.
          return res.status(400).json({
            error: 'Budget locks once 3 people have shared an amount. Skips do not count.',
          });
        }

        // The cached column can be older than the answers just counted.
        const ceilingResult = await client.query(
          `SELECT MIN(amount) AS ceiling FROM ${PRESENT_ANSWERS}
           WHERE bs.flock_id = $1 AND skipped = false`,
          [flockId]
        );
        ceiling = bandCeiling(ceilingResult.rows[0].ceiling);

        await client.query(
          'UPDATE flocks SET budget_locked = true, budget_ceiling = $2, updated_at = NOW() WHERE id = $1',
          [flockId, ceiling]
        );

        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      const io = req.app.get('io');
      if (io) {
        // Per-member fan-out so the lock reaches members wherever they are.
        await emitToFlockMembers(io, flockId, 'budget_locked', {
          flockId,
          ceiling,
          locked: true,
        }).catch((e) => console.error('budget_locked fan-out failed:', e.message));
      }

      res.json({ locked: true, ceiling });
    } catch (err) {
      console.error('Budget lock error:', err);
      res.status(500).json({ error: 'Failed to lock budget' });
    }
  }
);

// An 'in' guest saying out can leave everybody answered with nothing to settle it.
async function settleAfterPopulationChange(io, flockId) {
  let settled = null;
  let client;
  try {
    client = await pool.connect();
  } catch (err) {
    console.error('Settle after population change could not connect:', err.message);
    return false;
  }
  try {
    await client.query('BEGIN');
    const f = await client.query(
      'SELECT budget_enabled, budget_locked, status FROM flocks WHERE id = $1 FOR UPDATE',
      [flockId]
    );
    const row = f.rows && f.rows[0];
    if (!row || !row.budget_enabled || row.budget_locked
        || row.status === 'completed' || row.status === 'cancelled') {
      await client.query('ROLLBACK');
      return false;
    }
    settled = await settleIfComplete(client, flockId);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Settle after population change failed:', err.message);
    return false;
  } finally {
    client.release();
  }
  if (!settled || !settled.settledNow) return false;
  const payload = answerPayload(settled);
  await emitAnswer(io, flockId, payload, settled.memberCount);
  await pushBudgetSet(io, flockId, payload.ceiling, null);
  return true;
}

// Everything goes, so the next number has no earlier one to subtract. The old ceiling's bill goes
// too, but only one with no payer ever and nothing but estimates.
const RESET_SHELL_SQL = `DELETE FROM bill_splits b
   WHERE b.flock_id = $1 AND b.paid_by IS NULL
     AND NOT EXISTS (SELECT 1 FROM bill_split_shares s
                      WHERE s.bill_id = b.id
                        AND b.quarantined IS NOT TRUE
                        AND (s.committed IS NOT TRUE OR s.settled IS TRUE OR COALESCE(s.paid_amount, 0) <> 0))
     AND b.had_payer IS NOT TRUE`;
router.post('/:flockId/reset',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // Membership first, like /lock: a stranger cannot learn which ids exist.
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const flockResult = await client.query(
          'SELECT creator_id, budget_enabled, budget_locked, status FROM flocks WHERE id = $1 FOR UPDATE',
          [flockId]
        );
        if (flockResult.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Flock not found' });
        }
        if (flockResult.rows[0].creator_id !== userId) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'Only the flock creator can start the budget over' });
        }
        // A finished plan takes no answers.
        if (flockResult.rows[0].status === 'completed' || flockResult.rows[0].status === 'cancelled') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This plan is finished, so its budget cannot be started over', code: 'FLOCK_CLOSED' });
        }
        if (!flockResult.rows[0].budget_enabled) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Budget matching is not enabled for this flock' });
        }
        // An open one has no number to undo, and each member can change their own answer.
        if (!flockResult.rows[0].budget_locked) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'The budget is still open, so there is nothing to start over', code: 'BUDGET_OPEN' });
        }
        await client.query('DELETE FROM budget_submissions WHERE flock_id = $1', [flockId]);
        await client.query(RESET_SHELL_SQL, [flockId]);
        await client.query(
          'UPDATE flocks SET budget_locked = false, budget_ceiling = NULL, updated_at = NOW() WHERE id = $1',
          [flockId]
        );
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      const population = await answeringPopulation((q, p) => pool.query(q, p), flockId);
      const io = req.app.get('io');
      if (io) {
        await emitToFlockMembers(io, flockId, 'budget_updated', {
          flockId,
          ceiling: null,
          submissionCount: 0,
          totalMembers: population.total,
          memberCount: population.members,
          isReady: false,
          skipCount: null,
          budgetLocked: false,
          reset: true,
        }).catch((e) => console.error('budget_updated fan-out failed:', e.message));
      }
      res.json({ reset: true, totalMembers: population.total, memberCount: population.members });
    } catch (err) {
      console.error('Budget reset error:', err);
      res.status(500).json({ error: 'Failed to start the budget over' });
    }
  }
);

router.post('/:flockId/remind',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      const flockResult = await pool.query(
        'SELECT creator_id, name, budget_enabled, budget_locked, status FROM flocks WHERE id = $1',
        [flockId]
      );
      if (flockResult.rows.length === 0) {
        // A race: it was deleted after the membership check.
        return res.status(404).json({ error: 'Flock not found' });
      }
      if (flockResult.rows[0].creator_id !== userId) {
        return res.status(403).json({ error: 'Only the flock creator can send reminders' });
      }
      if (!flockResult.rows[0].budget_enabled) {
        return res.status(400).json({ error: 'Budget matching is not enabled for this flock' });
      }
      if (flockResult.rows[0].budget_locked) {
        return res.status(409).json({ error: 'The budget is closed, so there is nothing left to remind anyone about' });
      }
      // The same push, on a plan that has ended.
      if (flockResult.rows[0].status === 'completed' || flockResult.rows[0].status === 'cancelled') {
        return res.status(409).json({ error: 'This plan is finished, so there is nothing to remind anyone about', code: 'FLOCK_CLOSED' });
      }

      // The creator is left out, or the reminder would buzz the phone that sent it.
      const missingResult = await pool.query(
        `SELECT u.id, u.name FROM flock_members fm
         JOIN users u ON u.id = fm.user_id
         WHERE fm.flock_id = $1 AND fm.status = 'accepted'
         AND fm.user_id <> $2
         AND NOT EXISTS (SELECT 1 FROM budget_submissions bs
                          WHERE bs.flock_id = $1 AND bs.user_id = fm.user_id)`,
        [flockId, userId]
      );
      if (missingResult.rows.length === 0) return res.json({ reminded: 0 });

      // One per flock per 5 minutes. Claimed after the last read and with nothing awaited after, so
      // a failed read costs nothing and two taps cannot both pass.
      const cooldownKey = `remind:${flockId}`;
      const now = Date.now();
      const lastReminder = reminderCooldowns.get(cooldownKey);
      if (lastReminder && now - lastReminder < REMINDER_COOLDOWN_MS) {
        return res.status(429).json({ error: 'Please wait before sending another reminder' });
      }
      reminderCooldowns.set(cooldownKey, now);
      sweepReminderCooldowns(now);

      const io = req.app.get('io');
      const flockName = flockResult.rows[0].name;
      if (io) {
        for (const member of missingResult.rows) {
          io.to(`user:${member.id}`).emit('budget_reminder', {
            flockId,
            flockName,
            message: "Don't forget to submit your budget!",
          });
        }
      }

      // Each push can wait eight seconds on Firebase.
      res.json({ reminded: missingResult.rows.length });

      try {
        await Promise.allSettled(missingResult.rows.map((member) => pushAlways(
          member.id,
          'Budget reminder',
          `Submit your budget for ${flockName}`,
          { type: 'budget_reminder', flockId: String(flockId) }
        )));
      } catch (pushErr) {
        console.error('Budget reminder push error:', pushErr.message);
      }
      return;
    } catch (err) {
      console.error('Budget remind error:', err);
      // The pushes run after the response, so a failure must not answer twice.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to send reminders' });
    }
  }
);

module.exports = router;

module.exports.bandCeiling = bandCeiling;
module.exports.settledCeiling = settledCeiling;
// Whether a crowd of three is there to hide in: present members while open, the settled crowd
// after.
module.exports.MEMBER_SUBMISSIONS = MEMBER_SUBMISSIONS;
module.exports.settledSharersOf = settledSharersOf;
module.exports.SETTLED_SHARERS_SQL = SETTLED_SHARERS_SQL;
module.exports.settledCrowdHolds = settledCrowdHolds;
module.exports.SETTLED_NUMBER_SHOWN_SQL = SETTLED_NUMBER_SHOWN_SQL;
module.exports.settledNumberShown = settledNumberShown;
module.exports.shownCeiling = shownCeiling;
module.exports.RESET_SHELL_SQL = RESET_SHELL_SQL;
module.exports.CEILING_BANDS = CEILING_BANDS;
module.exports.SUB_DOLLAR_CEILING = SUB_DOLLAR_CEILING;
// For the guest door in routes/guest.js.
module.exports.answeringPopulation = answeringPopulation;
module.exports.GUEST_ANSWERERS_SQL = GUEST_ANSWERERS_SQL;
module.exports.MEMBER_ANSWERERS_SQL = MEMBER_ANSWERERS_SQL;
module.exports.PRESENT_ANSWERS = PRESENT_ANSWERS;
module.exports.settleIfComplete = settleIfComplete;
module.exports.answerPayload = answerPayload;
module.exports.emitAnswer = emitAnswer;
module.exports.pushBudgetSet = pushBudgetSet;
module.exports.settleAfterPopulationChange = settleAfterPopulationChange;
module.exports.publishableSkipCount = publishableSkipCount;

// Tests reset it.
module.exports.__resetReminderCooldowns = () => {
  reminderCooldowns.clear();
  lastReminderSweep = 0;
};
module.exports.__reminderCooldownCount = () => reminderCooldowns.size;
