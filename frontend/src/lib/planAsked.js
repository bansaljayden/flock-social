/** "Going (3 of 5)": three going, out of the five people asked. */

// From GET /api/flocks/:id's `members`.
export const askedMemberIds = (serverMembers, blockedIds) => (Array.isArray(serverMembers) ? serverMembers : [])
  .filter((m) => m && typeof m === 'object' && m.id != null && !(blockedIds && blockedIds.has(String(m.id))))
  .map((m) => String(m.id));

// With their answer, for the faces the "of 5" counts.
export const notGoingPeople = (serverMembers, blockedIds) => (Array.isArray(serverMembers) ? serverMembers : [])
  .filter((m) => m && typeof m === 'object' && m.id != null && m.status && m.status !== 'accepted'
    && !(blockedIds && blockedIds.has(String(m.id))))
  .map((m) => ({ id: m.id, name: m.name, image: m.profile_image_url || null, status: m.status }));

// A plan whose roster has not been read has no list to add to.
export const withMoreAsked = (flock, ids, blockedIds) => {
  if (!flock || !Array.isArray(flock.askedIds) || !Array.isArray(ids)) return flock;
  const held = new Set(flock.askedIds);
  for (const id of ids) {
    if (id != null && !(blockedIds && blockedIds.has(String(id)))) held.add(String(id));
  }
  return held.size === flock.askedIds.length ? flock : { ...flock, askedIds: [...held] };
};

// Who hears of a lock-in or a cancel.
export const othersOnPlan = (flock, myId) => [...((flock && flock.members) || []), ...((flock && flock.memberPreviews) || [])]
  .some((m) => m && typeof m === 'object' && m.id != null && String(m.id) !== String(myId) && (!m.status || m.status === 'accepted'));

// Each person once, and the guests.
export const askedCount = (flock) => {
  if (!flock) return 0;
  const people = new Set(Array.isArray(flock.askedIds) ? flock.askedIds.map(String) : []);
  for (const m of flock.members || []) {
    if (m && typeof m === 'object' && m.id != null) people.add(String(m.id));
    // A legacy roster entry is a bare name.
    else people.add(`name:${typeof m === 'object' ? m?.name : m}`);
  }
  return people.size + (Array.isArray(flock.guests) ? flock.guests.length : 0);
};
