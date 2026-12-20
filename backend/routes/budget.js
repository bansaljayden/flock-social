const express = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');

const { pushIfOffline, pushAlways } = require('../services/pushHelper');
const { emitToFlockMembers } = require('../sockets/handlers');
// Shape before content — see validators/shape.js.
const { scalarOnly } = require('../validators/shape');

const router = express.Router();
router.use(authenticate);

// SERIAL flock ids are INT4; an id past this reaches the query as an out-of-range
// value and 500s instead of 400ing. Bound every :flockId param to it (mirrors
// friends.js MAX_USER_ID and the routesReliability.test.js bug class).
const INT4_MAX = 2147483647;

// Rate limit reminders: 1 per flock per 5 minutes.
const reminderCooldowns = new Map();
const REMINDER_COOLDOWN_MS = 5 * 60 * 1000;
const REMINDER_SWEEP_INTERVAL_MS = 60 * 1000;
// Only reached if more than this many DISTINCT flocks are inside their 5-minute window at
// once, which the 300/15min limiter makes implausible.
const REMINDER_MAX_ENTRIES = 10000;
let lastReminderSweep = 0;

// The column is NUMERIC(8,2), so the value never has more than two decimal places to
// begin with; the only question is whether to show them.
const formatMoney = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

// The published ceiling is BANDED, never the raw MIN.
const CEILING_BANDS = [
  { from: 50, step: 10 },
  { from: 5, step: 5 },
  { from: 1, step: 1 },
];
const SUB_DOLLAR_CEILING = 0.01;

// The real threshold for learning that band is not "colluders", it is "any flock that
// reaches three shared amounts", which is every flock the feature works in at all.
const SKIP_COUNT_MIN_OTHERS = 3;
function publishableSkipCount(skipCount, totalMembers) {
  return (totalMembers - 1) >= SKIP_COUNT_MIN_OTHERS ? skipCount : null;
}

// A ceiling is published once, when the budget settles. Publishing it again after one more
// answer would show what that person can spend. So answers close when everyone has answered,
// and someone who joins later cannot submit.
function settledCeiling(budgetLocked, cachedCeiling) {
  if (!budgetLocked) return null;
  return bandCeiling(cachedCeiling);
}

// routes/venues.js closed exactly this shape for venue_votes in an earlier change, where
// a vote outlived its voter and skewed the tally the flock goes by. Same rule
// here, and the stakes are higher, because the aggregate is also the privacy
// control: >= 3 non-skipped submissions is what unlocks the reveal, and rows
// left behind by departed accounts were carrying live flocks over that line.
const MEMBER_SUBMISSIONS = `budget_submissions bs
           JOIN flock_members bm ON bm.flock_id = bs.flock_id AND bm.user_id = bs.user_id
            AND bm.status = 'accepted'`;

// A share link can answer the budget (routes/guest.js POST /:token/budget;
// migration 071 adds budget_submissions.guest_rsvp_id). Two different
// questions are asked of the rows, and they get two different fragments:
//
//   the "two people plus a throwaway" shape the MEMBERSHIP note closed, for
//   free. So every threshold in this file, in routes/flocks.js and in
//   routes/billing.js counts accounts only, and a guest never makes three:
//   THIS fragment while the budget is open, and the crowd it settled over
//   once it has (settledCrowdHolds, below), which is member rows too.
const PRESENT_ANSWERS = `budget_submissions bs
           LEFT JOIN flock_members bm ON bm.flock_id = bs.flock_id AND bm.user_id = bs.user_id
            AND bm.status = 'accepted'
           LEFT JOIN guest_rsvps bg ON bg.id = bs.guest_rsvp_id AND bg.flock_id = bs.flock_id
            AND bg.status = 'in' AND COALESCE(bg.is_hidden, false) = false
           JOIN (SELECT 1) present ON (bm.id IS NOT NULL OR bg.id IS NOT NULL)`;

// The denominator of "3 of 6 answered" and of the settle decision: accepted members plus
// visible 'in' guests, which is who the roster shows as going.
const GUEST_ANSWERERS_SQL = `SELECT COUNT(*) AS total FROM guest_rsvps
   WHERE flock_id = $1 AND status = 'in' AND COALESCE(is_hidden, false) = false`;
// A BANNED MEMBER WHO NEVER ANSWERED IS NOT WAITED FOR. A ban leaves the
// membership accepted, and the account can never sign in to answer, so
// counting it meant "everyone answered" could not come true and the budget
// never settled on its own, while the roster showed one person fewer than the
// count waited on. One who answered before the ban still counts on both sides:
// PRESENT_ANSWERS counts the answer, so the population counts the person.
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

// Every threshold above asks "do three present members still share an
// amount?", and before the settle that is the right question: nothing has
// been published, and the number will be published over whoever is present
// when it settles. After the settle it was the wrong question, and asking it
// on every read leaked. The number is frozen by then (settledCeiling). It was
// computed over the answers present at the settle and shown to everybody
// present, so a departure can neither change it nor take it back from anyone
// who saw it. What a departure could change was the answer to "still three?",
// and the roster names who left. Three members share, the budget settles, one
// of the three leaves, and the number vanished from every reader at once:
// everybody watching had just been told that the person who left had shared
// an amount rather than skipped. That is the bit publishableSkipCount stopped
// publishing on reads, moving through isReady and the ceiling instead, and
// withholding the number protected nobody, because everyone it could be about
// had already been shown it.
//
// it publishes no number, and its isReady is what the creator's Lock is
// gated on. `settledSharersOf` is the same count as a correlated subquery for
// the statements that read many flocks at once (routes/flocks.js); flockRef is
// always a column reference written in this codebase, never request input.
const settledSharersOf = (flockRef) => `(SELECT COUNT(*) FROM budget_submissions bs
     WHERE bs.flock_id = ${flockRef} AND bs.skipped = false AND bs.user_id IS NOT NULL)`;
const SETTLED_SHARERS_SQL = `SELECT COUNT(*)::int AS n FROM budget_submissions bs
   WHERE bs.flock_id = $1 AND bs.skipped = false AND bs.user_id IS NOT NULL`;
async function settledCrowdHolds(run, flockId) {
  const r = await run(SETTLED_SHARERS_SQL, [flockId]);
  return Number((r && r.rows && r.rows[0] && r.rows[0].n) || 0) >= 3;
}
// Settled AND over a crowd of three, in one statement, for a reader that has
// not read the flock row itself (the shell read in routes/billing.js). The
// cached column rides along so shownCeiling, below, can hand back the number
// itself from the same read.
const SETTLED_NUMBER_SHOWN_SQL = `SELECT f.budget_locked, f.budget_ceiling,
          (f.budget_locked IS TRUE AND ${settledSharersOf('f.id')} >= 3) AS shown
   FROM flocks f WHERE f.id = $1`;
async function settledNumberShown(run, flockId) {
  const r = await run(SETTLED_NUMBER_SHOWN_SQL, [flockId]);
  return !!(r && r.rows && r.rows[0] && r.rows[0].shown === true);
}
// THE PUBLISHED NUMBER ITSELF, or null wherever settledNumberShown says no.
// An estimate bill (routes/billing.js GET) serves this and never the figure a
// ghost commit stored. A stored figure is only as good as the day it was
// written: the first versions of the ghost commit copied the cached column
// while it was still the live, unbanded minimum, with no threshold in front of
// it, so an old row can hold one person's exact answer. This is the number
// every reader is allowed to show, banded again on the way out like every
// other read of the column (settledCeiling).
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
  // Insertion order is close enough to expiry order (every entry has the same
  // fixed lifetime), so oldest-first drops whatever is nearest to expiring.
  while (reminderCooldowns.size > REMINDER_MAX_ENTRIES) {
    reminderCooldowns.delete(reminderCooldowns.keys().next().value);
  }
}

// POST /submit (a member) and routes/guest.js POST /:token/budget (a guest
// holding the invite link) each write their own row and then run exactly this:
// recompute the MIN over present rows, count them, read the population, lock
// the flock if this answer completed it, and publish the same aggregate the
// same way. The statements and their order are the ones the privacy fixtures
// model; a second door that recomputed them its own way would be the "one of
// the readers forgot" finding this file has already had twice.
async function settleIfComplete(client, flockId) {
  // Recalculate ceiling: MIN of non-skipped amounts from PRESENT rows (see
  // MEMBER_SUBMISSIONS: a departed account's cent used to set this forever).
  const ceilingResult = await client.query(
    `SELECT MIN(amount) AS ceiling FROM ${PRESENT_ANSWERS}
     WHERE bs.flock_id = $1 AND skipped = false`,
    [flockId]
  );
  // Band it before anything else can see it. The cached column is read by
  // GET /api/budget/:flockId here, by the flock list and flock detail in
  // routes/flocks.js, and by the ghost commit in routes/billing.js; banding on
  // the way IN is what makes every one of those surfaces publish the band
  // rather than one person's exact amount.
  const ceiling = bandCeiling(ceilingResult.rows[0].ceiling);

  // non_skip_count is THE CROWD (member sharers, `bm.id IS NOT NULL`); the other two
  // range over everyone present.
  const countResult = await client.query(
    `SELECT
       COUNT(*) AS total_submissions,
       COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count,
       COUNT(*) FILTER (WHERE skipped = true) AS skip_count
     FROM ${PRESENT_ANSWERS} WHERE bs.flock_id = $1`,
    [flockId]
  );
  const countRow = countResult.rows[0];

  // Being inside the transaction is not what makes these reads agree. Under
  // Read Committed every statement here (the minimum, the counts, the two
  // population counts) takes a snapshot of its own, so a writer that commits
  // between two of them is seen by one and not the other. What keeps that
  // writer out is the plan's row, held FOR UPDATE by every caller of this
  // function. The doors that move who is present or what they answered take
  // that row, or its key share, before they write (the joins and the leave
  // in routes/flocks.js; a guest's answer, a guest's RSVP, new or changed,
  // and the link join in routes/guest.js), so each commits before the first
  // read here or waits for this COMMIT. A guest's RSVP change once took
  // nothing, and a guest coming back in between the minimum and the counts
  // was counted as answering and left out of the number. A moderator's
  // takedown of a guest row (routes/admin.js) hides it without taking the
  // plan's row.
  const population = await answeringPopulation((q, p) => client.query(q, p), flockId);
  const totalMembers = population.total;

  // SETTLE, ONCE. Everyone who has to answer has, and at least three of them
  // shared an amount, so this is the last moment at which a number can be
  // published without a previous number to subtract it from. The flock row
  // is held FOR UPDATE, so exactly one answer wins this branch; anything
  // arriving after it meets budget_locked at the top of its transaction and
  // is refused.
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

// isReady means "enough amounts have been shared for a number to be
// publishable", which is what the creator's Lock button is gated on. It is
// NOT "here is the number": the ceiling goes out only in the answer that
// settled the budget (see settledCeiling), and the skip/share split on the
// same terms (see publishableSkipCount). Every other answer carries null in
// both, so a member watching the screen has no earlier number to subtract.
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

// It is the part of totalMembers that can make the three (a guest's answer
// binds the number and never counts toward three), so the app can say "no
// group number in a flock this size" about two members and three guests
// instead of telling them a number appears once three people have shared,
// which three of them already have. It is a roster count every member already
// reads off the flock itself; no amount and no answer moves it. The guest
// door's own reply does not carry it.
async function emitAnswer(io, flockId, payload, memberCount) {
  if (!io) return;
  const members = Number.isFinite(Number(memberCount)) ? { memberCount: Number(memberCount) } : {};
  await emitToFlockMembers(io, flockId, 'budget_updated', { flockId, ...payload, ...members })
    .catch((e) => console.error('budget_updated fan-out failed:', e.message));
}

// Push "Budget set!" on the settling answer, which happens at most once per
// flock because the budget is locked from here on. Runs AFTER the response,
// inside its own try/catch, and fans out with allSettled, for the reason
// billing.js records: pushIfOffline is not guaranteed to hand back a promise,
// so a synchronous throw here, while this sat before the response, landed in
// the outer catch and answered a budget that had already settled in the
// transaction with a 500 that a retry then refuses. The settle is committed by
// this point, so a delivery failure must not unwind it, and a twenty-member
// fan-out must not be twenty sequential Firebase round trips the answerer
// waits on. `exceptUserId` is the member who just answered (they are looking
// at it); a guest's answer has nobody to exclude.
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

// POST /api/budget/:flockId/submit — Submit or update a budget amount
router.post('/:flockId/submit',
  [
    param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'),
    // SHAPE. `amount: ["50"]` satisfied isFloat by coercion and stayed an array
    // in req.body, then went into budget_submissions.amount (DECIMAL) as the
    // literal '{50}' — 22P02, i.e. a 500 with the whole submit transaction
    // rolled back. `skipped: ["false"]` was worse than a 500: isBoolean passed,
    // `!!skipped` read the ARRAY as true, and a person who said "no, here is my
    // budget" was recorded as having skipped. This is the anonymous
    // budget-matching surface, where a wrong `skipped` moves the 3-submission
    // privacy threshold that gates the ceiling.
    scalarOnly(body('amount').optional({ checkFalsy: true }), 'amount')
      .isFloat({ min: 0.01, max: 10000 }).withMessage('Amount must be between $0.01 and $10,000'),
    // isBoolean() ACCEPTS THE STRINGS 'true', 'false', '0' and '1' — and `!!'false'` is
    // true, and `!!'0'` is true.
    scalarOnly(body('skipped').optional({ values: 'null' }), 'skip flag').isBoolean().toBoolean(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;
      const { amount, skipped } = req.body;

      // Verify membership
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // Validate: if not skipped, amount is required
      if (!skipped && (!amount || amount <= 0)) {
        return res.status(400).json({ error: 'Amount is required when not skipping' });
      }

      // Submission, ceiling recompute, counting, and the settle decision run in ONE
      // transaction holding the flock row lock.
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

        // UPSERT budget submission
        await client.query(
          `INSERT INTO budget_submissions (flock_id, user_id, amount, skipped, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (flock_id, user_id) DO UPDATE
           SET amount = $3, skipped = $4, updated_at = NOW()`,
          [flockId, userId, skipped ? null : amount, !!skipped]
        );

        // The recompute, the counts, the population and the settle decision
        // live in settleIfComplete above, because the guest door
        // (routes/guest.js POST /:token/budget) runs the identical sequence
        // after its own upsert, and a second copy of it would be the next
        // "one of the doors forgot" finding.
        ({ ceiling, countRow, totalMembers, memberCount, settledNow } = await settleIfComplete(client, flockId));

        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      // Answer, then tell the room, then push, in that order, from one shape
      // (answerPayload / emitAnswer / pushBudgetSet, shared with the guest door).
      const payload = answerPayload({ countRow, ceiling, totalMembers, memberCount, settledNow });
      const io = req.app.get('io');
      await emitAnswer(io, flockId, payload, memberCount);
      // The member's own reply carries memberCount too, for the reason
      // emitAnswer gives: it is what "a flock this size" is judged on.
      res.json({ submitted: true, ...payload, memberCount, userSubmitted: true });
      await pushBudgetSet(io, flockId, payload.ceiling, userId);
    } catch (err) {
      console.error('Budget submit error:', err);
      res.status(500).json({ error: 'Failed to submit budget' });
    }
  }
);

// GET /api/budget/:flockId — Get budget status for a flock
router.get('/:flockId',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // Verify membership
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // is made from THIS count. Read the other way round — ceiling first,
      // count second — a third submission committing between the two left the
      // count saying "3, reveal" while the ceiling still held the MIN over the
      // TWO amounts that existed when it was read; in a three-person flock that
      // stale MIN hands one member the other's exact number at the precise
      // moment everyone is watching the crossing. Counting first means a
      // crossing mid-request errs to "withhold", and a >= 3 count is only ever
      // paired with a ceiling at least as new as the state it counted.
      const countResult = await pool.query(
        `SELECT
           COUNT(*) AS total_submissions,
           COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count,
           COUNT(*) FILTER (WHERE skipped = true) AS skip_count
         FROM ${PRESENT_ANSWERS} WHERE bs.flock_id = $1`,
        [flockId]
      );

      // Get flock budget config (and the cached ceiling — see the note above).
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

      // Who has to answer: accepted members plus visible 'in' guests, the same population
      // the settle counts (see answeringPopulation).
      const population = await answeringPopulation((q, p) => pool.query(q, p), flockId);
      const totalMembers = population.total;

      // User's own submission (privacy: only their own)
      const userResult = await pool.query(
        'SELECT amount, skipped FROM budget_submissions WHERE flock_id = $1 AND user_id = $2',
        [flockId, userId]
      );
      const userSubmission = userResult.rows[0] || null;

      // The reveal gate, on this route and on every other surface that
      // publishes the same number (the flock list, the flock detail, the
      // flock update, the guest's POST /:token/me, and the ghost commit and
      // the shell read in routes/billing.js). budgetCeilingReadParity pins
      // them answering alike. Open, it is three PRESENT member sharers, which
      // is what the creator's Lock is gated on. Settled, it is the crowd the
      // budget settled over (settledCrowdHolds), so a departure after the
      // settle moves neither isReady nor the number: withdrawing them when a
      // named member left told the room that member had shared an amount.
      const isReady = flock.budget_locked
        ? await settledCrowdHolds((q, p) => pool.query(q, p), flockId)
        : nonSkipCount >= 3;

      const visibleCeiling = isReady ? settledCeiling(flock.budget_locked, flock.budget_ceiling) : null;
      // It is published once, by the submission that settles the budget, and
      // this route is the second door that would have made the sequence
      // readable on demand, the same way it was the second door to the live
      // ceiling. A settled flock is not exempt: members leave after a settle,
      // and a departure moves this number with a name attached to it.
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

// POST /api/budget/:flockId/lock — Creator locks the budget
router.post('/:flockId/lock',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // This route read the flocks row on the id alone and only THEN compared
      // creator_id, so a total outsider got 403 for a real flock and 404 for a
      // made-up one. flocks.id is a SERIAL, so that difference walks the whole
      // table one request at a time, and nothing on this route is rationed by a
      // probe budget. GET /:flockId and /submit in this same file check
      // membership FIRST and therefore answer a stranger identically whether
      // the flock exists or not, which made this an inconsistency inside one
      // file rather than a policy choice. routes/flocks.js states the rule at
      // hasMembershipRow: "unless you hold a membership row, every flock looks
      // like it does not exist".
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // Above the threshold the number published here is the BANDED ceiling, for the
      // collusion reason spelled out at bandCeiling.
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
          // Reachable only as a race now (the flock was deleted between the
          // membership check and this lock), never by an outsider probing ids.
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
          // The threshold is three NON-SKIPPED submissions, because the ceiling
          // is a MIN and revealing it over fewer than three amounts exposes one
          // person's budget. The old wording said "at least 3 people have
          // submitted" while the screen directly above the button said
          // "4 of 4 submitted" — submissionCount counts skips and this does
          // not. In a four-person flock where two skip, the creator was told
          // everyone had answered AND that not enough people had answered, with
          // nothing to explain the gap. State the actual rule.
          return res.status(400).json({
            error: 'Budget locks once 3 people have shared an amount. Skips do not count.',
          });
        }

        // Recompute inside the transaction — the cached column could be stale
        // relative to the submissions this count just validated.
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

// A BUDGET CAN COMPLETE WITHOUT AN ANSWER. "Everyone has answered" compares
// the answers against the population, and the population moves when an 'in'
// guest says out (routes/guest.js): three members may have answered a budget
// that was waiting on exactly that person, and nothing would have settled it.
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

// WHY IT EXISTS. The ceiling is a MIN, and it is published once and never
// moves (settledCeiling). Those two rules together mean a single cent, once it
// has settled, is the group's budget for good: hiding its author cannot move a
// number that is not allowed to move, and there was no path off it. A member
// could always park one (they were chosen, and the MEMBERSHIP note concedes
// it); a guest holding the link can now park one too, and a guest was not
// chosen. So the creator gets the one recovery that is privacy-safe:
// everything goes, and the next publication is a FIRST publication, with no
// earlier number to subtract it from. Deleting every row rather than unlocking
// around them is the whole point: an unlock that kept the rows would publish
// a second number over the same people, which is the sequence leak.
//
// THE ESTIMATES GO WITH THE NUMBER THEY WERE TAKEN FROM. A ghost commit
// (routes/billing.js) writes the settled ceiling into a payerless bill: every
// share is the ceiling and the total is the ceiling times the members. The
// reset cleared the number and left that bill standing, and nothing the next
// settle does reaches it (the commit's upsert only ever set `committed`), so
// after a reset and a lower settle the bill card still quoted the old cap
// while the budget said the new one. The shell now goes in the same
// transaction as the answers it was estimated from, under the same flock lock
// billing.js takes, and the first commit after the next settle starts a fresh
// one at the new number.
//
// Only a bill that never had a payer, and only while it holds nothing but
// those estimates. paid_by NULL is two states (billing.js, noPayerRefusal): a
// shell, and a real bill whose payer deleted their account, and the shares
// cannot tell the two apart. Posting a bill over a shell copies `committed`
// onto the real rows, and the payer's own settled row goes with their
// account, so a real bill can be left holding nothing but unpaid commitments
// at real amounts. This used to call that shape an estimate "whichever way it
// got there" and deleted a dinner somebody had rung up. bill_splits.had_payer
// (migration 086) is set in the statement that stores a payer and nothing
// clears it, so it is the test. The share check stays for payerless rows from
// before that column which the migration could not prove were ever posted: a
// share that is settled, carries a credit, or was never a commitment is a
// record of real money, and its bill stays.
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
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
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
        // Starting over means asking everyone again, and a finished plan takes no answer
        // from anyone: /submit, the guest link and the ghost commit all refuse it.
        if (flockResult.rows[0].status === 'completed' || flockResult.rows[0].status === 'cancelled') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This plan is finished, so its budget cannot be started over', code: 'FLOCK_CLOSED' });
        }
        if (!flockResult.rows[0].budget_enabled) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Budget matching is not enabled for this flock' });
        }
        // Only a settled budget has a number to get off. An open one is
        // still collecting private answers, and deleting those buys nothing
        // the members did not already have (Change is on their own row).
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

// POST /api/budget/:flockId/remind — Send reminder to members who haven't submitted
router.post('/:flockId/remind',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // this read the flocks row on the id alone and only then compared
      // creator_id, so a stranger got 403 for a real flock and 404 for a fake
      // one and could walk the SERIAL id space. The member who is not the
      // creator still reaches the creator check below and is still told why he
      // cannot send reminders.
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // Verify creator
      const flockResult = await pool.query(
        'SELECT creator_id, name, budget_enabled, budget_locked, status FROM flocks WHERE id = $1',
        [flockId]
      );
      if (flockResult.rows.length === 0) {
        // A race, not a probe: the membership row above says this flock existed
        // a statement ago.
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

      // Rate limit: 1 reminder per flock per 5 minutes.
      const cooldownKey = `remind:${flockId}`;
      const now = Date.now();
      const lastReminder = reminderCooldowns.get(cooldownKey);
      if (lastReminder && now - lastReminder < REMINDER_COOLDOWN_MS) {
        return res.status(429).json({ error: 'Please wait before sending another reminder' });
      }
      reminderCooldowns.set(cooldownKey, now);
      sweepReminderCooldowns(now);

      // This route is creator-only and a creator is always an accepted member of
      // their own flock (routes/flocks.js writes that row on create), so the
      // person tapping "Remind everyone" was in their own result set whenever
      // they had not filled in a number yet. That is not a corner case; chasing
      // the people who are holding the budget up is exactly the moment an
      // organiser has not got round to their own. So the reminder came back to
      // the phone that sent it: a budget_reminder toast on the screen they were
      // already looking at, and then a push. The push is pushAlways, which skips
      // the presence gate on purpose because a creator asking for attention
      // should not be swallowed by "they look online", so it really does buzz a
      // device that is plainly in the sender's hand.
      const missingResult = await pool.query(
        `SELECT u.id, u.name FROM flock_members fm
         JOIN users u ON u.id = fm.user_id
         WHERE fm.flock_id = $1 AND fm.status = 'accepted'
         AND fm.user_id <> $2
         AND NOT EXISTS (SELECT 1 FROM budget_submissions bs
                          WHERE bs.flock_id = $1 AND bs.user_id = fm.user_id)`,
        [flockId, userId]
      );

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

      // ANSWER FIRST, THEN PUSH. This loop used to sit in front of the
      // response and await one full Firebase delivery per outstanding member,
      // one after another. Each pushAlways is roughly four database round trips
      // (visibility, quiet-hours zone, unread badge, device tokens) plus an FCM
      // call whose own deadline is eight seconds, so an organiser chasing four
      // people held the button for half a second on a good day and could hold
      // it for half a minute on a bad one.
      //
      // This is the shape routes/flocks.js pushInvitesToOffline already uses,
      // and its comment makes the same argument for invites. allSettled, so one
      // recipient's Firebase failure cannot abort the rest. Its own try/catch,
      // because the response is already gone by the time any of this runs and a
      // throw here must never try to answer twice.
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
      // headersSent: the push fan-out above runs POST-response, so a failure
      // that reaches here must not attempt a second write to a finished
      // response. Same guard routes/friends.js POST /accept carries, for the
      // same reason.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to send reminders' });
    }
  }
);

module.exports = router;

// Exported so the regression tests can drive the banding rule from the route
// that owns it instead of retyping the thresholds, and so a future reader of
// flocks.js / billing.js can see where their cached ceiling was banded.
module.exports.bandCeiling = bandCeiling;
// Exported for the same reason bandCeiling is: routes/flocks.js and
// routes/billing.js read the cached column too, and the WHEN rule has to have
// one implementation for the same reason the banding does. See settledCeiling.
module.exports.settledCeiling = settledCeiling;
// settledCeiling answers "may this number be published yet"; the threshold
// answers "is there a crowd of three to hide in". While the budget is open
// that is present members (MEMBER_SUBMISSIONS), which the lock asks. Once it
// has settled it is the crowd it settled over (settledCrowdHolds and its two
// siblings), which every reader of the published number asks, so a departure
// after the settle cannot make the number blink off and name who shared.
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
// The guest door in routes/guest.js runs the same settle and the same
// publication as POST /submit, from these, so there is one implementation of
// each. answeringPopulation is the denominator every "n of m answered" reads.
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

// Test hook only — the reminder cooldown is process-wide in-memory state, so a
// test suite needs a way to start each case from a clean window.
module.exports.__resetReminderCooldowns = () => {
  reminderCooldowns.clear();
  lastReminderSweep = 0;
};
// Test hook only — lets a test assert the map actually shrinks, which is the
// whole point of the sweep and is otherwise invisible from outside.
module.exports.__reminderCooldownCount = () => reminderCooldowns.size;
