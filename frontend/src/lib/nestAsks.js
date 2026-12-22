/**
 * The Nest's asks are addressed to the reader, each names one plan and opens it (the
 * hero's button and the Needs you rows, nestRows below).
 */

const LIVE = (f) => f.status !== 'completed' && f.status !== 'cancelled';

/** A plan still choosing with only the reader on it and no invitation waiting on an answer. */
export const justYou = (f) => !!f && f.status === 'voting' && f.timePassed !== true && f.memberCount != null && Number(f.memberCount) <= 1 && f.invitesOut !== true;

/* A plan with only the reader on it asks for people (`bring`), and its vote waits until
   somebody has been asked. */
export function nestAsks(flocks, voteAsks = [], bringAsks = []) {
  const list = Array.isArray(flocks) ? flocks : [];
  const owe = list.filter((f) => f && f.iOwe === true);
  const budget = list.filter((f) => f && f.iBudgetOpen === true && f.budgetLocked !== true && LIVE(f));
  const bring = (Array.isArray(bringAsks) ? bringAsks : []).filter(Boolean);
  const alone = new Set(bring.map((f) => f.id));
  return [
    ...owe.map((flock) => ({ flock, kind: 'owe' })),
    ...budget.map((flock) => ({ flock, kind: 'budget' })),
    ...bring.map((flock) => ({ flock, kind: 'bring' })),
    ...(Array.isArray(voteAsks) ? voteAsks : []).filter((flock) => flock && !alone.has(flock.id)).map((flock) => ({ flock, kind: 'vote' })),
  ];
}

// A first name reads as a friend; the full one is on the invite card itself.
const firstName = (name) => String(name || '').trim().split(/\s+/)[0];

export const NEST_ROW_TITLE = {
  owe: (f) => `Pay your share for ${f.name}`,
  budget: (f) => `Add your budget for ${f.name}`,
  bring: (f) => `Invite friends to ${f.name}`,
  vote: (f) => `Vote on ${f.name}`,
  invite: (f) => (f.host && f.host !== 'Unknown' ? `${firstName(f.host)} invited you to ${f.name}` : `You're invited to ${f.name}`),
  how: (f) => `How was ${f.venue}?`,
  // The words a pushed request uses, for one row however many are waiting.
  friends: (f) => {
    const names = (f.names || []).map((n) => firstName(n) || 'Someone');
    if (names.length <= 1) return `${names[0] || 'Someone'} wants to be friends`;
    if (names.length === 2) return `${names[0]} and ${names[1]} want to be friends`;
    return `${names[0]} and ${names.length - 1} others want to be friends`;
  },
};

export function nestRows({ asks = [], invites = [], friendRequests = [], howWasIt = [], excludeKeys = [] } = {}) {
  const skip = new Set((excludeKeys || []).map(String));
  const keyOf = (kind, f) => `${kind}:${f.id}`;
  const keep = (kind, f) => f && !skip.has(keyOf(kind, f));
  const row = (kind, f) => ({
    key: keyOf(kind, f),
    kind,
    flockId: f.id,
    title: NEST_ROW_TITLE[kind](f),
    eventTime: f.eventTime || null,
    venue: f.venue && f.venue !== 'TBD' ? f.venue : null,
  });
  const seenInvite = new Set();
  return [
    ...(Array.isArray(invites) ? invites : []).filter((f) => keep('invite', f) && !seenInvite.has(f.id) && seenInvite.add(f.id)).map((f) => row('invite', f)),
    ...(Array.isArray(asks) ? asks : []).filter((a) => a && keep(a.kind, a.flock)).map((a) => row(a.kind, a.flock)),
    ...(Array.isArray(friendRequests) && friendRequests.length > 0 && keep('friends', { id: 'requests' })
      ? [row('friends', { id: 'requests', names: friendRequests.map((r) => r && r.name) })]
      : []),
    ...(Array.isArray(howWasIt) ? howWasIt : []).filter((f) => keep('how', f) && f.askHowItWas && f.venue && f.venue !== 'TBD').map((f) => row('how', f)),
  ];
}

/** How many rows show before "Show N more". */
export const NEST_ROWS_CAP = 3;

/**
 * Whether a bill the reader has just been sent leaves them owing: a bill somebody else
 * paid, not quarantined, with the reader's own share unsettled.
 */
export function owesOnBill(bill, myId) {
  if (!bill || myId == null) return false;
  if (bill.quarantined === true || bill.hasPayer === false) return false;
  const payer = bill.paidBy && bill.paidBy.id != null ? String(bill.paidBy.id) : null;
  if (!payer || payer === String(myId)) return false;
  const mine = (bill.shares || []).find((s) => String(s.userId) === String(myId));
  return !!mine && mine.settled !== true;
}
