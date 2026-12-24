import { venueKeepsNights } from './venueTime';

// The venue types an owner picks from.
export const VENUE_CATEGORIES = Object.freeze([
  'Bar / Nightclub', 'Restaurant', 'Cafe / Coffee', 'Dessert / Bakery', 'Brewery / Winery', 'Lounge', 'Rooftop',
  'Activity / Games', 'Sports / Outdoors', 'Live Music / Shows', 'Studio / Classes', 'Museum / Gallery',
  'Shop / Market', 'Hotel', 'Event Space', 'Other',
]);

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
  room: 'How big is the room?',
  capacity: 'How many people fit comfortably',
  dwell: 'How long a group usually stays',
  spend: 'Typical spend per person',
  quirks: 'e.g. The patio holds 40 more but we close it when it drops below 55.',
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
  room: 'How big is your place?',
  capacity: 'How many people fit comfortably',
  dwell: 'How long a group usually stays',
  spend: 'Typical spend per person',
  quirks: 'e.g. The lot fills by noon, but there is free parking behind the church.',
});

// The types neither a bar nor a cafe speaks for: what changes from the set each starts from.
const BY_TYPE = Object.freeze({
  'Dessert / Bakery': Object.freeze({
    ...DAY,
    description: 'e.g. Bakery with room for six at the big table',
    quickDeal: 'e.g., Half-dozen cookies for $10',
    dealTitle: 'e.g., Half-Dozen for $10',
    dealDescription: 'e.g., Any six cookies for $10',
  }),
  'Activity / Games': Object.freeze({
    ...DAY,
    eventDays: 'Days with a league or special',
    eventNoteExample: 'e.g. League at 7',
    eventNoteExampleLong: 'e.g. League at 7, two games for one before 5',
    description: 'e.g. Axe throwing lanes for groups of up to 20',
    quickDeal: 'e.g., Second hour half price',
    dealTitle: 'e.g., Second Hour Half Price',
    dealDescription: 'e.g., Book one hour, get the second half price',
    eventTitle: 'e.g., Beginner League',
    eventTime: 'e.g., 7 PM',
    opens: '12:00 PM',
    closes: '9:00 PM',
    capacity: 'How many people can play at once',
    dwell: 'How long one visit lasts',
    spend: 'Typical price per person',
    quirks: 'e.g. Closed-toe shoes only, and under 13s need a parent on the lane.',
  }),
  'Sports / Outdoors': Object.freeze({
    ...DAY,
    eventDays: 'Days with an open session or special',
    eventNoteExample: 'e.g. Open climb at 6',
    eventNoteExampleLong: 'e.g. Open climb at 6, free gear rental on Tuesdays',
    description: 'e.g. Indoor climbing gym with day passes and rentals',
    quickDeal: 'e.g., Four day passes for the price of three',
    dealTitle: 'e.g., Group Day Pass',
    dealDescription: 'e.g., Four day passes for the price of three',
    eventTitle: 'e.g., Beginner Climb',
    capacity: 'How many people can take part at once',
    dwell: 'How long one visit lasts',
    spend: 'Typical price per person',
    quirks: 'e.g. Everyone signs a waiver first, so come ten minutes early.',
  }),
  'Live Music / Shows': Object.freeze({
    ...NIGHT,
    eventDays: 'Nights with a show',
    eventDaysShort: 'Show nights',
    eventNoteExample: 'e.g. Open mic at 7',
    eventNoteExampleLong: 'e.g. Open mic at 7, headliner at 9',
    description: 'e.g. 200-seat room with live bands every weekend',
    quickDeal: 'e.g., Two tickets for one until 6pm',
    dealTitle: 'e.g., Two for One',
    dealDescription: 'e.g., Two tickets for the price of one',
    eventTitle: 'e.g., Open Mic',
    eventTime: 'e.g., 8 PM',
    capacity: 'How many people the room holds',
    dwell: 'How long a show usually runs',
    spend: 'Typical ticket price',
    quirks: 'e.g. The balcony sells out first, and doors open an hour early.',
  }),
  'Studio / Classes': Object.freeze({
    ...DAY,
    eventDays: 'Days with a class or special',
    eventDaysShort: 'Class days',
    eventNoteExample: 'e.g. Open studio at 6',
    eventNoteExampleLong: 'e.g. Open studio at 6, pottery wheel on Saturdays',
    description: 'e.g. Paint and pottery studio with classes for beginners',
    quickDeal: 'e.g., Bring a friend for half price',
    dealTitle: 'e.g., Bring a Friend',
    dealDescription: 'e.g., Your friend takes the class for half price',
    capacity: 'How many people fit in one class',
    dwell: 'How long a class usually runs',
    spend: 'Typical price per person',
    quirks: 'e.g. Pieces take two weeks to fire, so gifts need an early start.',
  }),
  'Museum / Gallery': Object.freeze({
    ...DAY,
    eventNoteExample: 'e.g. Guided tour at 2',
    eventNoteExampleLong: 'e.g. Guided tour at 2, free entry on Sundays',
    description: 'e.g. Local art museum with a sculpture garden',
    quickDeal: 'e.g., Free entry for groups of four',
    dealTitle: 'e.g., Group Entry',
    dealDescription: 'e.g., Four tickets for the price of three',
    eventTitle: 'e.g., Gallery Talk',
    dwell: 'How long one visit lasts',
    spend: 'Typical ticket price',
    quirks: 'e.g. The top floor is the quiet one, and the last entry is at 4.',
  }),
  'Shop / Market': Object.freeze({
    ...DAY,
    eventNoteExample: 'e.g. Tasting at 1',
    eventNoteExampleLong: 'e.g. Tasting at 1, live music on Saturdays',
    description: 'e.g. Indoor market with 20 local vendors',
    eventTitle: 'e.g., Maker Market',
    dwell: 'How long one visit lasts',
    quirks: 'e.g. The best produce is gone by 11 on Saturdays.',
  }),
});

export const venueWords = (category) => (Object.prototype.hasOwnProperty.call(BY_TYPE, category)
  ? BY_TYPE[category]
  : venueKeepsNights(category) ? NIGHT : DAY);

// How people are served and whether there are seats outside, asked only where people sit down
// to eat or drink. An answer already given stays on screen.
const TABLES = new Set(['', 'Bar / Nightclub', 'Restaurant', 'Cafe / Coffee', 'Dessert / Bakery', 'Brewery / Winery', 'Lounge', 'Rooftop', 'Hotel']);
export const venueSeatingAsks = (data) => {
  const category = (data && data.category) || '';
  return {
    service: TABLES.has(category) || !!(data && data.serviceStyle),
    outdoor: TABLES.has(category) || category === 'Event Space' || typeof (data && data.hasOutdoorSeating) === 'boolean',
  };
};

// The goal is stored under its first name, so only the chip's label follows the type.
const SLOW_GOAL = NIGHT.slowGoal;
export const venueGoalLabel = (goal, category) => (goal === SLOW_GOAL ? venueWords(category).slowGoal : goal);

// The venue type a Google listing's own types point at: the first type that names one,
// matched on whole words so a barber shop is not a bar.
const LISTING_WORDS = [
  ['night club', 'Bar / Nightclub'], ['bar', 'Bar / Nightclub'], ['pub', 'Bar / Nightclub'],
  ['restaurant', 'Restaurant'], ['cafe', 'Cafe / Coffee'], ['coffee', 'Cafe / Coffee'],
  ['brewery', 'Brewery / Winery'], ['winery', 'Brewery / Winery'],
  ['bakery', 'Dessert / Bakery'], ['dessert', 'Dessert / Bakery'], ['ice cream', 'Dessert / Bakery'],
  ['bowling alley', 'Activity / Games'], ['video arcade', 'Activity / Games'], ['amusement center', 'Activity / Games'],
  ['amusement park', 'Activity / Games'], ['miniature golf', 'Activity / Games'], ['adventure sports', 'Activity / Games'],
  ['go karting', 'Activity / Games'],
  ['live music', 'Live Music / Shows'], ['concert hall', 'Live Music / Shows'], ['comedy club', 'Live Music / Shows'],
  ['performing arts', 'Live Music / Shows'], ['opera house', 'Live Music / Shows'],
  ['art studio', 'Studio / Classes'], ['yoga', 'Studio / Classes'],
  ['museum', 'Museum / Gallery'], ['art gallery', 'Museum / Gallery'],
  ['gym', 'Sports / Outdoors'], ['sports', 'Sports / Outdoors'], ['ski resort', 'Sports / Outdoors'],
  ['ice skating', 'Sports / Outdoors'], ['golf course', 'Sports / Outdoors'],
  ['hotel', 'Hotel'], ['event venue', 'Event Space'], ['banquet hall', 'Event Space'], ['wedding venue', 'Event Space'],
];
// Google adds these to many places that are something else first, so they count only when no
// other type names one.
const LAST_WORDS = [['market', 'Shop / Market'], ['store', 'Shop / Market'], ['park', 'Sports / Outdoors']];
export const listingCategory = (types) => {
  for (const list of [LISTING_WORDS, LAST_WORDS]) {
    for (const type of Array.isArray(types) ? types : []) {
      const words = ` ${String(type).toLowerCase().replace(/_/g, ' ')} `;
      const hit = list.find(([word]) => words.includes(` ${word} `));
      if (hit) return hit[1];
    }
  }
  return '';
};
