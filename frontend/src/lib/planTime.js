/**
 * A plan's time, written the way the form's chips write it: '9 PM', or '5:30 PM' for a time
 * picked from the clock.
 */
const CHOICE_RE = /^\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*$/i;

export const timeOfChoice = (label) => {
  const m = CHOICE_RE.exec(String(label || ''));
  if (!m) return { h: 21, min: 0 };
  const h = parseInt(m[1], 10) % 12;
  return { h: /pm/i.test(m[3]) ? h + 12 : h, min: m[2] ? Math.min(59, parseInt(m[2], 10)) : 0 };
};

export const timeChoiceOf = (d) => {
  const h = d.getHours();
  const min = d.getMinutes();
  return `${((h + 11) % 12) + 1}${min ? `:${String(min).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

// Clock order for the chips: the small hours of a night out come after 11 PM.
const chipOrder = (label) => {
  const { h, min } = timeOfChoice(label);
  return (h < 5 ? h + 24 : h) * 60 + min;
};

/** The chips with a time of the person's own among them, or the chips as they are. */
export const hourChoicesWith = (choices, own) => (
  own && !choices.includes(own) ? [...choices, own].sort((a, b) => chipOrder(a) - chipOrder(b)) : choices
);

/** A time input's value ('17:30') as a choice ('5:30 PM'), or null when it holds no time. */
export const choiceOfClock = (value) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(value || ''));
  return m ? timeChoiceOf(new Date(2000, 0, 1, Number(m[1]), Number(m[2]))) : null;
};

/** A choice as a time input's value, or '' for anything that is not a choice. */
export const clockOfChoice = (label) => {
  if (!CHOICE_RE.test(String(label || ''))) return '';
  const { h, min } = timeOfChoice(label);
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
};
