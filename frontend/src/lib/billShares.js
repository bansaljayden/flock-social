/** GET serves a settled row with `outstanding: 0`, so it is worked out again from the share and
 *  the credit. */
export const owedOn = (s) => {
  if (typeof s?.amount !== 'number') return s?.outstanding;
  const paid = Number(s.paidAmount) > 0 ? Number(s.paidAmount) : 0;
  return Math.max(0, Math.round((s.amount - paid) * 100)) / 100;
};

/** A shell nobody has posted, whose figures are the group budget. `hasPayer: false` alone does
 *  not say so: a real bill whose payer deleted their account has none either. */
export const isEstimateBill = (bill) => !!bill && bill.hasPayer === false && bill.estimate !== false
  && bill.quarantined !== true;

/** From before August 27, when the pre-commit could copy one person's budget answer into the
 *  bill. */
export const isQuarantinedBill = (bill) => !!bill && bill.quarantined === true;

/** The live settled ceiling first, since a shell row can be older than it, then the viewer's
 *  own committed row, then nothing. The bill card and the chat header both read this. */
export const shellEstimate = (bill, viewerId, estimatedShare) => {
  if (bill && !isEstimateBill(bill)) return null;
  if (typeof estimatedShare === 'number' && Number.isFinite(estimatedShare) && estimatedShare > 0) {
    return estimatedShare;
  }
  const shares = Array.isArray(bill?.shares) ? bill.shares : [];
  const mine = viewerId == null ? null : shares.find((s) => s && String(s.userId) === String(viewerId));
  return typeof mine?.amount === 'number' && Number.isFinite(mine.amount) ? mine.amount : null;
};
