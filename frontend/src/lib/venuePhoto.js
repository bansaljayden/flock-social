/** The venue photo placeholder, the swap that reaches it, and the way back when the connection returns. */

export const VENUE_PHOTO_PLACEHOLDER = '/marks/venue-placeholder.webp';

export const isPlaceholder = (img) => String((img && img.src) || '').endsWith(VENUE_PHOTO_PLACEHOLDER);

/* Guarded against a placeholder that itself 404s, which would otherwise loop:
   the swap clears its own handler and refuses to fire on the placeholder. */
export const onVenuePhotoError = (e) => {
  if (!e || !e.target || isPlaceholder(e.target)) return;
  e.target.onerror = null;
  if (e.target.dataset) e.target.dataset.missedPhoto = e.target.src;
  e.target.src = VENUE_PHOTO_PLACEHOLDER;
};

// An element that was given another venue's photo meanwhile keeps that one.
const askAgain = () => document.querySelectorAll('img[data-missed-photo]').forEach((img) => {
  const missed = img.dataset.missedPhoto;
  delete img.dataset.missedPhoto;
  if (isPlaceholder(img)) img.src = missed;
});

if (typeof window !== 'undefined') window.addEventListener('online', askAgain);
