const express = require('express');
const { body, param } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');

const { pushIfOffline, pushAlways, isPushConfigured } = require('../services/pushHelper');

const router = express.Router();
router.use(authenticate);

// Who owes whom for dinner. Nothing here is premium-gated. A gate added here must ask
// services/entitlements.js (billingWebhookTrust.test.js).

// Ids are INT4: a larger one would be a 500.
const INT4_MAX = 2147483647;

// A bill names every member and what they owe, so it goes to each member's own room with membership
// read again. The flock room is checked only on joining.
const { emitToFlockMembers } = require('../sockets/handlers');

// The client cannot rebuild this: its `shares` leave out anyone the viewer blocked. It names
// nobody, so everybody gets it. `IS TRUE`, because settled may be NULL.
async function billTallyFor(billId) {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS share_count,
            COUNT(*) FILTER (WHERE settled IS TRUE)::int AS settled_count
       FROM bill_split_shares bss
       JOIN users u ON u.id = bss.user_id
      WHERE bss.bill_id = $1 AND u.is_banned IS NOT TRUE`,
    [billId]
  );
  const shareCount = Number(rows[0]?.share_count) || 0;
  const settledCount = Number(rows[0]?.settled_count) || 0;
  return { shareCount, settledCount, fullySettled: shareCount > 0 && settledCount === shareCount };
}
const { getInvisibleUserIds, isBlockedBetween } = require('../utils/blocks');
// routes/budget.js owns the thresholds.
const { settledCeiling, settledCrowdHolds, shownCeiling } = require('./budget');
// Shape before content — see validators/shape.js.
const { scalarOnly, rejectInvalid } = require('../validators/shape');

// Withholding a blocked payer's name means nothing if their Venmo, Cash App or Zelle handle is one
// tap away.
async function refuseIfBlockedPayer(res, userId, payerId) {
  if (payerId == null) return false;
  if (await isBlockedBetween(userId, payerId)) {
    res.status(403).json({ error: 'You can no longer interact with this user.' });
    return true;
  }
  return false;
}

// Nobody is on the other end of this payment.
function noPayerRefusal(res, payerId) {
  if (payerId != null) return false;
  res.status(409).json({
    error: 'Nobody is recorded as having paid this bill, so there is no one to pay. Add the bill again with who paid.',
    reason: 'no_payer',
  });
  return true;
}

// In cents, so "100 minus 30" is exactly 70.
function outstandingOn(amount, paidAmount, settled) {
  if (settled) return 0;
  const shareCents = Math.round(Number(amount) * 100);
  const paidCents = Math.round(Number(paidAmount == null ? 0 : paidAmount) * 100);
  if (!Number.isFinite(shareCents)) return 0;
  return Math.max(0, shareCents - (Number.isFinite(paidCents) ? paidCents : 0)) / 100;
}

// It names everybody and what they owe, so each person needs their own copy.
const NOBODY = new Set();

// Bills made since hold only typed figures and the published budget number.
const QUARANTINED = {
  error: 'Bills from before August 27 can no longer be changed or settled in Flock, and their amounts are no longer shown.',
  code: 'BILL_QUARANTINED',
};
const isQuarantined = (billRow) => !!billRow && billRow.quarantined === true;

async function invisibilityMap(userIds) {
  const map = new Map();
  if (!userIds.length) return map;
  const r = await pool.query(
    `SELECT blocker_id, blocked_id FROM user_blocks
     WHERE blocker_id = ANY($1::int[]) OR blocked_id = ANY($1::int[])`,
    [userIds]
  );
  for (const row of r.rows) {
    if (!map.has(row.blocker_id)) map.set(row.blocker_id, new Set());
    if (!map.has(row.blocked_id)) map.set(row.blocked_id, new Set());
    map.get(row.blocker_id).add(row.blocked_id);
    map.get(row.blocked_id).add(row.blocker_id);
  }
  return map;
}

function billFor(bill, invisible) {
  if (!invisible || invisible.size === 0) return bill;
  const allShares = bill.shares || [];
  const shares = allShares.filter((s) => !invisible.has(s.userId));
  const hidesAShare = shares.length !== allShares.length;
  return {
    ...bill,
    // See the note above: with a share hidden, the total is its difference.
    ...(hidesAShare ? { totalAmount: null, totalWithTip: null } : {}),
    paidBy: invisible.has(bill.paidBy?.id)
      ? { id: bill.paidBy.id, name: null }
      : bill.paidBy,
    shares,
  };
}

// Unlike emitToFlockExcludingBlocked this keeps the actor, whose other devices need the update.
async function visibleRecipients(flockId, actorId) {
  const members = await pool.query(
    "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
    [flockId]
  );
  const invisible = new Set(await getInvisibleUserIds(actorId));
  return members.rows.map((r) => r.user_id).filter((id) => !invisible.has(id));
}

// Membership is read again, and each person gets their own payload.
async function emitBillCreated(io, flockId, bill) {
  if (!io) return [];
  const members = await pool.query(
    "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
    [flockId]
  );
  const ids = members.rows.map((r) => r.user_id);
  const blocks = await invisibilityMap(ids);
  for (const id of ids) {
    io.to(`user:${id}`).emit('bill_created', {
      flockId,
      bill: billFor(bill, blocks.get(id) || NOBODY),
    });
  }
  return ids;
}

// POST /api/billing/:flockId/create — Create a bill split
router.post('/:flockId/create',
  [
    param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'),
    body('totalAmount').isFloat({ min: 0.01, max: 100000 }).withMessage('Total must be between $0.01 and $100,000'),
    body('tipPercent').optional({ values: 'null' }).isFloat({ min: 0, max: 100 }).withMessage('Tip must be 0-100%'),
    scalarOnly(body('splitType').optional({ values: 'null' }), 'split type').isIn(['equal', 'custom']).withMessage('Split type must be equal or custom'),
    body('paidBy').optional({ values: 'null' }).isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid payer ID'),
    body('customShares').optional({ values: 'null' }).isArray({ max: 100 }).withMessage('Too many custom shares'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;
      // `??`, because a default does not fire for the null the validators let through.
      const { totalAmount, paidBy, customShares } = req.body;
      const tipPercent = req.body.tipPercent ?? 0;
      const splitType = req.body.splitType ?? 'equal';
      const payerId = paidBy ? parseInt(paidBy) : userId;

      // Rounded to what the columns hold before anything is computed.
      const billTotal = Math.round(Number(totalAmount) * 100) / 100;
      const tipPct = Math.round(Number(tipPercent) * 10) / 10;

      const totalWithTip = Math.round(billTotal * (1 + tipPct / 100) * 100) / 100;
      // Every split is checked against and divided from this.
      const totalCents = Math.round(totalWithTip * 100);

      // Stored as what was actually used, whatever was asked for.
      const useCustomShares = !!(splitType === 'custom' && customShares && customShares.length > 0);
      const effectiveSplit = useCustomShares ? 'custom' : 'equal';

      // Filled inside the transaction, after the membership check.
      let invisibleToCreator;

      const existingCommitments = new Map();
      const existingSettled = new Map();
      // Paid so far, in cents, which is not the same as settled.
      const existingPaidCents = new Map();
      // Filled under the lock, spent just above the UPSERT.
      let retainedPaidCents = 0;
      // How many of those people's rows the second DELETE below leaves on the bill.
      let retainedRowCount = 0;
      // Rows of people who left, restated as what they paid so the sheet adds up.
      const retainedRewrites = [];

      // Leaving takes this lock too, so nobody can leave before the COMMIT.
      const client = await pool.connect();
      let billId;
      let members;
      let shares;
      let flockName;
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
        const refuse = async (status, payload) => {
          await client.query('ROLLBACK');
          res.status(status).json(payload);
        };

        const memberCheck = await client.query(
          "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
          [flockId, userId]
        );
        if (memberCheck.rows.length === 0) {
          return refuse(403, { error: 'You are not a member of this flock' });
        }

        // An accepted member: every "you owe" and every payment handle points at the payer, and
        // nobody else could open the sheet to hand it back.
        const payerCheck = await client.query(
          "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
          [flockId, payerId]
        );
        if (payerCheck.rows.length === 0) {
          return refuse(400, { error: 'Payer must be a member of the flock' });
        }

        const membersResult = await client.query(
          `SELECT u.id, u.name FROM flock_members fm
           JOIN users u ON u.id = fm.user_id AND u.is_banned IS NOT TRUE
           WHERE fm.flock_id = $1 AND fm.status = 'accepted'
           ORDER BY u.id`,
          [flockId]
        );
        members = membersResult.rows;
        if (members.length === 0) {
          return refuse(400, { error: 'No accepted members in this flock' });
        }
        if (!members.some((m) => m.id === payerId)) {
          return refuse(400, { error: 'Payer must be a member of the flock' });
        }

        // On this client: asking the pool for a second connection while holding one can deadlock.
        invisibleToCreator = new Set(await getInvisibleUserIds(userId, client));

        // creator_id decides who may change an existing bill.
        const flockResult = await client.query('SELECT name, creator_id FROM flocks WHERE id = $1', [flockId]);
        flockName = flockResult.rows[0]?.name || 'Flock';
        const flockCreatorId = flockResult.rows[0]?.creator_id;

        // The SHAPE of a custom split is checked here, against the roster just read.
        let parsed = null;
        if (useCustomShares) {
          // Malformed input is a 400.
          if (customShares.some(s => s === null || typeof s !== 'object' || Array.isArray(s))) {
            return refuse(400, { error: 'Each custom share must be an object with userId and amount' });
          }
          // Rounded per share before the sum, or three shares of 33.333333 pass the check and store
          // $99.99.
          parsed = customShares.map(s => ({
            userId: parseInt(s.userId),
            cents: Math.round(parseFloat(s.amount) * 100),
          }));

          // Checked BEFORE the sum, so NaN cannot poison it.
          if (parsed.some(s => !Number.isFinite(s.cents) || s.cents < 0)) {
            return refuse(400, { error: 'Every share must be a valid non-negative amount' });
          }
          if (new Set(parsed.map(s => s.userId)).size !== parsed.length) {
            return refuse(400, { error: 'Each member can appear only once in custom shares' });
          }
          // Or anybody could be given a debt and a push.
          const memberIds = new Set(members.map(m => m.id));
          const invalidShare = parsed.find(s => !Number.isFinite(s.userId) || !memberIds.has(s.userId));
          if (invalidShare) {
            return refuse(400, { error: 'All custom shares must be for members of this flock' });
          }
        }

        const plannedShareIds = new Set(useCustomShares ? parsed.map((s) => s.userId) : members.map((m) => m.id));

        // Against the row as it is under the lock.
        const existingBill = await client.query(
          'SELECT id, paid_by, had_payer, quarantined FROM bill_splits WHERE flock_id = $1',
          [flockId]
        );
        // First, before anything about who may edit it.
        if (isQuarantined(existingBill.rows[0])) {
          return refuse(409, QUARANTINED);
        }
        if (existingBill.rows.length === 0 && payerId !== userId && userId !== flockCreatorId) {
          return refuse(403, { error: 'Only the person who paid can start the bill' });
        }
        // Whether anything already on this bill can count as money.
        let hadRealPayer = false;
        // The payer this rewrite is taking the bill away from, or null.
        let formerPayerId = null;
        if (existingBill.rows.length > 0) {
          const prevPayer = existingBill.rows[0].paid_by;
          if (prevPayer === null) {
            if (payerId !== userId && userId !== flockCreatorId) {
              return refuse(403, { error: 'Only the person who paid can start the bill' });
            }
          } else if (userId !== prevPayer && userId !== flockCreatorId) {
            // With the bill id, so the client re-reads it.
            return refuse(403, { error: 'Only the person who paid or the flock creator can change this bill', billId: existingBill.rows[0].id, code: 'NOT_PAYER' });

          } else if (payerId !== prevPayer && userId !== prevPayer) {
            // The creator can correct a bill they did not pay, but not hand its payments to
            // somebody else.
            return refuse(403, { error: 'Only the person who paid can hand this bill to someone else' });
          }
          hadRealPayer = prevPayer !== null;
          if (prevPayer !== null && prevPayer !== payerId) formerPayerId = prevPayer;
          const shareResult = await client.query(
            // `amount` and `paid_amount` ARE LOAD-BEARING, not decoration.
            'SELECT user_id, amount, paid_amount, committed, settled, settled_at FROM bill_split_shares WHERE bill_id = $1',
            [existingBill.rows[0].id]
          );
          // Those records would point at the wrong person.
          if (formerPayerId !== null && shareResult.rows.some((row) => row.user_id !== formerPayerId
              && ((row.settled === true && Number(row.amount) > 0) || Number(row.paid_amount) > 0))) {
            return refuse(409, {
              error: 'Someone has already marked a payment to you on this bill, so it cannot be handed to someone else now. You can still correct the total.',
              code: 'PAYMENTS_RECORDED',
            });
          }
          // paid_by is ON DELETE SET NULL, and a payerless bill would otherwise take anybody's
          // name.
          if (prevPayer === null && existingBill.rows[0].had_payer === true
              && shareResult.rows.some((row) => (row.settled === true && Number(row.amount) > 0) || Number(row.paid_amount) > 0)) {
            return refuse(409, {
              error: 'Someone has already marked a payment on this bill to the person who paid it. That person has deleted their account, so the bill cannot be handed to someone else.',
              code: 'PAYMENTS_RECORDED',
            });
          }
          for (const row of shareResult.rows) {
            if (row.committed) existingCommitments.set(row.user_id, true);
            // The payer's own share is auto-settled below; it is not a payment.
            const payerArtifact = row.user_id === prevPayer && prevPayer !== payerId;
            const rowSettled = row.settled && !payerArtifact;
            // Never real money: a payer change is refused once anybody has paid.
            if (row.user_id === payerId && !plannedShareIds.has(row.user_id)) continue;
            // `settled` means "paid the payer back", so with no payer it is not a payment.
            if (prevPayer === null) continue;
            // As migration 061 defines the two columns.
            const amountCents = Math.round(Number(row.amount) * 100);
            const creditCents = Math.round(Number(row.paid_amount == null ? 0 : row.paid_amount) * 100);
            if (!Number.isFinite(amountCents) || !Number.isFinite(creditCents)) continue;
            const paidCents = rowSettled ? Math.max(amountCents, creditCents) : creditCents;
            if (!plannedShareIds.has(row.user_id)) {
              // Counted here for the tallies on the response.
              if ((rowSettled && amountCents > 0) || creditCents > 0) retainedRowCount += 1;
              // That row is the only record that they paid.
              if (paidCents > 0) {
                retainedPaidCents += paidCents;
                if (!rowSettled || paidCents !== amountCents) {
                  retainedRewrites.push({ userId: row.user_id, paidCents });
                }
              }
              continue;
            }
            if (rowSettled) existingSettled.set(row.user_id, row.settled_at || new Date());
            if (paidCents > 0) existingPaidCents.set(row.user_id, paidCents);
          }
        }

        // They paid, so the rest is split without it.
        const remainingCents = totalCents - retainedPaidCents;
        if (remainingCents < 0) {
          // More has been paid than the corrected bill is worth.
          return refuse(400, {
            error: `People who are no longer in this split have already paid $${(retainedPaidCents / 100).toFixed(2)} toward this bill, which is more than the new total of $${totalWithTip.toFixed(2)}. Pay them back directly or raise the total.`,
          });
        }

        if (useCustomShares) {
          const sumRefusal = () => (retainedPaidCents > 0
            ? `People who are no longer in this split have already paid $${(retainedPaidCents / 100).toFixed(2)} toward this bill, so custom shares must add up to $${(remainingCents / 100).toFixed(2)}, not $${totalWithTip.toFixed(2)}`
            : `Custom shares must add up to $${totalWithTip.toFixed(2)}`);
          const sumCents = parsed.reduce((sum, s) => sum + s.cents, 0);
          const remainder = remainingCents - sumCents;
          if (Math.abs(remainder) > 2) {
            return refuse(400, { error: sumRefusal() });
          }
          // Absorb the last cent or two.
          if (remainder !== 0) {
            let biggest = 0;
            for (let i = 1; i < parsed.length; i++) {
              if (parsed[i].cents > parsed[biggest].cents) biggest = i;
            }
            parsed[biggest].cents += remainder;
            if (parsed[biggest].cents < 0) {
              return refuse(400, { error: sumRefusal() });
            }
          }

          shares = parsed.map(s => ({ userId: s.userId, amount: s.cents / 100 }));
        } else {
          // Integers until the edge, where the one rounding decision is made.
          const memberCount = members.length;
          const baseCents = Math.floor(remainingCents / memberCount);
          const remainderCents = remainingCents - baseCents * memberCount;

          shares = members.map((m, i) => ({
            userId: m.id,
            amount: (baseCents + (i < remainderCents ? 1 : 0)) / 100,
          }));
        }

        // had_payer (migration 086) is set only here and never cleared. If the payer deletes their
        // account it still says somebody paid, so the bill keeps its figures and nothing treats it
        // as a shell.
        const billResult = await client.query(
          `INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent, had_payer)
           VALUES ($1, $2, $3, $4, $5, true)
           ON CONFLICT (flock_id) DO UPDATE
           SET total_amount = $2, split_type = $3, paid_by = $4, tip_percent = $5, had_payer = true, updated_at = NOW()
           RETURNING id`,
          [flockId, billTotal, effectiveSplit, payerId, tipPct]
        );
        billId = billResult.rows[0].id;

        const keepIds = shares.map((s) => s.userId);
        if (formerPayerId !== null) {
          await client.query(
            'UPDATE bill_split_shares SET settled_at = NULL, settled = false WHERE bill_id = $1 AND user_id = $2',
            [billId, formerPayerId]
          );
        }
        if (hadRealPayer && payerId !== null && !keepIds.includes(payerId)) {
          await client.query(
            'UPDATE bill_split_shares SET settled_at = NULL, settled = false, paid_amount = 0 WHERE bill_id = $1 AND user_id = $2',
            [billId, payerId]
          );
        }
        await client.query(
          'DELETE FROM bill_split_shares WHERE bill_id = $1 AND user_id = ANY($2::int[])',
          [billId, keepIds]
        );
        await client.query(
          `DELETE FROM bill_split_shares
           WHERE bill_id = $1 AND user_id <> ALL($2::int[])
             AND ($3::boolean OR ((settled = false OR amount = 0) AND paid_amount = 0))`,
          [billId, keepIds, !hadRealPayer]
        );
        for (const rewrite of retainedRewrites) {
          await client.query(
            `UPDATE bill_split_shares SET amount = $3, paid_amount = $3, settled = true
             WHERE bill_id = $1 AND user_id = $2`,
            [billId, rewrite.userId, rewrite.paidCents / 100]
          );
        }

        for (const share of shares) {
          const isPayer = share.userId === payerId;
          const wasCommitted = existingCommitments.has(share.userId);
          const newCents = Math.round(share.amount * 100);
          // A payment survives a rewrite for exactly its amount.
          const carriedCents = isPayer ? 0 : (existingPaidCents.get(share.userId) || 0);
          const coveredByCredit = carriedCents > 0 && carriedCents >= newCents;
          // A $0 share is square from the start.
          const owesNothing = !isPayer && !coveredByCredit && newCents === 0;
          const settledAt = (isPayer || owesNothing) ? new Date() : (coveredByCredit ? (existingSettled.get(share.userId) || null) : null);
          share.settled = isPayer || coveredByCredit || owesNothing; // response mirrors DB truth
          share.committed = wasCommitted;
          share.paidAmount = carriedCents / 100;
          share.outstanding = share.settled ? 0 : (newCents - carriedCents) / 100;
          await client.query(
            `INSERT INTO bill_split_shares (bill_id, user_id, amount, committed, settled, settled_at, paid_amount)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [billId, share.userId, share.amount, wasCommitted, share.settled, settledAt, share.paidAmount]
          );
        }

        await client.query('COMMIT');
      } catch (err) {
        // A failed ROLLBACK must not hide the error that caused it.
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // Everything below happens AFTER the commit.

      const shareDetails = shares.map(s => {
        const member = members.find(m => m.id === s.userId);
        return {
          userId: s.userId,
          name: member?.name || 'Unknown',
          amount: s.amount,
          paidAmount: s.paidAmount,
          outstanding: s.outstanding,
          settled: !!s.settled,
          committed: !!s.committed,
        };
      });

      const payer = members.find(m => m.id === payerId);
      // The client's `shares` leave out anyone the viewer blocked, so the counts come from here.
      const shareCount = shares.length + retainedRowCount;
      const settledCount = shares.filter((s) => s.settled).length + retainedRowCount;
      const bill = {
        id: billId,
        flockId,
        // The stored values: isFloat accepts the string "90".
        totalAmount: billTotal,
        tipPercent: tipPct,
        totalWithTip,
        splitType: effectiveSplit,
        hasPayer: true,
        estimate: false,
        // Refused before anything is written (migration 089).
        quarantined: false,
        paidBy: { id: payerId, name: payer?.name || 'Unknown' },
        fullySettled: shareCount > 0 && settledCount === shareCount,
        settledCount,
        shareCount,
        shares: shareDetails,
        createdAt: new Date().toISOString(),
      };

      // Before the pushes, so it never depends on Firebase.
      res.status(201).json({ bill: billFor(bill, invisibleToCreator) });

      const io = req.app.get('io');
      try {
        await emitBillCreated(io, flockId, bill);
      } catch (emitErr) {
        console.error('bill_created fan-out failed:', emitErr.message);
      }

      // try/catch, because pushIfOffline may not return a promise and a throw here would report a
      // committed bill as a 500.
      const payerName = payer?.name || 'Someone';
      // All at once; one failed push does not stop the rest.
      await Promise.allSettled(
        shares
          .filter((share) => share.userId !== payerId && !share.settled)
          // The OUTSTANDING figure, not the share.
          .map((share) => pushIfOffline(io, share.userId,
            'Bill split created',
            `You owe ${payerName} $${share.outstanding.toFixed(2)} for ${flockName}`,
            { type: 'bill_created', flockId: String(flockId), fromUserId: String(payerId) }
          ))
      );
    } catch (err) {
      console.error('Bill create error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to create bill split' });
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

      const billResult = await pool.query(
        `SELECT bs.*, u.name AS payer_name
         FROM bill_splits bs
         LEFT JOIN users u ON u.id = bs.paid_by
         WHERE bs.flock_id = $1`,
        [flockId]
      );
      if (billResult.rows.length === 0) {
        return res.status(404).json({ error: 'No bill found for this flock' });
      }

      const bill = billResult.rows[0];
      const totalWithTip = Math.round(parseFloat(bill.total_amount) * (1 + parseFloat(bill.tip_percent) / 100) * 100) / 100;

      const sharesResult = await pool.query(
        `SELECT bss.*, u.name, (u.is_banned IS TRUE) AS holder_banned FROM bill_split_shares bss
         JOIN users u ON u.id = bss.user_id
         WHERE bss.bill_id = $1
         ORDER BY bss.id`,
        [bill.id]
      );

      // Same block rule as the bill_created fan-out.
      const invisible = new Set(await getInvisibleUserIds(userId));

      // With no payer it is an estimate, or a bill whose payer's account is gone (had_payer).
      const hasPayer = bill.paid_by !== null && bill.paid_by !== undefined;
      const estimate = !hasPayer && bill.had_payer !== true;
      const visibleRows = sharesResult.rows.filter((s) => !invisible.has(s.user_id));
      const payerShown = { id: bill.paid_by, name: invisible.has(bill.paid_by) ? null : bill.payer_name };

      // Who is on it and nothing more (migration 089).
      if (isQuarantined(bill)) {
        return res.json({
          bill: {
            id: bill.id,
            flockId: bill.flock_id,
            quarantined: true,
            totalAmount: null,
            tipPercent: null,
            totalWithTip: null,
            splitType: null,
            hasPayer,
            estimate,
            paidBy: payerShown,
            fullySettled: null,
            settledCount: null,
            shareCount: null,
            shares: visibleRows.map((s) => ({
              userId: s.user_id,
              name: s.name,
              amount: null,
              paidAmount: null,
              outstanding: null,
              committed: null,
              settled: null,
              settledAt: null,
            })),
            createdAt: bill.created_at,
          },
        });
      }

      // A shell's figures are the budget ceiling, so they show exactly when routes/budget.js shows
      // it.
      let published = null;
      if (estimate) {
        published = await shownCeiling((q, p) => pool.query(q, p), flockId);
      }
      // A ban does not hide its debt from the person it is owed to.
      const bannedHolders = sharesResult.rows.filter((s) => s.holder_banned === true).map((s) => s.user_id);
      let blockedWithViewer = NOBODY;
      if (bannedHolders.length > 0) {
        const blocked = await pool.query(
          `SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = $1 AND blocked_id = ANY($2::int[])
           UNION
           SELECT blocker_id AS id FROM user_blocks WHERE blocked_id = $1 AND blocker_id = ANY($2::int[])`,
          [userId, bannedHolders]
        );
        blockedWithViewer = new Set(blocked.rows.map((r) => r.id));
      }
      const hidesAShare = sharesResult.rows.some((s) => invisible.has(s.user_id)
        && (s.holder_banned !== true || blockedWithViewer.has(s.user_id)));
      const showTotals = !estimate && !hidesAShare;
      // The shares somebody can still settle: all but a banned account's.
      const settleable = sharesResult.rows.filter((s) => s.holder_banned !== true);
      const figuresOf = (s) => {
        if (estimate) {
          if (published == null) return { amount: null, paidAmount: null, outstanding: null };
          // An estimate has no credit: only /create writes paid_amount.
          return { amount: published, paidAmount: 0, outstanding: outstandingOn(published, 0, s.settled) };
        }
        return {
          amount: parseFloat(s.amount),
          // Carried from earlier versions of this bill.
          paidAmount: parseFloat(s.paid_amount == null ? 0 : s.paid_amount),
          outstanding: outstandingOn(s.amount, s.paid_amount, s.settled),
        };
      };

      res.json({
        bill: {
          id: bill.id,
          flockId: bill.flock_id,
          totalAmount: showTotals ? parseFloat(bill.total_amount) : null,
          tipPercent: parseFloat(bill.tip_percent),
          totalWithTip: showTotals ? totalWithTip : null,
          splitType: bill.split_type,
          // The client must not offer a way to pay nobody.
          hasPayer,
          // False on a bill whose payer deleted their account, which keeps its total and its rows.
          estimate,
          quarantined: false,
          paidBy: payerShown,
          // Not a banned account's: it can never sign in to settle, so the bill would stay open for
          // good. Its row stays.
          fullySettled: settleable.length > 0 && settleable.every((s) => !!s.settled),
          settledCount: settleable.filter((s) => !!s.settled).length,
          shareCount: settleable.length,
          shares: visibleRows.map((s) => ({
            userId: s.user_id,
            name: s.name,
            ...figuresOf(s),
            committed: s.committed,
            settled: s.settled,
            settledAt: s.settled_at,
          })),
          createdAt: bill.created_at,
        },
      });
    } catch (err) {
      console.error('Get bill error:', err);
      res.status(500).json({ error: 'Failed to get bill split' });
    }
  }
);

router.post('/:flockId/settle',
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

      const billResult = await pool.query(
        'SELECT id FROM bill_splits WHERE flock_id = $1',
        [flockId]
      );
      if (billResult.rows.length === 0) {
        return res.status(404).json({ error: 'No bill found for this flock' });
      }
      const billId = billResult.rows[0].id;

      // IS NOT TRUE, because settled may be NULL. The flock row first, because /create rewrites
      // shares under it.
      const client = await pool.connect();
      let updateResult;
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
        updateResult = await client.query(
          `UPDATE bill_split_shares SET settled = true, settled_at = NOW()
           WHERE bill_id = $1 AND user_id = $2 AND settled IS NOT TRUE
             AND EXISTS (SELECT 1 FROM bill_splits WHERE id = $1 AND paid_by IS NOT NULL AND quarantined IS NOT TRUE)
           RETURNING *`,
          [billId, userId]
        );
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      if (updateResult.rows.length === 0) {
        // Nothing moved, and the three reasons are three different answers.
        const existing = await pool.query(
          `SELECT bss.settled, bs.paid_by, bs.quarantined
             FROM bill_split_shares bss
             JOIN bill_splits bs ON bs.id = bss.bill_id
            WHERE bss.bill_id = $1 AND bss.user_id = $2`,
          [billId, userId]
        );
        if (existing.rows.length === 0) {
          return res.status(404).json({ error: 'No share found for you on this bill' });
        }
        // First, so the answer says nothing about the flag.
        if (isQuarantined(existing.rows[0])) {
          return res.status(409).json(QUARANTINED);
        }
        if (existing.rows[0].paid_by == null) {
          // Both no-payer states end the same way: somebody posts the bill with a payer.
          return res.status(409).json({
            error: 'Nobody is recorded as having paid this bill, so there is nothing to settle up. Add the bill again with who paid.',
            reason: 'no_payer',
          });
        }
        return res.json({ settled: true, alreadySettled: true, bill_tally: await billTallyFor(billId) });
      }

      let tally = null;
      try { tally = await billTallyFor(billId); } catch (tallyErr) {
        console.error('Settle tally failed:', tallyErr.message);
      }
      const io = req.app.get('io');
      if (io) {
        try {
          // The two below name nobody, so they are not filtered.
          await emitToFlockMembers(io, flockId, 'share_settled', {
            flockId,
            userId,
            userName: req.user.name,
          }, await visibleRecipients(flockId, userId));

          if (tally) {
            await emitToFlockMembers(io, flockId, 'bill_tally', { flockId, ...tally });
            if (tally.fullySettled) {
              await emitToFlockMembers(io, flockId, 'bill_fully_settled', { flockId });
            }
          }
        } catch (emitErr) {
          console.error('Settle fan-out failed:', emitErr.message);
        }
      }

      res.json({ settled: true, ...(tally || {}) });

      // `bill_created` tells you that you OWE.
      if (isPushConfigured()) {
        try {
          // Both facts in one round trip, and only on the path that uses them.
          const payerRow = await pool.query(
            `SELECT bs.paid_by, f.name AS flock_name
               FROM bill_splits bs
               JOIN flocks f ON f.id = bs.flock_id
              WHERE bs.id = $1`,
            [billId]
          );
          const payerId = payerRow.rows[0]?.paid_by;
          const settledRow = updateResult.rows[0] || {};
          const amount = outstandingOn(settledRow.amount, settledRow.paid_amount, false);
          // Nobody is told they paid themselves back.
          if (payerId && Number(payerId) !== Number(userId)) {
            const flockName = payerRow.rows[0]?.flock_name || 'your plan';
            const money = Number.isFinite(amount) ? ` $${amount.toFixed(2)}` : '';
            // Flock did not see this money, so it must not say "You got paid back".
            await pushIfOffline(io, payerId,
              'Marked as paid back',
              `${req.user.name} says they paid you${money} for ${flockName}. Check your payment app.`,
              { type: 'bill_settled', flockId: String(flockId), fromUserId: String(userId) }
            );
          }
        } catch (pushErr) {
          console.error('Bill settled push error:', pushErr.message);
        }
      }
    } catch (err) {
      console.error('Settle error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to settle share' });
    }
  }
);

// Settling is one tap with no confirmation, so a slip has to be undoable.
router.post('/:flockId/unsettle',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // Under the lock, so somebody leaving cannot take a report back afterwards.
      const client = await pool.connect();
      let updateResult;
      let billId;
      let payerId;
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
        const memberCheck = await client.query(
          "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
          [flockId, userId]
        );
        if (memberCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'You are not a member of this flock' });
        }
        const billResult = await client.query(
          'SELECT id, paid_by, quarantined FROM bill_splits WHERE flock_id = $1',
          [flockId]
        );
        if (billResult.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'No bill found for this flock' });
        }
        // A quarantined bill's flags never move, and the refusal comes before anything that says
        // what they are.
        if (isQuarantined(billResult.rows[0])) {
          await client.query('ROLLBACK');
          return res.status(409).json(QUARANTINED);
        }
        billId = billResult.rows[0].id;
        payerId = billResult.rows[0].paid_by;
        if (payerId != null && Number(payerId) === Number(userId)) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: 'You are the person who paid this bill, so there is nothing of yours to mark unpaid.',
            reason: 'payer',
          });
        }
        updateResult = await client.query(
          `UPDATE bill_split_shares SET settled = false, settled_at = NULL
           WHERE bill_id = $1 AND user_id = $2 AND settled IS TRUE AND paid_amount < amount
           RETURNING *`,
          [billId, userId]
        );
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      if (updateResult.rows.length === 0) {
        const existing = await pool.query(
          'SELECT settled, amount, paid_amount FROM bill_split_shares WHERE bill_id = $1 AND user_id = $2',
          [billId, userId]
        );
        if (existing.rows.length === 0) {
          return res.status(404).json({ error: 'No share found for you on this bill' });
        }
        const row = existing.rows[0];
        if (row.settled && Number(row.amount) === 0) {
          return res.status(409).json({
            error: 'Your share of this bill is $0.00, so there is nothing to mark unpaid.',
            reason: 'zero_share',
          });
        }
        if (row.settled && outstandingOn(row.amount, row.paid_amount, false) === 0) {
          return res.status(409).json({
            error: 'What you paid on an earlier version of this bill already covers your share, so there is nothing to mark unpaid.',
            reason: 'credit',
          });
        }
        // Already unsettled. What the caller wanted is already true.
        return res.json({ settled: false, alreadyUnsettled: true, bill_tally: await billTallyFor(billId) });
      }

      // After the commit; a failure is logged.
      let tally = null;
      try { tally = await billTallyFor(billId); } catch (tallyErr) {
        console.error('Unsettle tally failed:', tallyErr.message);
      }
      res.json({ settled: false, ...(tally || {}) });

      const io = req.app.get('io');
      if (io) {
        try {
          // Names somebody, so it is block-filtered.
          await emitToFlockMembers(io, flockId, 'share_unsettled', {
            flockId,
            userId,
            userName: req.user.name,
          }, await visibleRecipients(flockId, userId));
          // Names nobody, so everybody gets it, and a header can come back down from All settled
          // up.
          if (tally) await emitToFlockMembers(io, flockId, 'bill_tally', { flockId, ...tally });
        } catch (emitErr) {
          console.error('Unsettle fan-out failed:', emitErr.message);
        }
      }
    } catch (err) {
      console.error('Unsettle error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to mark the share unpaid' });
    }
  }
);

// Once an hour per plan, claimed in push_debounce (migration 050) so a deploy does not reset it,
// and only once every refusal has passed.
const BILL_REMINDER_WINDOW_MINUTES = 60;
const BILL_REMINDER_CLAIM_SQL = `
  INSERT INTO push_debounce (debounce_key, sent_at)
  VALUES ($1, NOW())
  ON CONFLICT (debounce_key) DO UPDATE
     SET sent_at = NOW()
   WHERE push_debounce.sent_at < NOW() - ($2::int * INTERVAL '1 minute')
  RETURNING debounce_key`;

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

      const billResult = await pool.query(
        `SELECT bs.id, bs.paid_by, bs.quarantined, f.name AS flock_name
           FROM bill_splits bs
           JOIN flocks f ON f.id = bs.flock_id
          WHERE bs.flock_id = $1`,
        [flockId]
      );
      if (billResult.rows.length === 0) {
        return res.status(404).json({ error: 'No bill found for this flock' });
      }
      const bill = billResult.rows[0];
      // First, so the answer says nothing about the flags.
      if (isQuarantined(bill)) {
        return res.status(409).json(QUARANTINED);
      }
      if (bill.paid_by == null) {
        return res.status(409).json({
          error: 'Nobody is recorded as having paid this bill, so nobody owes a reminder.',
          reason: 'no_payer',
        });
      }
      if (Number(bill.paid_by) !== Number(userId)) {
        return res.status(403).json({ error: 'Only the person who paid can send reminders' });
      }

      // A banned account cannot sign in to pay, and the bill does not count its share.
      const owing = await pool.query(
        `SELECT bss.user_id
           FROM bill_split_shares bss
           JOIN flock_members fm ON fm.flock_id = $2 AND fm.user_id = bss.user_id AND fm.status = 'accepted'
           JOIN users u ON u.id = bss.user_id AND u.is_banned IS NOT TRUE
          WHERE bss.bill_id = $1 AND bss.settled IS NOT TRUE AND bss.user_id <> $3
            AND bss.amount > COALESCE(bss.paid_amount, 0)`,
        [bill.id, flockId, userId]
      );
      if (owing.rows.length === 0) {
        // A share kept by somebody who left the plan is still open on the bill.
        const left = await pool.query(
          `SELECT 1
             FROM bill_split_shares bss
             JOIN users u ON u.id = bss.user_id AND u.is_banned IS NOT TRUE
            WHERE bss.bill_id = $1 AND bss.settled IS NOT TRUE AND bss.user_id <> $2
              AND bss.amount > COALESCE(bss.paid_amount, 0)
            LIMIT 1`,
          [bill.id, userId]
        );
        if (left.rows.length > 0) {
          return res.status(409).json({ error: 'Whoever still owes you has left this plan, so there is nobody to remind.', reason: 'debtors_left' });
        }
        return res.status(409).json({ error: 'Everyone has paid you back, so there is nobody to remind.', reason: 'settled' });
      }

      // Read before the claim, so a failed read does not use up the hour.
      const io = req.app.get('io');
      const invisible = new Set(await getInvisibleUserIds(userId));

      const claim = await pool.query(BILL_REMINDER_CLAIM_SQL, [`bill_remind:${flockId}`, BILL_REMINDER_WINDOW_MINUTES]);
      if (claim.rowCount === 0) {
        return res.status(429).json({ error: 'You already sent a reminder in the last hour. Try again later.' });
      }

      const flockName = bill.flock_name || 'your plan';
      const payerName = req.user.name || 'The person who paid';
      const ids = owing.rows.map((r) => r.user_id);

      // Not to a pair with a block between them: it names the payer.
      for (const id of ids) {
        if (!io || invisible.has(id)) continue;
        io.to(`user:${id}`).emit('bill_reminder', { flockId, flockName, fromName: payerName });
      }

      // A share the payer's bill hides stays a count.
      const named = ids.length === 1 && !invisible.has(ids[0]);
      res.json(named ? { reminded: 1, remindedId: ids[0] } : { reminded: ids.length });

      try {
        await Promise.allSettled(ids.map((id) => pushAlways(
          id,
          'Bill reminder',
          `${payerName} is waiting on your share for ${flockName}`,
          { type: 'bill_reminder', flockId: String(flockId), fromUserId: String(userId) }
        )));
      } catch (pushErr) {
        console.error('Bill reminder push error:', pushErr.message);
      }
    } catch (err) {
      console.error('Bill remind error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to send reminders' });
    }
  }
);

// POST /api/billing/:flockId/ghost-commit — Pre-commit estimated share (ghost mode)
router.post('/:flockId/ghost-commit',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // The lock /create holds, or it could finish in between and this would add a share to a bill
      // with a payer, whose handles that opens.
      const client = await pool.connect();
      let estimatedShare;
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);

        const memberCheck = await client.query(
          "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
          [flockId, userId]
        );
        if (memberCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'You are not a member of this flock' });
        }

        const flockResult = await client.query(
          'SELECT budget_ceiling, budget_locked, status, ghost_mode_enabled FROM flocks WHERE id = $1',
          [flockId]
        );
        if (flockResult.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Flock not found' });
        }
        if (flockResult.rows[0].status === 'completed' || flockResult.rows[0].status === 'cancelled') {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: 'This plan is finished and cannot accept budget commitments',
            code: 'FLOCK_CLOSED',
          });
        }

        if (!flockResult.rows[0].ghost_mode_enabled) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Ghost mode is not enabled for this flock' });
        }
        // Settled and banded: this is stored in a share and served later, so a live number could be
        // read back from the difference of two.
        const ceiling = settledCeiling(flockResult.rows[0].budget_locked, flockResult.rows[0].budget_ceiling);
        if (!ceiling) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'The group budget is not set yet, so we cannot estimate a share',
          });
        }

        // Only once settled, so an open budget never says who left.
        if (!(await settledCrowdHolds((q, p) => client.query(q, p), flockId))) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Ghost commit opens after at least 3 people have submitted budgets' });
        }

        const memberCountResult = await client.query(
          "SELECT COUNT(*) AS count FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
          [flockId]
        );
        const memberCount = parseInt(memberCountResult.rows[0].count);
        // The column is DECIMAL(8,2).
        const estimatedTotal = Math.min(Math.round(ceiling * memberCount * 100) / 100, 999999.99);
        estimatedShare = ceiling;

        let billId;
        const existingBill = await client.query(
          'SELECT id, paid_by, had_payer, quarantined FROM bill_splits WHERE flock_id = $1',
          [flockId]
        );

        // A quarantined bill takes no new commitment (migration 089).
        if (isQuarantined(existingBill.rows[0])) {
          await client.query('ROLLBACK');
          return res.status(409).json(QUARANTINED);
        }

        if (existingBill.rows.length > 0) {
          // That share would also open /payment-links, with the payer's handles.
          if (existingBill.rows[0].paid_by !== null || existingBill.rows[0].had_payer === true) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'The bill for this flock is already in, so there is nothing to pre-commit' });
          }
          billId = existingBill.rows[0].id;
        } else {
          // UNIQUE(flock_id), and another writer may get there first.
          const newBill = await client.query(
            `INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent)
             VALUES ($1, $2, 'equal', NULL, 0)
             ON CONFLICT (flock_id) DO UPDATE SET flock_id = EXCLUDED.flock_id
             RETURNING id, paid_by, had_payer`,
            [flockId, estimatedTotal]
          );
          if (newBill.rows[0].paid_by !== null && newBill.rows[0].paid_by !== undefined) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'The bill for this flock is already in, so there is nothing to pre-commit' });
          }
          if (newBill.rows[0].had_payer === true) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'The bill for this flock is already in, so there is nothing to pre-commit' });
          }
          billId = newBill.rows[0].id;
        }

        await client.query(
          `INSERT INTO bill_split_shares (bill_id, user_id, amount, committed, settled)
           VALUES ($1, $2, $3, true, false)
           ON CONFLICT (bill_id, user_id) DO UPDATE
           SET committed = true`,
          [billId, userId, estimatedShare]
        );

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // After the commit, so a failure must not be a 500.
      const io = req.app.get('io');
      if (io) {
        try {
          // Blocks: names a person AND the money they just committed to.
          await emitToFlockMembers(io, flockId, 'ghost_committed', {
            flockId,
            userId,
            userName: req.user.name,
            estimatedShare,
          }, await visibleRecipients(flockId, userId));
        } catch (emitErr) {
          console.error('Ghost commit fan-out failed:', emitErr.message);
        }
      }

      res.json({ committed: true, estimatedShare });
    } catch (err) {
      console.error('Ghost commit error:', err);
      res.status(500).json({ error: 'Failed to commit' });
    }
  }
);

router.get('/:flockId/payment-links',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // A share row outlives leaving, and this shows payment handles.
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      const billResult = await pool.query(
        `SELECT bs.id, bs.paid_by, bs.flock_id, f.name AS flock_name, bs.quarantined
         FROM bill_splits bs
         JOIN flocks f ON f.id = bs.flock_id
         WHERE bs.flock_id = $1`,
        [flockId]
      );
      if (billResult.rows.length === 0) {
        return res.status(404).json({ error: 'No bill found for this flock' });
      }
      const bill = billResult.rows[0];
      // On a quarantined bill that share can hold somebody else's budget answer.
      if (isQuarantined(bill)) return res.status(409).json(QUARANTINED);
      if (await refuseIfBlockedPayer(res, userId, bill.paid_by)) return;
      if (noPayerRefusal(res, bill.paid_by)) return;

      // So the sheet can say "$70.00 of $100.00, $30.00 already paid".
      const shareResult = await pool.query(
        'SELECT amount, settled, paid_amount FROM bill_split_shares WHERE bill_id = $1 AND user_id = $2',
        [bill.id, userId]
      );
      if (shareResult.rows.length === 0) {
        return res.status(404).json({ error: 'No share found for you' });
      }
      const shareRow = shareResult.rows[0];
      const shareAmount = parseFloat(shareRow.amount);
      const paidAmount = shareRow.paid_amount == null ? 0 : parseFloat(shareRow.paid_amount);
      const amount = outstandingOn(shareRow.amount, shareRow.paid_amount, shareRow.settled);

      const payerResult = await pool.query(
        'SELECT name, venmo_username, cashapp_cashtag, zelle_identifier FROM users WHERE id = $1',
        [bill.paid_by]
      );
      if (payerResult.rows.length === 0) {
        return res.status(404).json({ error: 'Payer not found' });
      }

      const payer = payerResult.rows[0];
      const note = `Flock - ${bill.flock_name}`;
      const encodedNote = encodeURIComponent(note);
      const methods = [];

      // Handles are free text: `me&amount=500` would add a second amount.
      if (payer.venmo_username) {
        const u = payer.venmo_username;
        const uEnc = encodeURIComponent(u);
        methods.push({
          method: 'venmo',
          label: 'Venmo',
          handle: `@${u}`,
          deepLink: `venmo://paycharge?txn=pay&recipients=${uEnc}&amount=${amount}&note=${encodedNote}`,
          webLink: `https://venmo.com/${uEnc}?txn=pay&amount=${amount}&note=${encodedNote}`,
        });
      }

      if (payer.cashapp_cashtag) {
        const tag = payer.cashapp_cashtag;
        const tagEnc = encodeURIComponent(tag);
        methods.push({
          method: 'cashapp',
          label: 'Cash App',
          handle: `$${tag}`,
          deepLink: `cashapp://cash.app/pay/$${tagEnc}?amount=${amount}&note=${encodedNote}`,
          webLink: `https://cash.app/$${tagEnc}/${amount}`,
        });
      }

      if (payer.zelle_identifier) {
        methods.push({
          method: 'zelle',
          label: 'Zelle',
          handle: payer.zelle_identifier,
          deepLink: null,
          webLink: null,
          instructions: `Open your banking app and send $${amount.toFixed(2)} to ${payer.zelle_identifier} via Zelle`,
        });
      }

      res.json({ amount, shareAmount, paidAmount, payTo: payer.name, note, methods });
    } catch (err) {
      console.error('Payment links error:', err);
      res.status(500).json({ error: 'Failed to generate payment links' });
    }
  }
);

module.exports = router;
