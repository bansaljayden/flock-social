/** The venue portal's flag lived in memory for one page load. */
const KEY = 'flock_venue_intent';
// The name a set-up link came with (/app?venue=true&setup=1&find=<name>). The set-up searches for
// it, and it outlives the sign-up and the email confirm in between.
const FIND_KEY = 'flock_venue_find';
const FIND_MAX = 80;
// The token of a venue's own link, for an owner who signs in or confirms an address somewhere other
// than its page (components/auth/ClaimVenuePage.js). Good for a day, as long as the confirm link is.
const CLAIM_KEY = 'flock_venue_claim';
const CLAIM_MS = 24 * 60 * 60 * 1000;

export const rememberVenueIntent = () => {
  try { window.localStorage.setItem(KEY, '1'); } catch { /* the session still runs without it */ }
};

export const hasVenueIntent = () => {
  try { return window.localStorage.getItem(KEY) === '1'; } catch { return false; }
};

export const forgetVenueIntent = () => {
  try { window.localStorage.removeItem(KEY); } catch { /* nothing was kept */ }
  forgetVenueFind();
  forgetVenueClaim();
  // A reload would read /app?venue=true again.
  try {
    const at = new URL(window.location.href);
    const said = ['venue', 'setup', 'find'].filter((key) => at.searchParams.has(key));
    if (said.length === 0) return;
    said.forEach((key) => at.searchParams.delete(key));
    window.history.replaceState(window.history.state, '', `${at.pathname}${at.search}${at.hash}`);
  } catch { /* the address keeps them */ }
};

export const keepVenueFind = (search) => {
  try {
    const params = new URLSearchParams(search || '');
    if (params.get('venue') !== 'true') return;
    const name = (params.get('find') || '').replace(/\s+/g, ' ').trim().slice(0, FIND_MAX);
    if (name.length >= 2) window.localStorage.setItem(FIND_KEY, name);
  } catch { /* the owner types it instead */ }
};

export const venueFind = () => {
  try { return window.localStorage.getItem(FIND_KEY) || ''; } catch { return ''; }
};

export const forgetVenueFind = () => {
  try { window.localStorage.removeItem(FIND_KEY); } catch { /* nothing was kept */ }
};

export const keepVenueClaim = (token) => {
  try { window.localStorage.setItem(CLAIM_KEY, `${Date.now()} ${token}`); } catch { /* the set-up asks for the venue */ }
};

export const venueClaim = () => {
  try {
    const [at, token] = (window.localStorage.getItem(CLAIM_KEY) || '').split(' ');
    return token && Date.now() - Number(at) < CLAIM_MS ? token : '';
  } catch { return ''; }
};

export const forgetVenueClaim = () => {
  try { window.localStorage.removeItem(CLAIM_KEY); } catch { /* nothing was kept */ }
};
