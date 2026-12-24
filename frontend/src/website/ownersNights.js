// /tonight and /new-years-eve hold what was read when the site was last built. What the owners of
// those places have changed since then comes from backend/services/listedNights.js nightsOfOwners.
import { useEffect, useState } from 'react';

const API = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';
const NOBODY = new Map();

async function ownedPlaces(signal) {
  try {
    const res = await fetch(`${API}/api/venues/public-nights`, { signal, credentials: 'omit' });
    const body = res.ok ? await res.json() : null;
    return Array.isArray(body?.places) ? body.places : [];
  } catch {
    return [];
  }
}

export const ownerOf = (owners, place) => owners.get(`${place.n}|${place.t}`);

/** Each listed place somebody runs on Flock: { same: [[day, hour]], nights: [[weekday, hour, name, first date, last date]] }. */
export async function ownersNow(signal) {
  const places = await ownedPlaces(signal);
  return places.length > 0 ? new Map(places.map((place) => [`${place.name}|${place.town}`, place])) : NOBODY;
}

export function useOwners() {
  const [owners, setOwners] = useState(NOBODY);
  useEffect(() => {
    const controller = new AbortController();
    ownersNow(controller.signal).then(setOwners);
    return () => controller.abort();
  }, []);
  return owners;
}
