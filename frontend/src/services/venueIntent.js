/**
 * "This person came to run a venue", kept on the device.
 *
 * The venue portal's flag lived in memory for one page load. A new owner who
 * signed up was told to confirm their email, and the link in that email loads
 * the app afresh: the account is signed in by then, its role is still the
 * ordinary one (the owner role is granted when onboarding finishes), and
 * nothing said where it had come from, so it opened on the consumer home
 * screen with no way to venue onboarding. The same happened to the app
 * relaunched while it waited on the confirm screen.
 *
 * Written when a venue sign-up is waiting on its email. Read once at boot.
 * Removed when onboarding finishes, when the person says they are not a venue,
 * and by the sign-out sweep, which takes every key that starts with "flock".
 */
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
