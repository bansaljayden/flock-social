// Read receipts — the one place that turns stored state into the word the client draws.

/** The five words StatusLine knows. Exported so a test can pin the set. */
const CLIENT_STATUSES = ['sending', 'sent', 'delivered', 'opened', 'failed'];

/** The three this file may ever produce. */
const SERVER_STATUSES = ['sent', 'delivered', 'opened'];

/**
 * "Opened by Sam and two others" needs the name a person is called, not their full
 * record.
 */
function firstName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  return trimmed.split(/\s+/)[0];
}

/** The status of one DM, from the viewer's side. */
function dmStatusFor(row, viewerId) {
  if (!row || viewerId == null) return null;
  if (Number(row.sender_id) !== Number(viewerId)) return null;
  if (row.opened_at) return 'opened';
  if (row.delivered_at) return 'delivered';
  // The row exists, so it was stored. That is exactly what 'sent' claims.
  return 'sent';
}

/** Attach `status` to every row of a DM page. */
function attachDmStatus(rows, viewerId) {
  if (!Array.isArray(rows)) return rows;
  for (const row of rows) {
    const status = dmStatusFor(row, viewerId);
    if (status) row.status = status;
  }
  return rows;
}

/** Normalise the roster a flock history read hands to the group ladder. */
function flockRoster(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => ({
    userId: Number(r.user_id ?? r.userId),
    name: r.name ?? null,
    lastDeliveredMessageId: Number(r.last_delivered_message_id ?? r.lastDeliveredMessageId ?? 0) || 0,
    lastOpenedMessageId: Number(r.last_opened_message_id ?? r.lastOpenedMessageId ?? 0) || 0,
    // Which membership these marks belong to.
    seatId: Number(r.seat_id ?? r.seatId) || null,
  })).filter((r) => Number.isInteger(r.userId) && r.userId > 0);
}

/** The status of one flock message, plus who opened it. */
function flockStatusFor(messageId, roster) {
  const id = Number(messageId);
  if (!Number.isFinite(id)) return { status: null, openedBy: [] };
  const list = Array.isArray(roster) ? roster : [];

  const openers = list.filter((m) => m.lastOpenedMessageId >= id);
  if (openers.length > 0) {
    // The count and the names are the SAME array on the client, so they can never
    // disagree — StatusLine says so in its own comment.
    const openedBy = openers.map((m) => firstName(m.name)).filter(Boolean);
    return { status: 'opened', openedBy };
  }
  if (list.some((m) => m.lastDeliveredMessageId >= id)) {
    return { status: 'delivered', openedBy: [] };
  }
  return { status: 'sent', openedBy: [] };
}

/** Attach `status` and `openedBy` to the viewer's OWN rows on a flock page. */
function attachFlockStatus(rows, viewerId, roster) {
  if (!Array.isArray(rows)) return rows;
  const list = flockRoster(roster);
  for (const row of rows) {
    if (Number(row.sender_id) !== Number(viewerId)) continue;
    const { status, openedBy } = flockStatusFor(row.id, list);
    if (!status) continue;
    row.status = status;
    // Only when there is something to draw.
    if (openedBy.length > 0) row.openedBy = openedBy;
  }
  return rows;
}

module.exports = {
  CLIENT_STATUSES,
  SERVER_STATUSES,
  firstName,
  dmStatusFor,
  attachDmStatus,
  flockRoster,
  flockStatusFor,
  attachFlockStatus,
};
