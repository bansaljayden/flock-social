/**
 * This lived at the top of screens/ChatDetail.js, and App.js imported it from there as a
 * named export.
 */

/**
 * What a share still owes once its settlement is taken back: the share less the credit carried on
 * it, never below zero. GET serves a settled row with `outstanding: 0`, so both reducers
 * (ChatDetail and App.js) work it out again here.
 */
export const owedOn = (s) => {
  if (typeof s?.amount !== 'number') return s?.outstanding;
  const paid = Number(s.paidAmount) > 0 ? Number(s.paidAmount) : 0;
  return Math.max(0, Math.round((s.amount - paid) * 100)) / 100;
};

/**
 * Whether a bill is an estimate: a ghost-commit shell nobody has posted, whose every figure is the
 * group budget. `hasPayer: false` does not say that by itself: a real bill whose payer deleted
 * their account has none either, and it keeps its total and its rows.
 */
export const isEstimateBill = (bill) => !!bill && bill.hasPayer === false && bill.estimate !== false
  && bill.quarantined !== true;

/**
 * Whether a bill is QUARANTINED: one from before August 27, when an early version of the
 * pre-commit could copy one person's budget answer into it.
 */
export const isQuarantinedBill = (bill) => !!bill && bill.quarantined === true;

/**
 * The one figure an estimate (isEstimateBill) stands for: a per-person estimate, and null for a
 * posted bill. A shell's total is not a bill anybody rang up, and its rows do not add up to it.
 * The live settled ceiling first, since a shell row can be older than it, then the viewer's own
 * committed row, then nothing. The bill card and the chat header both read this, so they name one
 * amount.
 */
export const shellEstimate = (bill, viewerId, estimatedShare) => {
  if (bill && !isEstimateBill(bill)) return null;
  if (typeof estimatedShare === 'number' && Number.isFinite(estimatedShare) && estimatedShare > 0) {
    return estimatedShare;
  }
  const shares = Array.isArray(bill?.shares) ? bill.shares : [];
  const mine = viewerId == null ? null : shares.find((s) => s && String(s.userId) === String(viewerId));
  return typeof mine?.amount === 'number' && Number.isFinite(mine.amount) ? mine.amount : null;
};
