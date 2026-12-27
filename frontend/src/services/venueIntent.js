// Kept in storage, so it outlives the page load.
const KEY = 'flock_venue_intent';
// The name from a set-up link (/app?venue=true&setup=1&find=<name>), kept through the sign-up and
// the email confirm.
const FIND_KEY = 'flock_venue_find';
const FIND_MAX = 80;
// The token of a venue's own link, for an owner who signs in elsewhere
// (components/auth/ClaimVenuePage.js), as "<when> <token>". It lasts a day, or longer once it is
// marked as waiting on a confirmed email.
const CLAIM_KEY = 'flock_venue_claim';
const CLAIM_MS = 24 * 60 * 60 * 1000;
const CLAIM_WAIT_MS = 30 * CLAIM_MS;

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

const heldClaim = () => {
  try {
    const [at, token, mark = ''] = (window.localStorage.getItem(CLAIM_KEY) || '').split(' ');
    if (token && Date.now() - Number(at) < (mark ? CLAIM_WAIT_MS : CLAIM_MS)) return { token, mark };
  } catch { /* nothing was kept */ }
  return { token: '', mark: '' };
};

// The same link kept again stays marked.
export const keepVenueClaim = (token, mark = '') => {
  const held = heldClaim();
  const marked = mark || (held.token === token ? held.mark : '');
  try { window.localStorage.setItem(CLAIM_KEY, [Date.now(), token, marked].filter(Boolean).join(' ')); } catch { /* the set-up asks for the venue */ }
};

export const venueClaim = () => heldClaim().token;

export const venueClaimWaits = () => {
  const { token } = heldClaim();
  if (token) keepVenueClaim(token, 'waiting');
};

export const carryVenueClaim = (wipe) => {
  const { token, mark } = heldClaim();
  wipe();
  if (token) keepVenueClaim(token, mark);
};

export const forgetVenueClaim = () => {
  try { window.localStorage.removeItem(CLAIM_KEY); } catch { /* nothing was kept */ }
};
