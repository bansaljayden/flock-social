// What is on near a person in the coming week (GET /api/venues/nights), for the Nest.
import { choiceOfClock } from './planTime';
import { eventPlanWhen } from './venueEvents';
import { dateKeyOf } from './planTime';

const tenth = (n) => (Math.round(n * 10) / 10).toFixed(1);

/** The person's spot to a tenth of a degree, about 10 km, as "40.6,-75.4", or null with none. */
export const roughSpot = (at) => (
  at && Number.isFinite(at.lat) && Number.isFinite(at.lng) ? `${tenth(at.lat)},${tenth(at.lng)}` : null
);

/** The nights still to come, one a place, in the server's order: soonest day, then nearest. */
export const nightRows = (nights, now = new Date()) => {
  const places = new Set();
  return (Array.isArray(nights) ? nights : []).filter((e) => {
    if (!e || !e.place_id || places.has(e.place_id)) return false;
    // A plan for one that has begun would be for another day or hour.
    const when = eventPlanWhen(e, now);
    if (!when || when.day !== e.event_date || when.time !== choiceOfClock(e.starts_at)) return false;
    places.add(e.place_id);
    return true;
  });
};

/** The hour the nights are read in. The list is cut short, so a page left open reads it again on the next one. */
export const nightsHour = (now = new Date()) => `${dateKeyOf(now)} ${now.getHours()}`;

const ICONS = [
  ['mic', /karaoke|open mic|comedy|poetry/i],
  ['music', /music(?! (?:bingo|trivia|quizzo))|\bdj\b|jazz|piano|\bjam\b|vinyl|\bbands?\b|salsa|dancing/i],
  ['sports', /bowling|skat|climb|\bjump\b|\bski\b/i],
  ['helpCircle', /trivia|quiz/i],
  ['gamepad', /bingo|game|pinball|laser|arcade/i],
];

/** The icon (components/ui/Icons.js) for what is on, by its name. */
export const nightIcon = (title) => (ICONS.find(([, named]) => named.test(String(title || ''))) || ['calendar'])[0];
