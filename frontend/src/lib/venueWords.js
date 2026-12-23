import { venueKeepsNights } from './venueTime';

// What a venue owner reads that depends on the venue type. A bar or a restaurant keeps its
// nights; a cafe or a studio reads by the day.
const NIGHT = Object.freeze({
  nights: true,
  eventDays: 'Nights with an event or special',
  eventDaysShort: 'Event nights',
  eventNote: "What's on those nights",
  eventNoteExample: 'e.g. Trivia at 8',
  eventNoteExampleLong: 'e.g. Trivia at 8, live band after 10',
  busyDays: 'Nights you think are your busiest',
  busyDaysShort: 'Busy nights',
  targetDay: 'The one night you want fuller',
  targetDayShort: 'Night you want fuller',
  slowGoal: 'Fill slow nights',
  description: 'e.g. Craft cocktail bar with live jazz on weekends',
  quickDeal: 'e.g., Half-price wings until 8pm',
  dealTitle: 'e.g., Half-Price Apps',
  dealDescription: 'e.g., 50% off all appetizers',
  dealTime: 'e.g., 5 to 7pm',
  eventTitle: 'e.g., Live Jazz Night',
  eventTime: 'e.g., 9 PM',
  opens: '4:00 PM',
  closes: '11:00 PM',
  planCompare: 'How your projected night compares to the venues around you',
  qrPlan: 'night out',
});

const DAY = Object.freeze({
  nights: false,
  eventDays: 'Days with an event or special',
  eventDaysShort: 'Event days',
  eventNote: "What's on those days",
  eventNoteExample: 'e.g. Trivia at 2',
  eventNoteExampleLong: 'e.g. Trivia at 2, live music after 4',
  busyDays: 'Days you think are your busiest',
  busyDaysShort: 'Busy days',
  targetDay: 'The one day you want fuller',
  targetDayShort: 'Day you want fuller',
  slowGoal: 'Fill slow days',
  description: 'e.g. Neighborhood spot with room for big groups',
  quickDeal: 'e.g., 10% off for groups of four',
  dealTitle: 'e.g., Group Discount',
  dealDescription: 'e.g., 10% off for groups of four',
  dealTime: 'e.g., 2 to 4pm',
  eventTitle: 'e.g., Saturday Workshop',
  eventTime: 'e.g., 2 PM',
  opens: '9:00 AM',
  closes: '5:00 PM',
  planCompare: 'How your projected day compares to the venues around you',
  qrPlan: 'meetup',
});

export const venueWords = (category) => (venueKeepsNights(category) ? NIGHT : DAY);

// The goal is stored under its first name, so only the chip's label follows the type.
const SLOW_GOAL = NIGHT.slowGoal;
export const venueGoalLabel = (goal, category) => (goal === SLOW_GOAL ? venueWords(category).slowGoal : goal);

// The venue type a Google listing's own types point at: the first type that names one,
// matched on whole words so a barber shop is not a bar.
const LISTING_WORDS = [
  ['night club', 'Bar / Nightclub'], ['bar', 'Bar / Nightclub'], ['pub', 'Bar / Nightclub'],
  ['restaurant', 'Restaurant'], ['cafe', 'Cafe / Coffee'], ['coffee', 'Cafe / Coffee'],
  ['brewery', 'Brewery / Winery'], ['winery', 'Brewery / Winery'],
];
export const listingCategory = (types) => {
  for (const type of Array.isArray(types) ? types : []) {
    const words = ` ${String(type).toLowerCase().replace(/_/g, ' ')} `;
    const hit = LISTING_WORDS.find(([word]) => words.includes(` ${word} `));
    if (hit) return hit[1];
  }
  return '';
};
