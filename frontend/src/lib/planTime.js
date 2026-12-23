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

/* When. The create screen, the plan's "Details" and the website's start page pick a day from a
   relative chip ("Tonight", "This Weekend") and an hour from a chip ("9 PM") or from the clock
   ("5:30 PM"). These turn the two into the time the server stores. */

const parseHourChoice = (label) => {
  const m = /^\s*(\d{1,2})(?::[0-5]\d)?\s*(AM|PM)\s*$/i.exec(String(label || ''));
  if (!m) return 21;
  const h = parseInt(m[1], 10) % 12;
  return /pm/i.test(m[2]) ? h + 12 : h;
};

export const resolveEventTime = (dayLabel, hourLabel, now = new Date()) => {
  // A time picked from the clock carries minutes ('5:30 PM'); an hour chip has none.
  const minute = Number((/^\s*\d{1,2}:([0-5]\d)\s*(?:AM|PM)\s*$/i.exec(String(hourLabel || '')) || [])[1] || 0);
  // A day picked by its date ('2026-12-25') rather than by a word.
  const dateKey = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayLabel || ''));
  if (dateKey) {
    const day = new Date(Number(dateKey[1]), Number(dateKey[2]) - 1, Number(dateKey[3]), parseHourChoice(hourLabel), minute, 0, 0);
    // A picked day that has come round is Tonight, as the form makes it.
    return day >= new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) ? day : resolveEventTime('Tonight', hourLabel, now);
  }
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parseHourChoice(hourLabel), minute, 0, 0);
  switch (dayLabel) {
    case 'Tomorrow':
      d.setDate(d.getDate() + 1);
      break;
    case 'This Weekend': {
      const day = d.getDay(); // 0 Sun to 6 Sat
      if (day === 6 || day === 0) {
        // Already the weekend. Keep today unless that hour is behind us: then
        // Sunday from a Saturday, and the next Saturday from a Sunday.
        if (d <= now) d.setDate(d.getDate() + (day === 6 ? 1 : 6));
      } else {
        d.setDate(d.getDate() + ((6 - day + 7) % 7));
      }
      break;
    }
    case 'Next Week':
      d.setDate(d.getDate() + 7);
      break;
    case 'Tonight':
    default:
      // A "tonight" slot that has already gone by means tomorrow night.
      if (d <= now) d.setDate(d.getDate() + 1);
      break;
  }
  return d;
};
