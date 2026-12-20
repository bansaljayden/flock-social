/**
 * The plan screen's Going row reads "Going (3 of 5)": three going, out of the five people
 * asked.
 */

// The ids a loader keeps, as strings, from GET /api/flocks/:id's `members`.
export const askedMemberIds = (serverMembers, blockedIds) => (Array.isArray(serverMembers) ? serverMembers : [])
  .filter((m) => m && typeof m === 'object' && m.id != null && !(blockedIds && blockedIds.has(String(m.id))))
  .map((m) => String(m.id));

// Everyone asked: askedIds and the roster on hand, each person once, and the guests.
export const askedCount = (flock) => {
  if (!flock) return 0;
  const people = new Set(Array.isArray(flock.askedIds) ? flock.askedIds.map(String) : []);
  for (const m of flock.members || []) {
    if (m && typeof m === 'object' && m.id != null) people.add(String(m.id));
    // A legacy roster entry is a bare name, with no id to match on.
    else people.add(`name:${typeof m === 'object' ? m?.name : m}`);
  }
  return people.size + (Array.isArray(flock.guests) ? flock.guests.length : 0);
};
