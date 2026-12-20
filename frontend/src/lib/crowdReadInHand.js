// Whether the crowd read in hand belongs to the venue on screen.
export function freshCrowdReadFor(placeId, reads, freshMs, now = Date.now()) {
  if (!placeId || !Array.isArray(reads)) return null;
  for (const read of reads) {
    if (!read || read.forPlaceId !== placeId) continue;
    const stamped = Date.parse(read.lastUpdated);
    if (Number.isFinite(stamped) && now - stamped < freshMs) return read;
  }
  return null;
}

export default freshCrowdReadFor;
