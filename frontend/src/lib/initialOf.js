// Cut by character, not by code unit: half of an emoji draws as a broken box.

/** The letter an avatar shows when there is no photo. */
export const initialOf = (name) => (Array.from(String(name || '').trim())[0] || '?').toUpperCase();

/** The first `max` units of a text, less half an emoji at the cut. */
export const cutTo = (text, max) => String(text || '').slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
