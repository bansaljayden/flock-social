/* A venue picked for a plan that already exists. The host's pick is where the plan goes; anybody
   else's goes on the table, as a card in the chat with their vote on it. */
export const onlySuggests = (flock, me) => Boolean(flock) && String(flock.creatorId) !== String(me?.id);

// The votes with mine moved to this venue: onto its row, or a new one.
export function withMyVoteOn(votes, { name, type, place_id: placeId }) {
  const moved = votes.map((v) => ({ ...v, voters: v.voters.filter((x) => x !== 'You') }));
  const row = moved.find((v) => v.venue === name);
  if (row) {
    row.voters.push('You');
    // A row only the plan's link has voted on has no place id yet.
    row.place_id = row.place_id || placeId || null;
  } else {
    moved.push({ venue: name, type: type || 'Venue', place_id: placeId || null, voters: ['You'] });
  }
  return moved;
}

// The place the plan was made with is one of the options before anyone votes for it. Only beside
// other options: with no votes at all there is no list.
export function withPlansPlace(votes, venue) {
  const rows = votes || [];
  const assigned = venue && venue !== 'TBD' ? venue : null;
  return assigned && rows.length > 0 && !rows.some((v) => v.venue === assigned)
    ? [...rows, { venue: assigned, type: 'Assigned', voters: [], guestCount: 0 }]
    : rows;
}

// The plans a place found on Discover can still go into: not finished, and not Locked in, Done
// or Called off.
export function plansTakingAPlace(flocks) {
  return (Array.isArray(flocks) ? flocks : []).filter((f) => f && !f.finished
    && f.status !== 'confirmed' && f.status !== 'completed' && f.status !== 'cancelled');
}
