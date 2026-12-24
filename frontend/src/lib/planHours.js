import { listingCategory } from './venueWords';
import { FLOCK_HOUR_CHOICES } from '../components/ui/FormBits';

// The hours a plan form offers for a kind of place, and the one it starts on.
export const EVENING_HOURS = Object.freeze({ choices: FLOCK_HOUR_CHOICES, first: '9 PM' });
export const DAYTIME_HOURS = Object.freeze({ choices: Object.freeze(['9 AM', '10 AM', '11 AM', '1 PM', '3 PM']), first: '11 AM' });
export const AFTERNOON_HOURS = Object.freeze({ choices: Object.freeze(['1 PM', '3 PM', '5 PM', '6 PM', '7 PM']), first: '6 PM' });

const BY_KIND = Object.freeze({
  'Cafe / Coffee': DAYTIME_HOURS,
  'Dessert / Bakery': DAYTIME_HOURS,
  'Museum / Gallery': DAYTIME_HOURS,
  'Shop / Market': DAYTIME_HOURS,
  'Activity / Games': AFTERNOON_HOURS,
  'Sports / Outdoors': AFTERNOON_HOURS,
  'Studio / Classes': AFTERNOON_HOURS,
  'Event Space': AFTERNOON_HOURS,
});

/** For a place as the app holds it: by Google's types, or by the one type a card shows. */
export const hoursForVenue = (venue) => {
  if (!venue) return EVENING_HOURS;
  const types = Array.isArray(venue.types) && venue.types.length > 0 ? venue.types : [venue.type];
  return BY_KIND[listingCategory(types)] || EVENING_HOURS;
};
