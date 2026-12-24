// The words of a verified venue's deal.
const words = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// { title, time_slot, days } from whatever a payload carried, or null.
export function dealOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = words(raw.title);
  if (!title) return null;
  return { title, time_slot: words(raw.time_slot), days: words(raw.days) };
}

// When it runs, the way the venue page prints it: "Happy Hour · Weekdays".
export function dealWhen(deal) {
  const d = dealOf(deal);
  return d ? [d.time_slot, d.days].filter(Boolean).join(' · ') : '';
}
