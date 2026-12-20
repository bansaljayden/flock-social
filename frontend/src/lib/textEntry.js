// Two questions the focus code asks before it moves the caret.

const NON_TEXT_INPUTS = /^(button|submit|checkbox|radio|range|file|reset|color|image|hidden)$/i;

export const isTextEntryField = (el) => {
  if (!el || typeof el !== 'object') return false;
  if (el.isContentEditable) return true;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag !== 'INPUT') return false;
  return !NON_TEXT_INPUTS.test(el.type || 'text');
};

export const isCoarsePointer = () => {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(pointer: coarse)').matches === true;
  } catch {
    return false;
  }
};
