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

// The votes with mine taken back. Every row stays, because a place put up keeps its place at no
// votes; the server's answer takes mine off when I put it up and nobody else votes for it.
export function withoutMyVote(votes) {
  return (votes || []).map((v) => ({ ...v, voters: v.voters.filter((x) => x !== 'You') }));
}

const spelling = (name) => String(name).trim().replace(/\s+/g, ' ').toLowerCase();

// Whether two places are one vote option: one name (votes are kept by name, routes/venues.js),
// else one place id, else, with an id missing, one name whatever its case and spacing.
export function samePlace(nameA, nameB, idA, idB) {
  if (!nameA || !nameB) return false;
  if (nameA === nameB) return true;
  if (idA && idB) return idA === idB;
  return spelling(nameA) === spelling(nameB);
}

// The place the plan was made with is one of the options before anyone votes for it, under the
// plan's place id. With no votes at all only the vote sheet lists it, which `alone` asks for.
export function withPlansPlace(votes, venue, venueId, { alone = false } = {}) {
  const rows = votes || [];
  const assigned = venue && venue !== 'TBD' ? venue : null;
  if (!assigned) return rows;
  const placeId = venueId || null;
  // The row under the plan's own name first: a vote for the plan's place goes to that one.
  let at = rows.findIndex((v) => v.venue === assigned);
  if (at === -1) at = rows.findIndex((v) => samePlace(v.venue, assigned, v.place_id, placeId));
  if (at === -1) {
    return rows.length > 0 || alone
      ? [...rows, { venue: assigned, type: 'Venue', place_id: placeId, voters: [], guestCount: 0 }]
      : rows;
  }
  // A row only the plan's link has voted on has no place id, so it takes the plan's, unless
  // another row already carries it.
  if (rows[at].place_id || !placeId || rows.some((v) => v.place_id === placeId)) return rows;
  return rows.map((v, i) => (i === at ? { ...v, place_id: placeId } : v));
}

// The plans a place found on Discover can still go into: not finished, and not Locked in, Done
// or Called off.
export function plansTakingAPlace(flocks) {
  return (Array.isArray(flocks) ? flocks : []).filter((f) => f && !f.finished
    && f.status !== 'confirmed' && f.status !== 'completed' && f.status !== 'cancelled');
}

// The plan's own place when another option has more votes than it has, so a lock that keeps
// the plan's place can say which place that is.
export function outvotedPlace(rows, venue, venueId, total) {
  const assigned = venue && venue !== 'TBD' ? venue : null;
  if (!assigned) return null;
  const list = rows || [];
  const mine = list.find((v) => v.venue === assigned) || list.find((v) => samePlace(v.venue, assigned, v.place_id, venueId || null));
  const own = mine ? total(mine) : 0;
  return list.some((v) => v !== mine && total(v) > own) ? assigned : null;
}
