import { dealOf } from './venueDeal';

const API = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';

// What Flock's own server says of a verified venue: its name, whether it is a daytime or an
// afternoon place, what is on there next and its newest deal. Null for any other place, or when
// the answer fails.
export async function publicVenue(placeId, signal) {
  try {
    const res = await fetch(`${API}/api/venues/public-name/${encodeURIComponent(placeId)}`, { signal, credentials: 'omit' });
    if (!res.ok) return null;
    const body = await res.json();
    const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const events = (Array.isArray(body?.events) ? body.events : []).filter((e) => e && typeof e.title === 'string' && e.title.trim());
    return name ? { name, daytime: body.daytime === true, afternoon: body.afternoon === true, dinner: body.dinner === true, events, deal: dealOf(body?.deal) } : null;
  } catch {
    return null;
  }
}
