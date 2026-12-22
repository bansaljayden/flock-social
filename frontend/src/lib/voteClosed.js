// The plan states a venue vote is closed in (backend/routes/venues.js VOTING_CLOSED).
const CLOSED = new Set(['confirmed', 'locked', 'completed', 'cancelled']);

/** Whether the plan with this id, among the plans on hand, no longer takes venue votes. */
export const voteClosedIn = (flocks, flockId) => {
  const plan = (Array.isArray(flocks) ? flocks : []).find((f) => f && String(f.id) === String(flockId));
  return Boolean(plan) && CLOSED.has(plan.status);
};
