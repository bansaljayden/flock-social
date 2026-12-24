// A time box's value as "HH:MM" (what <input type="time"> reports), '' for empty, or null when
// it cannot be read. Phones show a picker, but a browser that treats the box as plain text
// passes what was typed ("9pm") straight through, and the server only takes "HH:MM".
export function normalizeVenueTime(raw) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  if (!s) return '';
  if (s === 'midnight') return '00:00';
  if (s === 'noon') return '12:00';
  const pad = (n) => String(n).padStart(2, '0');
  const ampm = s.match(/^(\d{1,2})(?::(\d{2}))? ?(am|pm|a|p)$/);
  if (ampm) {
    let h = Number(ampm[1]);
    const m = ampm[2] === undefined ? 0 : Number(ampm[2]);
    if (h < 1 || h > 12 || m > 59) return null;
    if (ampm[3][0] === 'p' && h !== 12) h += 12;
    if (ampm[3][0] === 'a' && h === 12) h = 0;
    return `${pad(h)}:${pad(m)}`;
  }
  // Without AM or PM it is read as the 24-hour clock the box itself uses; a bare "9" could
  // be either, so it is not guessed.
  const clock = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/) || s.match(/^(\d{2})(\d{2})$/);
  if (clock) {
    const h = Number(clock[1]);
    const m = Number(clock[2]);
    if (h > 23 || m > 59) return null;
    return `${pad(h)}:${pad(m)}`;
  }
  return null;
}

export const VENUE_TIME_HINT = 'Use a time like 9:00 PM.';

const ON_THE_24_HOUR_CLOCK = /^(0\d|1[3-9]|2[0-3]):?\d{2}$/;
const BARE_CLOCK = /^\d{1,2}:?\d{2}$/;
const googleTime = (hhmm) => {
  const h = Number(hhmm.slice(0, 2));
  return `${((h + 11) % 12) + 1}:${hhmm.slice(3)} ${h < 12 ? 'AM' : 'PM'}`;
};

// The hours editor's rows with every time written the way Google writes one ("4:00 PM"), and the
// first box that holds something else. `known` is what the boxes held when the editor opened:
// Google's own text ("5:00", "2:00 PM, 5:00") stays as it is.
export function readHoursRows(rows, known = []) {
  const kept = new Set(known.flatMap((row) => [row.open, row.close]).filter(Boolean));
  const read = [];
  let wrong = null;
  rows.forEach((row, index) => {
    const typed = { days: String(row.days || '').trim(), open: String(row.open || '').trim(), close: String(row.close || '').trim() };
    // A row added and never filled in is not hours.
    if (!typed.days && !typed.open && !typed.close) return;
    read.push(typed);
    const miss = (field) => { if (!wrong) wrong = { index, field }; };
    if (!typed.days) miss('days');
    if (/^closed$/i.test(typed.open)) { typed.open = 'Closed'; typed.close = ''; return; }
    if (/^(open )?24 ?(hours|hrs)$/i.test(typed.open)) { typed.open = 'Open 24 hours'; typed.close = ''; return; }
    const onThe24HourClock = [typed.open, typed.close].some((v) => ON_THE_24_HOUR_CLOCK.test(v));
    for (const field of ['open', 'close']) {
      const value = typed[field];
      if (value && kept.has(value)) continue;
      const time = normalizeVenueTime(value);
      // "5:00" on its own could be morning or evening.
      if (!time || (BARE_CLOCK.test(value) && !onThe24HourClock)) miss(field);
      else typed[field] = googleTime(time);
    }
  });
  return { rows: read, wrong };
}

// Closing times only where they fit the venue type: kitchen and last call where food and a
// bar are likely, the kitchen alone at a cafe. A box that already holds an answer stays.
const KITCHEN_AND_BAR = new Set(['Bar / Nightclub', 'Restaurant', 'Lounge', 'Rooftop', 'Brewery / Winery']);

// The same types run on their evenings, so words about their week say nights. Any other
// type, or none, reads by the day.
export const venueKeepsNights = (category) => KITCHEN_AND_BAR.has(category);

const filled = (data, key) => !!(data && typeof data[key] === 'string' && data[key].trim());

export function venueClosingAsks(data) {
  const category = data && data.category;
  const kitchen = KITCHEN_AND_BAR.has(category) || category === 'Cafe / Coffee' || filled(data, 'kitchenLastOrder');
  const lastCall = KITCHEN_AND_BAR.has(category) || filled(data, 'lastCall');
  const ageTime = !!(data && data.agePolicy && data.agePolicy !== 'all_ages');
  const heading = kitchen && lastCall ? 'When do the kitchen and bar close?'
    : kitchen ? 'When does the kitchen close?'
    : lastCall ? 'When is last call?'
    : 'Who can come in?';
  return { kitchen, lastCall, ageTime, heading };
}

const VENUE_TIME_FIELDS = ['kitchenLastOrder', 'lastCall', 'ageRestrictedAfter'];

// Every time box on screen reads as a time (an empty box counts).
export function venueTimesReadable(data) {
  const asks = venueClosingAsks(data);
  const shown = [asks.kitchen && 'kitchenLastOrder', asks.lastCall && 'lastCall', asks.ageTime && 'ageRestrictedAfter'].filter(Boolean);
  return shown.every((k) => normalizeVenueTime(data[k]) !== null);
}

// The answers with every time as "HH:MM". One that cannot be read goes as '', which the
// server takes as "leave it alone", so it cannot fail the whole save.
export function withReadableTimes(data) {
  const out = { ...data };
  for (const k of VENUE_TIME_FIELDS) {
    if (k in out) {
      const read = normalizeVenueTime(out[k]);
      out[k] = read === null ? '' : read;
    }
  }
  return out;
}
