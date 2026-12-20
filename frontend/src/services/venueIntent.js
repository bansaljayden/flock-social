/** The venue portal's flag lived in memory for one page load. */
const KEY = 'flock_venue_intent';

export const rememberVenueIntent = () => {
  try { window.localStorage.setItem(KEY, '1'); } catch { /* the session still runs without it */ }
};

export const hasVenueIntent = () => {
  try { return window.localStorage.getItem(KEY) === '1'; } catch { return false; }
};

export const forgetVenueIntent = () => {
  try { window.localStorage.removeItem(KEY); } catch { /* nothing was kept */ }
};
