// A promotion's time slot and days: a choice from the list, or the owner's own words.

// The select's value for the Custom choice. Not a label anybody sees, and not a
// value the server ever receives: joinPromoChoice turns it into the typed words.
export const PROMO_CUSTOM = 'custom';

// The server's own cap on time_slot and days (isLength({ max: 60 })).
export const PROMO_CUSTOM_MAX = 60;

// What the editor shows for a stored value.
export const splitPromoChoice = (stored, presets, fallback) => {
  const value = typeof stored === 'string' ? stored.trim() : '';
  if (!value) return { choice: fallback, custom: '' };
  if (presets.includes(value)) return { choice: value, custom: '' };
  return { choice: PROMO_CUSTOM, custom: value.slice(0, PROMO_CUSTOM_MAX) };
};

// What is saved: the chosen value, or the trimmed words when Custom is chosen.
// An empty string means Custom with nothing typed, which the form will not save.
export const joinPromoChoice = (choice, custom) => (
  choice === PROMO_CUSTOM ? String(custom || '').trim().slice(0, PROMO_CUSTOM_MAX) : choice
);
