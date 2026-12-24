const API = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';

// What Flock's own server says of a verified venue: its name, and whether it is a daytime or an
// afternoon place. Null for any other place, or when the answer fails.
export async function publicVenue(placeId, signal) {
  try {
    const res = await fetch(`${API}/api/venues/public-name/${encodeURIComponent(placeId)}`, { signal, credentials: 'omit' });
    if (!res.ok) return null;
    const body = await res.json();
    const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    return name ? { name, daytime: body.daytime === true, afternoon: body.afternoon === true } : null;
  } catch {
    return null;
  }
}
