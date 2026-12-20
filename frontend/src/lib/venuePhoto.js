/** The venue photo placeholder, and the swap that reaches it. */

export const VENUE_PHOTO_PLACEHOLDER = '/marks/venue-placeholder.webp';

/* Guarded against a placeholder that itself 404s, which would otherwise loop:
   the swap clears its own handler and refuses to fire on the placeholder. */
export const onVenuePhotoError = (e) => {
  if (!e || !e.target || String(e.target.src || '').endsWith(VENUE_PHOTO_PLACEHOLDER)) return;
  e.target.onerror = null;
  e.target.src = VENUE_PHOTO_PLACEHOLDER;
};
