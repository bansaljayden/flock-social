const express = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');

const { pushIfOffline, pushAlways, isPushConfigured } = require('../services/pushHelper');

const router = express.Router();
router.use(authenticate);

// "Billing" here means who owes whom for dinner. Flock Pro lives in
// services/entitlements.js, and the only thing that decides who has paid is the
// column users.is_premium, written by exactly one writer in this repo:
// routes/revenuecat.js.
//
// Nothing below is premium-gated and nothing below reads a premium claim off the
// request. That is a fact worth writing down rather than leaving to be
// rediscovered, because the day a Pro-only bill feature is added the cheapest
// way to write it is `if (req.body.isPremium)` — and frontend gating is
// cosmetic, so a client claim is not evidence of anything. Any gate added here
// must ask services/entitlements.js, which reads the column on every call with
// no cache. __tests__/billingWebhookTrust.test.js fails if a premium claim is
// ever read off req.body, req.query, req.params or a header in this file.

// SERIAL ids are INT4; an id/payer past this 500s on the query rather than 400ing (same
// class as routesReliability.test.js; friends.js bounds user ids the same way).
const INT4_MAX = 2147483647;

// Every event in this file used to go to `io.to('flock:'+flockId)`. That room
// is NOT a membership list: sockets/handlers.js `join_flock` checks membership
// ONCE, when the client opens the flock screen, and then the socket stays in
// the room for the life of the connection. Two things follow, and `bill_created`
// carries the single most sensitive payload on any room surface — every
// member's name paired with the exact dollar amount they owe:
//
// So bill events fan out to each accepted member's PERSONAL room, with the
// membership re-read from the database at emit time. The helper lives in
// sockets/handlers.js next to the room bookkeeping it compensates for, so that
// this rule has ONE definition — routes/guest.js and routes/flocks.js reach for
// the same module for the same reason.
const { emitToFlockMembers, emitToFlockExcludingBlocked } = require('../sockets/handlers');

// THE TALLY OVER EVERY ROW, after a settlement moved. GET /:flockId computes
// fullySettled, settledCount and shareCount over all rows and then sends
// `shares` with anyone the viewer has blocked removed, so the client's header
// cannot be rebuilt from the array it holds. share_settled and share_unsettled
// name the actor and are therefore block-filtered, which left a viewer who had
// blocked the actor holding a header that could not move again until a
// refresh: it kept saying All settled up over a debt that had been taken back
// (audit, 2026-09-05). This tally names nobody, so it goes
// to every member, and it rides on the settle and unsettle responses too so
// the actor's own sheet sets it rather than guessing. `IS TRUE` for the reason
// the old count used IS NOT TRUE: settled has no NOT NULL constraint.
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
// Imported from routes/budget.js — the route that owns the banding rule — so
// there is one implementation of the thresholds rather than two that can drift.
const { settledCeiling, settledCrowdHolds, shownCeiling } = require('./budget');
// Shape before content — see validators/shape.js.
const { scalarOnly } = require('../validators/shape');

// Refuses a settle-up flow whose whole payload is one blocked person's identity
// (name + Venmo / Cash App / Zelle handle — a stronger identifier than anything
// the bill sheet renders). GET /:flockId withholds a blocked payer's NAME, so
// handing over their payment handles one tap later would have made that
// redaction decorative.
async function refuseIfBlockedPayer(res, userId, payerId) {
  if (payerId == null) return false;
  if (await isBlockedBetween(userId, payerId)) {
    res.status(403).json({ error: 'You can no longer interact with this user.' });
    return true;
  }
  return false;
}

// NOBODY IS ON THE OTHER END OF THIS PAYMENT (bill split audit 2026-08-26).
function noPayerRefusal(res, payerId) {
  if (payerId != null) return false;
  res.status(409).json({
    error: 'Nobody is recorded as having paid this bill, so there is no one to pay. Add the bill again with who paid.',
    reason: 'no_payer',
  });
  return true;
}

// Integer cents, because that is the only representation in which "100 minus 30" is
// exactly 70 and not a float that renders as 69.99999.
function outstandingOn(amount, paidAmount, settled) {
  if (settled) return 0;
  const shareCents = Math.round(Number(amount) * 100);
  const paidCents = Math.round(Number(paidAmount == null ? 0 : paidAmount) * 100);
  if (!Number.isFinite(shareCents)) return 0;
  return Math.max(0, shareCents - (Number.isFinite(paidCents) ? paidCents : 0)) / 100;
}

// `bill_created` names EVERY member and the exact amount each one owes, so it is not an
// event with one actor to filter on — every recipient needs their own view of it.
const NOBODY = new Set();

// A bill made since carries only figures somebody typed and the published, banded budget
// number, which is why nothing finer than this is needed for it.
const QUARANTINED = {
  error: 'Bills from before August 27 can no longer be changed or settled in Flock, and their amounts are no longer shown.',
  code: 'BILL_QUARANTINED',
};
const isQuarantined = (billRow) => !!billRow && billRow.quarantined === true;

// One query for the whole member set, not one per recipient: {id -> Set(ids
// invisible to them)}, both directions of every block.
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

// Not sockets/handlers.js's emitToFlockExcludingBlocked, which also drops the
// ACTOR from the recipient list: right for the flock events it was written for,
// wrong here, because the person who just settled needs their own bill sheet to
// update on their other devices.
async function visibleRecipients(flockId, actorId) {
  const members = await pool.query(
    "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
    [flockId]
  );
  const invisible = new Set(await getInvisibleUserIds(actorId));
  return members.rows.map((r) => r.user_id).filter((id) => !invisible.has(id));
}

// Same membership rule as emitToFlockMembers (re-read at emit time, personal
// rooms), with a per-recipient payload on top.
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
    // See "Verify payer is a member" below.
    body('paidBy').optional({ values: 'null' }).isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid payer ID'),
    body('customShares').optional({ values: 'null' }).isArray({ max: 100 }).withMessage('Too many custom shares'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;
      // `??`, not a destructuring default: a default only fires for `undefined`,
      // and the validators above now let an explicit `null` through as "absent"
      // (an earlier change — `.optional()` skipping only undefined is what made the
      // feedback route refuse every honest submission). A null splitType would
      // otherwise have been written to bill_splits.split_type as SQL NULL and
      // handed back by GET /:flockId as the split type the client renders.
      const { totalAmount, paidBy, customShares } = req.body;
      const tipPercent = req.body.tipPercent ?? 0;
      const splitType = req.body.splitType ?? 'equal';
      const payerId = paidBy ? parseInt(paidBy) : userId;

      // Quantize the two inputs to the precision their columns actually hold, BEFORE
      // anything is computed from them or written.
      const billTotal = Math.round(Number(totalAmount) * 100) / 100;
      const tipPct = Math.round(Number(tipPercent) * 10) / 10;

      // Calculate total with tip
      const totalWithTip = Math.round(billTotal * (1 + tipPct / 100) * 100) / 100;
      // The one figure every split below is checked against and divided from,
      // in the integer cents all of the arithmetic is done in.
      const totalCents = Math.round(totalWithTip * 100);

      // The INSERT underneath then wrote the REQUESTED split type into
      // bill_splits.split_type regardless.
      const useCustomShares = !!(splitType === 'custom' && customShares && customShares.length > 0);
      const effectiveSplit = useCustomShares ? 'custom' : 'equal';

      // Filled inside the transaction, after the membership check and before
      // anything is written; see the note where it is read.
      let invisibleToCreator;

      const existingCommitments = new Map();
      const existingSettled = new Map();
      // What each of them has PAID so far, in cents, which is not the same thing as
      // whether they are settled.
      const existingPaidCents = new Map();
      // Filled under the flock lock below; spent by the credit block that sits just above
      // the UPSERT, which is where the reasoning lives.
      let retainedPaidCents = 0;
      // How many of those people's rows the second DELETE below leaves on the bill.
      let retainedRowCount = 0;
      // Rows of departed people whose allocation has to be restated as what
      // they paid so the sheet still adds up. See the credit block.
      const retainedRewrites = [];

      // THE GAP THIS USED TO DESCRIBE IS CLOSED. It said routes/flocks.js does
      // not take this row lock to leave or remove somebody, so a departure
      // could still commit between the read and the COMMIT below, and it left
      // that as "that file's change and not this one". That change was made:
      // POST /api/flocks/:id/leave now opens a transaction and takes the
      // identical `SELECT id FROM flocks WHERE id = $1 FOR UPDATE` on both its
      // creator and non-creator branches, and it is the only route that
      // removes a membership row (there is no separate kick). So a departure
      // and this handler serialise against each other.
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

        // Verify membership
        const memberCheck = await client.query(
          "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
          [flockId, userId]
        );
        if (memberCheck.rows.length === 0) {
          return refuse(403, { error: 'You are not a member of this flock' });
        }

        // Verify payer is a member, and 'member' means ACCEPTED. `paid_by` is
        // what GET /payment-links resolves into a Venmo, Cash App and Zelle
        // handle and what every "you owe {payerName}" push names, so a bill
        // attributed to somebody who declined, or who never answered the
        // invite, points the whole flock's money at a person with no claim on
        // it — and they cannot reach the sheet to hand it back, because every
        // route in this file gates on the same accepted status.
        const payerCheck = await client.query(
          "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
          [flockId, payerId]
        );
        if (payerCheck.rows.length === 0) {
          return refuse(400, { error: 'Payer must be a member of the flock' });
        }

        // Lowest user id carries it.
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

        // ON THE TRANSACTION'S OWN CLIENT, and that is a correction. This
        // read used to go through the pool, on the reasoning that a block is a
        // fact about two people rather than about the row this transaction
        // holds. That is true and it is not the point: `client` is already
        // checked out of a twenty-connection pool, and awaiting pool.query
        // here asks for a SECOND connection while holding the first. Twenty
        // concurrent bill splits would each hold one and each wait for a
        // twenty-first, which is a deadlock that resolves only by timeout and
        // looks like the database being slow.
        invisibleToCreator = new Set(await getInvisibleUserIds(userId, client));

        // Get flock name + creator. creator_id is an authorization input for
        // the existing-bill rules below, which is why it is read in here.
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
          // Three shares of 33.333333 on a $100.00 bill therefore passed the check (raw
          // sum 99.999999, within two cents) and then stored as 33.33 three times —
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
          // Access control: every share must belong to an accepted flock member —
          // otherwise arbitrary user ids could be assigned debt + pushed notifications.
          const memberIds = new Set(members.map(m => m.id));
          const invalidShare = parsed.find(s => !Number.isFinite(s.userId) || !memberIds.has(s.userId));
          if (invalidShare) {
            return refuse(400, { error: 'All custom shares must be for members of this flock' });
          }
        }

        const plannedShareIds = new Set(useCustomShares ? parsed.map((s) => s.userId) : members.map((m) => m.id));

        // Authorize replacement against the row that actually exists at commit time,
        // under the lock taken above.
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
            // The refusal carries the bill id so the client re-reads the bill instead of
            // staying on its stale state.
            return refuse(403, { error: 'Only the person who paid or the flock creator can change this bill', billId: existingBill.rows[0].id, code: 'NOT_PAYER' });

          } else if (payerId !== prevPayer && userId !== prevPayer) {
            // The clause above lets the flock creator correct a bill they did
            // not pay, which is the point of it: somebody has to be able to fix
            // a typed total when the payer has gone home. But nothing then
            // constrained `paidBy`, and `paid_by` is what GET /payment-links
            // resolves to a Venmo, Cash App and Zelle handle.
            return refuse(403, { error: 'Only the person who paid can hand this bill to someone else' });
          }
          hadRealPayer = prevPayer !== null;
          if (prevPayer !== null && prevPayer !== payerId) formerPayerId = prevPayer;
          const shareResult = await client.query(
            // `amount` and `paid_amount` ARE LOAD-BEARING, not decoration.
            'SELECT user_id, amount, paid_amount, committed, settled, settled_at FROM bill_split_shares WHERE bill_id = $1',
            [existingBill.rows[0].id]
          );
          // Rewrite the bill around a new payer and those records point at the wrong
          // person.
          if (formerPayerId !== null && shareResult.rows.some((row) => row.user_id !== formerPayerId
              && ((row.settled === true && Number(row.amount) > 0) || Number(row.paid_amount) > 0))) {
            return refuse(409, {
              error: 'Someone has already marked a payment to you on this bill, so it cannot be handed to someone else now. You can still correct the total.',
              code: 'PAYMENTS_RECORDED',
            });
          }
          // paid_by is ON DELETE SET NULL, so that bill reads payerless, and a payerless
          // bill takes first-bill rules: any member may post it naming themselves.
          if (prevPayer === null && existingBill.rows[0].had_payer === true
              && shareResult.rows.some((row) => (row.settled === true && Number(row.amount) > 0) || Number(row.paid_amount) > 0)) {
            return refuse(409, {
              error: 'Someone has already marked a payment on this bill to the person who paid it. That person has deleted their account, so the bill cannot be handed to someone else.',
              code: 'PAYMENTS_RECORDED',
            });
          }
          for (const row of shareResult.rows) {
            if (row.committed) existingCommitments.set(row.user_id, true);
            // The payer's share is auto-settled below as an artifact of having paid the
            // venue — it is NOT a record that they settled a debt.
            const payerArtifact = row.user_id === prevPayer && prevPayer !== payerId;
            const rowSettled = row.settled && !payerArtifact;
            // Nothing on it can be real money either: a payer change is refused once
            // anyone has paid (PAYMENTS_RECORDED above), so the payer's own row never
            // carries a payment.
            if (row.user_id === payerId && !plannedShareIds.has(row.user_id)) continue;
            // A SETTLED FLAG ON A BILL NOBODY PAID IS NOT A PAYMENT (bill split
            // audit 2026-08-26). `settled` means "this person paid the payer
            // back", and a bill with paid_by NULL has no payer to have paid
            // back. It is either a ghost-commit shell, where the only money in
            // play is an estimate off the budget ceiling, or a bill whose payer
            // deleted their account. Carrying the flag across from one was a
            // free dinner with no exploit needed and no trace left behind:
            // ghost-commit, then POST /settle against the shell, and when the
            // real bill lands your share is inserted settled = true. The payer
            // is never told you owe (the push loop skips settled shares), the
            // sheet shows you paid, and you were never billed.
            if (prevPayer === null) continue;
            // What this person has paid, read the way migration 061 defines the two
            // columns.
            const amountCents = Math.round(Number(row.amount) * 100);
            const creditCents = Math.round(Number(row.paid_amount == null ? 0 : row.paid_amount) * 100);
            if (!Number.isFinite(amountCents) || !Number.isFinite(creditCents)) continue;
            const paidCents = rowSettled ? Math.max(amountCents, creditCents) : creditCents;
            if (!plannedShareIds.has(row.user_id)) {
              // Counted here for the tallies on the response.
              if ((rowSettled && amountCents > 0) || creditCents > 0) retainedRowCount += 1;
              // Somebody who has paid and is not on the new split keeps their row,
              // because that row is the only record that they paid.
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

        // Keeping a settled row for somebody the rewrite dropped is right, because they
        // paid.
        const remainingCents = totalCents - retainedPaidCents;
        if (remainingCents < 0) {
          // More has been paid than the corrected bill is worth.
          return refuse(400, {
            error: `People who are no longer in this split have already paid $${(retainedPaidCents / 100).toFixed(2)} toward this bill, which is more than the new total of $${totalWithTip.toFixed(2)}. Pay them back directly or raise the total.`,
          });
        }

        // Calculate shares
        if (useCustomShares) {
          const sumRefusal = () => (retainedPaidCents > 0
            ? `People who are no longer in this split have already paid $${(retainedPaidCents / 100).toFixed(2)} toward this bill, so custom shares must add up to $${(remainingCents / 100).toFixed(2)}, not $${totalWithTip.toFixed(2)}`
            : `Custom shares must add up to $${totalWithTip.toFixed(2)}`);
          const sumCents = parsed.reduce((sum, s) => sum + s.cents, 0);
          const remainder = remainingCents - sumCents;
          if (Math.abs(remainder) > 2) {
            return refuse(400, { error: sumRefusal() });
          }
          // Within tolerance: absorb the last one or two cents rather than leaving them
          // unassigned.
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
          // Cents stay integers end to end and the divide by 100 happens once, at the
          // edge, which is the only place a rounding decision is made.
          const memberCount = members.length;
          const baseCents = Math.floor(remainingCents / memberCount);
          const remainderCents = remainingCents - baseCents * memberCount;

          shares = members.map((m, i) => ({
            userId: m.id,
            amount: (baseCents + (i < remainderCents ? 1 : 0)) / 100,
          }));
        }

        // had_payer (migration 086) is set here, beside the payer, because
        // this is the only statement in the app that stores one, and nothing
        // clears it. paid_by is ON DELETE SET NULL, so once this payer deletes
        // their account the row reads paid_by NULL exactly like a ghost-commit
        // shell, and had_payer is what still says that somebody rang this bill
        // up: GET /:flockId keeps its real figures, the ghost commit refuses
        // it, and a budget reset (routes/budget.js RESET_SHELL_SQL) leaves it.
        const billResult = await client.query(
          `INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent, had_payer)
           VALUES ($1, $2, $3, $4, $5, true)
           ON CONFLICT (flock_id) DO UPDATE
           SET total_amount = $2, split_type = $3, paid_by = $4, tip_percent = $5, had_payer = true, updated_at = NOW()
           RETURNING id`,
          [flockId, billTotal, effectiveSplit, payerId, tipPct]
        );
        billId = billResult.rows[0].id;

        // Delete existing shares (for re-creation).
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
          // A $0 share (the designated driver on a custom split) owes nothing, so it is
          // square from the start.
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
        // a throw from ROLLBACK (dead connection, already-aborted
        // transaction) replaced the real error with a useless one.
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
      // billTally in the client reads these three beside a `shares` array that has anyone
      // the viewer blocked removed, so the denominator has to come from here.
      const shareCount = shares.length + retainedRowCount;
      const settledCount = shares.filter((s) => s.settled).length + retainedRowCount;
      const bill = {
        id: billId,
        flockId,
        // These two were echoed straight back off the request body. An earlier change
        // fixed the TYPE (isFloat() accepts the string "90", so this endpoint
        // could answer with a string where GET /api/billing/:flockId always
        // answers with a number, and the client reaches for `?.toFixed(2)` on
        // them); the 2026-08-14 pass fixed the PRECISION, which was the same
        // mismatch a decimal place deeper. Both now come from the quantized
        // values above — the ones the columns will hold and the shares were
        // divided against.
        totalAmount: billTotal,
        tipPercent: tipPct,
        totalWithTip,
        // See the note where it is derived.
        splitType: effectiveSplit,
        // Always true on this path, because payerId is req.user.id or a validated member
        // id, never NULL.
        hasPayer: true,
        // And never an estimate, for the same reason: this route just stored
        // a payer. Same shape as GET /:flockId.
        estimate: false,
        // Nor quarantined: a quarantined bill is refused before anything is
        // written (migration 089).
        quarantined: false,
        paidBy: { id: payerId, name: payer?.name || 'Unknown' },
        fullySettled: shareCount > 0 && settledCount === shareCount,
        settledCount,
        shareCount,
        shares: shareDetails,
        createdAt: new Date().toISOString(),
      };

      // The response is the part the caller is waiting on and the part that must not
      // depend on Firebase being up.
      res.status(201).json({ bill: billFor(bill, invisibleToCreator) });

      const io = req.app.get('io');
      try {
        await emitBillCreated(io, flockId, bill);
      } catch (emitErr) {
        console.error('bill_created fan-out failed:', emitErr.message);
      }

      // Push notifications for bill split. try/catch rather than `.catch()` on
      // the return value: pushIfOffline is not guaranteed to hand back a
      // promise, and a TypeError here would land in the outer catch — which is
      // exactly the "committed bill reported as a 500" failure this block was
      // moved out of the transaction to prevent.
      const payerName = payer?.name || 'Someone';
      // Concurrent fan-out: a 20-member bill was 20 sequential Firebase round
      // trips holding the request open after the response. allSettled runs them
      // at once, never rejects (so no post-commit throw reaches the outer catch),
      // and lets one failed delivery not abort the rest.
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

// GET /api/billing/:flockId — Get bill split for a flock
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

      // WHOSE BILL IS THIS. paid_by NULL is not a rendering detail, it is two
      // real states the client had no way to tell apart from a finished bill
      // (bill split audit 2026-08-26), and it rendered both as "Paid by
      // Unknown" over a dollar total nobody had entered:
      const hasPayer = bill.paid_by !== null && bill.paid_by !== undefined;
      const estimate = !hasPayer && bill.had_payer !== true;
      const visibleRows = sharesResult.rows.filter((s) => !invisible.has(s.user_id));
      const payerShown = { id: bill.paid_by, name: invisible.has(bill.paid_by) ? null : bill.payer_name };

      // A quarantined bill (migration 089; see "Bills from before the budget settled
      // once" above) goes out as who is on it and nothing more.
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

      // A shell's numbers ARE the budget ceiling: ghost-commit writes the
      // banded ceiling into every share and ceiling * memberCount into the
      // total. So they are shown exactly when routes/budget.js shows the
      // ceiling: settled, over the crowd it settled over (shownCeiling).
      let published = null;
      if (estimate) {
        published = await shownCeiling((q, p) => pool.query(q, p), flockId);
      }
      // A ban keeps that account away from people; it does not make its debt a secret
      // from the person it is owed to.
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
          // No credit on an estimate: only /create writes paid_amount, and a
          // bill it wrote is not an estimate.
          return { amount: published, paidAmount: 0, outstanding: outstandingOn(published, 0, s.settled) };
        }
        return {
          amount: parseFloat(s.amount),
          // The credit carried from earlier versions of this bill and what is
          // still owed after it, see outstandingOn.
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
          // Nobody is recorded as having paid. The client must not offer a way
          // to pay them or a way to mark them paid.
          hasPayer,
          // false on a bill whose payer deleted their account, which keeps its total and
          // its rows.
          estimate,
          // See the quarantine branch above; this bill is not one.
          quarantined: false,
          paidBy: payerShown,
          // Every share, that is, but a banned account's. A bill posted before
          // the ban keeps their row, and a banned account can never sign in
          // to settle it, so counting it meant the bill could never read as
          // settled at all (memberBoundToBill in routes/flocks.js leaves it
          // out for the same reason). The row itself stays, as the record of
          // what they owe.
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

// POST /api/billing/:flockId/settle — Mark current user's share as settled
router.post('/:flockId/settle',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // Membership, like every other route in this file.
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // Find the bill
      const billResult = await pool.query(
        'SELECT id FROM bill_splits WHERE flock_id = $1',
        [flockId]
      );
      if (billResult.rows.length === 0) {
        return res.status(404).json({ error: 'No bill found for this flock' });
      }
      const billId = billResult.rows[0].id;

      // Mark as settled. Two conditions were added to this WHERE clause by the
      // bill split audit of 2026-08-26, and both of them are about real money.
      //
      // Two things came off the rewrite. settled_at, the one record of WHEN a
      // debt was cleared, drifted forward to whenever the button was last
      // pressed. And the push at the bottom of this handler fired again on
      // every one of those taps, so any member could tell the payer they had
      // been paid back as many times as they liked, from a control that is one
      // tap deep on the bill sheet with nothing in front of it. IS NOT TRUE
      // rather than = false for the same reason the fully-settled count below
      // uses it: the column has no NOT NULL constraint.
      //
      // AND IT TAKES THE FLOCK LOCK, because one statement is not enough
      // against /create. That route BEGINs, holds
      // `SELECT id FROM flocks WHERE id = $1 FOR UPDATE`, READS the existing
      // shares, and only then DELETEs and re-INSERTs them from that snapshot.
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
        // First, so the answer says nothing about the flag it is withholding:
        // not "already settled", not "nobody to pay".
        if (isQuarantined(existing.rows[0])) {
          return res.status(409).json(QUARANTINED);
        }
        if (existing.rows[0].paid_by == null) {
          // The way out of both no-payer states is the same, so the message names it:
          // somebody posts the bill with a payer on it.
          return res.status(409).json({
            error: 'Nobody is recorded as having paid this bill, so there is nothing to settle up. Add the bill again with who paid.',
            reason: 'no_payer',
          });
        }
        return res.json({ settled: true, alreadySettled: true, bill_tally: await billTallyFor(billId) });
      }

      // Emit settled event (per-member fan-out — see emitToFlockMembers).
      let tally = null;
      try { tally = await billTallyFor(billId); } catch (tallyErr) {
        console.error('Settle tally failed:', tallyErr.message);
      }
      const io = req.app.get('io');
      if (io) {
        try {
          // bill_fully_settled and bill_tally below name nobody and stay unfiltered:
          // "this bill is closed" and "2 of 3 rows are settled" are facts about the bill.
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
          // (A quarantined bill never gets here: the UPDATE above refuses it.)
          const settledRow = updateResult.rows[0] || {};
          const amount = outstandingOn(settledRow.amount, settledRow.paid_amount, false);
          // Nobody is told they paid themselves back, and a bill with no
          // recorded payer has nobody to tell.
          if (payerId && Number(payerId) !== Number(userId)) {
            const flockName = payerRow.rows[0]?.flock_name || 'your plan';
            const money = Number.isFinite(amount) ? ` $${amount.toFixed(2)}` : '';
            // FLOCK DID NOT SEE THIS MONEY (honesty pass 2026-08-26). "You got
            // paid back" is a statement of fact about a transfer this app never
            // touched. Nothing here processes, holds, guarantees or verifies a
            // payment: /payment-links hands the debtor off to Venmo, Cash App
            // or Zelle and the debtor comes back and taps a button. All the
            // server knows is that somebody SAID they paid. A payer who reads
            // "You got paid back" and stops checking their own payment app is
            // out of pocket on Flock's word, for a fact Flock does not have.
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

// POST /api/billing/:flockId/unsettle: take back a settlement you reported
//
// SETTLEMENT IS SELF-REPORTED AND WAS ONE-WAY (bill split audit 2026-08-26).
// Nothing in Flock observes a payment. The only thing that moves a share to
// settled is the debtor tapping "Mark as Paid (cash or other)", which sits one
// tap deep on the bill sheet, under the Settle Up button, with no confirmation
// in front of it and nothing that undoes it, not on this router and not anywhere
// in the app. A thumb landing an inch low erased a real debt permanently, told
// the payer they had been paid, and removed the person from the notification
// loop that would have chased them.
router.post('/:flockId/unsettle',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // A departure in the same window let a former member take a report back after
      // leaving.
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
        // A quarantined bill's flags do not move either way (migration 089),
        // and the refusal comes before anything that would say what they are.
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

      // The tally after the write; see billTallyFor. Post-commit, logged on
      // failure, and the response still says what is true.
      let tally = null;
      try { tally = await billTallyFor(billId); } catch (tallyErr) {
        console.error('Unsettle tally failed:', tallyErr.message);
      }
      res.json({ settled: false, ...(tally || {}) });

      // Post-response, like every other notification in this file: the write
      // has landed and a delivery failure must not answer 500 for it.
      const io = req.app.get('io');
      if (io) {
        try {
          // Names the person who took the report back, so it is block-filtered
          // like share_settled.
          await emitToFlockMembers(io, flockId, 'share_unsettled', {
            flockId,
            userId,
            userName: req.user.name,
          }, await visibleRecipients(flockId, userId));
          // And the tally, to everyone, naming nobody: the one event a viewer who has
          // blocked this person still receives, so their header can come back down from
          // All settled up.
          if (tally) await emitToFlockMembers(io, flockId, 'bill_tally', { flockId, ...tally });
        } catch (emitErr) {
          console.error('Unsettle fan-out failed:', emitErr.message);
        }
      }

      // No push, and this is a deliberate gap rather than an oversight.
    } catch (err) {
      console.error('Unsettle error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Failed to mark the share unpaid' });
    }
  }
);

// POST /api/billing/:flockId/remind: the payer asks the people who still owe
//
// Whoever covered the table had no way to chase what they were owed except to
// type it into the group chat, while the budget has had a one-tap reminder for
// the host all along (routes/budget.js POST /:flockId/remind). The only push a
// debtor ever got was the one sent when the bill was posted.
//
//   - ONCE AN HOUR PER PLAN. Claimed in push_debounce (migration 050), not a
//     Map: a Map is per process, so it is empty after every deploy and a
//     second server instance would keep a copy of its own, each allowing a
//     reminder of its own. An hour is also how long sweepPushMaintenance
//     keeps a row there, so the window and the table agree. Claimed only once
//     every refusal above has passed, so a refused tap does not burn it.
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
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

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
      // First, as /settle does, so the answer says nothing about the flags it
      // is withholding.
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

      const owing = await pool.query(
        `SELECT bss.user_id
           FROM bill_split_shares bss
           JOIN flock_members fm ON fm.flock_id = $2 AND fm.user_id = bss.user_id AND fm.status = 'accepted'
          WHERE bss.bill_id = $1 AND bss.settled IS NOT TRUE AND bss.user_id <> $3
            AND bss.amount > COALESCE(bss.paid_amount, 0)`,
        [bill.id, flockId, userId]
      );
      if (owing.rows.length === 0) {
        return res.status(409).json({ error: 'Everyone has paid you back, so there is nobody to remind.', reason: 'settled' });
      }

      const claim = await pool.query(BILL_REMINDER_CLAIM_SQL, [`bill_remind:${flockId}`, BILL_REMINDER_WINDOW_MINUTES]);
      if (claim.rowCount === 0) {
        return res.status(429).json({ error: 'You already sent a reminder in the last hour. Try again later.' });
      }

      const flockName = bill.flock_name || 'your plan';
      const payerName = req.user.name || 'The person who paid';
      const ids = owing.rows.map((r) => r.user_id);

      // The toast for anybody with the app open, to their personal room, and
      // not to a pair with a block between them (the toast names the payer).
      const io = req.app.get('io');
      if (io) {
        const invisible = new Set(await getInvisibleUserIds(userId));
        for (const id of ids) {
          if (invisible.has(id)) continue;
          io.to(`user:${id}`).emit('bill_reminder', { flockId, flockName, fromName: payerName });
        }
      }

      res.json({ reminded: ids.length });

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
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // THE SAME ROW /create HOLDS. The paid_by IS NULL check further down is
      // the guard that keeps a ghost commit off a real bill, and without this
      // lock it is a check-then-write across a transaction boundary: read
      // paid_by NULL, let /create run to completion with a custom split, then
      // INSERT anyway. The result is a share row on a bill that now has a
      // payer - which is the write primitive on someone else's split that
      // check exists to prevent, and which also passes the
      // `shareResult.rows.length === 0` gate in /payment-links and hands the
      // committer the payer's Venmo, Cash App and Zelle identifiers.
      const client = await pool.connect();
      let estimatedShare;
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);

        // Verify membership
        const memberCheck = await client.query(
          "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
          [flockId, userId]
        );
        if (memberCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: 'You are not a member of this flock' });
        }

        // Get budget ceiling and member count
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
        // Settled and banded, not raw and not live. estimatedShare below IS this
        // number on the wire and it is also WRITTEN into a bill_split_shares row
        // that GET /api/billing/:flockId serves back later, so a ghost commit
        // taken while the budget was still open would have persisted a snapshot
        // of the running minimum and let anyone difference two of them at leisure.
        const ceiling = settledCeiling(flockResult.rows[0].budget_locked, flockResult.rows[0].budget_ceiling);
        if (!ceiling) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'The group budget is not set yet, so we cannot estimate a share',
          });
        }

        // THE CROWD EVERY READER OF THE SETTLED NUMBER ASKS (routes/budget.js,
        // settledCrowdHolds). This count once read budget_submissions with no
        // join while the budget route counted present members, so the two
        // disagreed the moment somebody left. It was then aligned on present
        // members, which made the estimate refuse the moment a sharer left
        // after the settle, a refusal that named them as having shared. Both
        // routes now ask the crowd the budget settled over, and only once it
        // has settled (the check above), so an open budget's departed rows are
        // never counted into an answer a member can read.
        if (!(await settledCrowdHolds((q, p) => client.query(q, p), flockId))) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Ghost commit opens after at least 3 people have submitted budgets' });
        }

        // Get member count for estimated share
        const memberCountResult = await client.query(
          "SELECT COUNT(*) AS count FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
          [flockId]
        );
        const memberCount = parseInt(memberCountResult.rows[0].count);
        // bill_splits.total_amount is DECIMAL(8,2): ceiling (up to 10,000) times a large
        // roster overflowed the column and surfaced as a 500 instead of a placeholder
        // bill.
        const estimatedTotal = Math.min(Math.round(ceiling * memberCount * 100) / 100, 999999.99);
        estimatedShare = ceiling;

        // Create or find placeholder bill
        let billId;
        const existingBill = await client.query(
          'SELECT id, paid_by, had_payer, quarantined FROM bill_splits WHERE flock_id = $1',
          [flockId]
        );

        // A quarantined bill takes no new commitment (migration 089): even a shell from
        // then holds figures that are never shown again, and a commitment is one more row
        // on it.
        if (isQuarantined(existingBill.rows[0])) {
          await client.query('ROLLBACK');
          return res.status(409).json(QUARANTINED);
        }

        if (existingBill.rows.length > 0) {
          // Inserting that share also handed them /payment-links, which
          // discloses the payer's Venmo, Cash App and Zelle handles.
          if (existingBill.rows[0].paid_by !== null || existingBill.rows[0].had_payer === true) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'The bill for this flock is already in, so there is nothing to pre-commit' });
          }
          billId = existingBill.rows[0].id;
        } else {
          // On conflict, because bill_splits carries UNIQUE(flock_id) and this path takes
          // no flock row lock the way POST /:flockId/create does.
          const newBill = await client.query(
            `INSERT INTO bill_splits (flock_id, total_amount, split_type, paid_by, tip_percent)
             VALUES ($1, $2, 'equal', NULL, 0)
             ON CONFLICT (flock_id) DO UPDATE SET flock_id = EXCLUDED.flock_id
             RETURNING id, paid_by, had_payer`,
            [flockId, estimatedTotal]
          );
          // The row we lost the race to could be a real posted bill, which is the same
          // state the branch above refuses.
          if (newBill.rows[0].paid_by !== null && newBill.rows[0].paid_by !== undefined) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'The bill for this flock is already in, so there is nothing to pre-commit' });
          }
          // Or a posted bill whose payer has since deleted their account, the
          // second state the branch above refuses.
          if (newBill.rows[0].had_payer === true) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'The bill for this flock is already in, so there is nothing to pre-commit' });
          }
          billId = newBill.rows[0].id;
        }

        // Upsert the user's share with committed=true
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

      // Emit socket event (per-member fan-out — see emitToFlockMembers).
      // Post-commit, so a fan-out failure must not 500 a committed commitment.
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

// GET /api/billing/:flockId/venmo-link — Generate Venmo deep-link
router.get('/:flockId/venmo-link',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // These routes disclose the payer's Venmo / Cash App / Zelle handles, so
      // they need the same membership test as the rest of the file. Holding a
      // share row is not the same thing: share rows survive leaving the flock,
      // so an ex-member kept pulling the payer's payment handles forever.
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // Get the bill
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
      // The link carries the caller's own share, and on a quarantined bill
      // (migration 089) that row can hold somebody else's budget answer.
      if (isQuarantined(bill)) return res.status(409).json(QUARANTINED);
      if (await refuseIfBlockedPayer(res, userId, bill.paid_by)) return;
      if (noPayerRefusal(res, bill.paid_by)) return;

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

      // Get payer's venmo username
      const payerResult = await pool.query(
        'SELECT name, venmo_username FROM users WHERE id = $1',
        [bill.paid_by]
      );
      if (payerResult.rows.length === 0) {
        return res.status(404).json({ error: 'Payer not found' });
      }

      const payer = payerResult.rows[0];
      if (!payer.venmo_username) {
        return res.json({
          deepLink: null,
          webLink: null,
          amount,
          shareAmount,
          paidAmount,
          payTo: payer.name,
          note: `Flock - ${bill.flock_name}`,
          reason: 'no_venmo',
        });
      }

      const note = encodeURIComponent(`Flock - ${bill.flock_name}`);
      // the handle was interpolated RAW into both links. Payment
      // handles are free text — routes/users.js validates only `max 50 chars`
      // and strips a leading '@' — so a payer could store
      // `me&amount=500` and every member who tapped "Pay" got a link carrying
      // a SECOND amount parameter after the real one. Whichever the wallet app
      // reads last wins, and the member sees Flock's own UI quoting the honest
      // figure. Encoding the handle makes the query string un-splittable.
      const venmoUser = encodeURIComponent(payer.venmo_username);

      res.json({
        deepLink: `venmo://paycharge?txn=pay&recipients=${venmoUser}&amount=${amount}&note=${note}`,
        webLink: `https://venmo.com/${venmoUser}?txn=pay&amount=${amount}&note=${note}`,
        amount,
        shareAmount,
        paidAmount,
        payTo: payer.name,
        note: `Flock - ${bill.flock_name}`,
      });
    } catch (err) {
      console.error('Venmo link error:', err);
      res.status(500).json({ error: 'Failed to generate Venmo link' });
    }
  }
);

// GET /api/billing/:flockId/payment-links — Generate all payment options for settle-up
router.get('/:flockId/payment-links',
  [param('flockId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = parseInt(req.params.flockId);
      const userId = req.user.id;

      // Same membership gate as /venmo-link — this response carries the payer's
      // Venmo, Cash App and Zelle identifiers.
      const memberCheck = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ error: 'You are not a member of this flock' });
      }

      // Get the bill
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
      // The link carries the caller's own share, and on a quarantined bill
      // (migration 089) that row can hold somebody else's budget answer.
      if (isQuarantined(bill)) return res.status(409).json(QUARANTINED);
      if (await refuseIfBlockedPayer(res, userId, bill.paid_by)) return;
      if (noPayerRefusal(res, bill.paid_by)) return;

      // The share and the credit ride alongside so the sheet can say "$70.00 of $100.00,
      // $30.00 already paid" instead of a bare figure nobody can reconcile.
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

      // Get payer's payment details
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

      // `handle` stays human-readable (it is rendered as text, not parsed as a URL); only
      // the URLs are encoded.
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
