/**
 * GET /api/flocks/:id/messages answers with `readers`: every other accepted member with
 * their two watermarks.
 */
const mark = (v) => Number(v) || 0;
const seatOf = (row) => (row && row.seatId != null ? Number(row.seatId) || null : null);

export function liftReaders(fresh, held) {
  const list = Array.isArray(fresh) ? fresh : [];
  const known = new Map();
  for (const r of Array.isArray(held) ? held : []) {
    const id = Number(r && r.userId);
    if (Number.isInteger(id) && id > 0) known.set(id, r);
  }
  if (known.size === 0) return list;
  return list.map((r) => {
    const had = known.get(Number(r && r.userId));
    if (!had) return r;
    const freshSeat = seatOf(r);
    const heldSeat = seatOf(had);
    if (freshSeat != null && freshSeat !== heldSeat) {
      if (heldSeat != null && freshSeat < heldSeat) {
        return {
          ...r,
          seatId: had.seatId,
          lastDeliveredMessageId: mark(had.lastDeliveredMessageId),
          lastOpenedMessageId: mark(had.lastOpenedMessageId),
        };
      }
      return r;
    }
    const delivered = Math.max(mark(r.lastDeliveredMessageId), mark(had.lastDeliveredMessageId));
    const opened = Math.max(mark(r.lastOpenedMessageId), mark(had.lastOpenedMessageId));
    if (delivered === mark(r.lastDeliveredMessageId) && opened === mark(r.lastOpenedMessageId)) return r;
    return { ...r, lastDeliveredMessageId: delivered, lastOpenedMessageId: opened };
  });
}
