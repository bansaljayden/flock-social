/** Two answers can cross on their way back. */

// The aggregate fields an update may carry. Anything else on the payload
// (flockId, submitted, userSubmitted) is not the status's business here.
const AGGREGATE = ['submissionCount', 'totalMembers', 'memberCount', 'isReady', 'skipCount'];

function aggregateOf(data) {
  const out = {};
  for (const key of AGGREGATE) {
    if (data[key] !== undefined) out[key] = data[key];
  }
  return out;
}

export function mergeBudgetUpdate(prev, data) {
  if (!data || typeof data !== 'object') return prev;
  const base = prev || {};
  if (data.reset) {
    return {
      ...base,
      ...aggregateOf(data),
      ceiling: null,
      budgetLocked: false,
      userSubmitted: false,
      userAmount: null,
      userSkipped: false,
    };
  }
  const locked = data.budgetLocked === true;
  // Older than the settle already on screen.
  if (base.budgetLocked === true && !locked) return prev;
  const hasNumber = data.ceiling !== null && data.ceiling !== undefined;
  return {
    ...base,
    ...aggregateOf(data),
    ceiling: hasNumber ? data.ceiling : (locked ? (base.ceiling ?? null) : null),
    budgetLocked: locked || base.budgetLocked === true,
  };
}

/** Everybody has answered and too few of them gave an amount. */
export function budgetShortOfAmounts(status) {
  const total = Number(status?.totalMembers) || 0;
  return total > 0 && !status.budgetLocked && !status.isReady && (Number(status.submissionCount) || 0) >= total;
}

/** How many people can make the three: accepted members only. */
export function budgetCrowdSize(status) {
  const members = Number(status?.memberCount);
  if (status && status.memberCount != null && Number.isFinite(members)) return members;
  return Number(status?.totalMembers) || 0;
}
