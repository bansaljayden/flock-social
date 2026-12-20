/**
 * The plan screen's Going row reads "Going (3 of 5)": three going, out of the five people
 * asked.
 */

// The ids a loader keeps, as strings, from GET /api/flocks/:id's `members`.
export const askedMemberIds = (serverMembers, blockedIds) => (Array.isArray(serverMembers) ? serverMembers : [])
  .filter((m) => m && typeof m === 'object' && m.id != null && !(blockedIds && blockedIds.has(String(m.id))))
  .map((m) => String(m.id));

// More people asked while the plan is open here. A plan whose roster has not been read has no list
// to add to, and its next read brings everybody.
export const withMoreAsked = (flock, ids, blockedIds) => {
  if (!flock || !Array.isArray(flock.askedIds) || !Array.isArray(ids)) return flock;
  const held = new Set(flock.askedIds);
  for (const id of ids) {
    if (id != null && !(blockedIds && blockedIds.has(String(id)))) held.add(String(id));
  }
  return held.size === flock.askedIds.length ? flock : { ...flock, askedIds: [...held] };
};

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
