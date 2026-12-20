// The owner-report attribution label, computed in ONE place.

// The 13 trained categories -> the word a person would use for the place.
const NOUN_BY_CATEGORY = {
  bar: 'bar',
  brewery: 'brewery',
  nightclub: 'club',
  cafe: 'cafe',
  restaurant: 'restaurant',
  fast_food: 'restaurant',
  dessert: 'shop',
  gym: 'gym',
  mall: 'mall',
  museum: 'museum',
  movie_theater: 'theater',
  entertainment: 'venue',
  park: 'park',
};

const FALLBACK_NOUN = 'venue';

// Free-text words -> canonical category.
const WORD_TO_CATEGORY = {
  bar: 'bar', pub: 'bar', tavern: 'bar', lounge: 'bar', nightlife: 'bar',
  nightclub: 'nightclub', club: 'nightclub', night: 'nightclub',
  cafe: 'cafe', coffee: 'cafe', coffeehouse: 'cafe', espresso: 'cafe',
  restaurant: 'restaurant', diner: 'restaurant', bistro: 'restaurant',
  eatery: 'restaurant', grill: 'restaurant', kitchen: 'restaurant',
  pizzeria: 'restaurant', brunch: 'restaurant', breakfast: 'restaurant',
  food: 'restaurant',
  brewery: 'brewery', brewpub: 'brewery', taproom: 'brewery', winery: 'brewery',
  gym: 'gym', fitness: 'gym',
  mall: 'mall',
  museum: 'museum',
  theater: 'movie_theater', theatre: 'movie_theater', cinema: 'movie_theater',
  park: 'park',
  bakery: 'dessert', dessert: 'dessert', gelato: 'dessert',
  arcade: 'entertainment', bowling: 'entertainment',
};

// Anything -> one of the 13 category tokens, or null.
function normalizeCategory(raw) {
  if (typeof raw !== 'string') return null;
  const token = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (Object.prototype.hasOwnProperty.call(NOUN_BY_CATEGORY, token)) return token;
  // Owner prose: first recognized word wins ("Bar / Nightclub" -> bar).
  for (const word of raw.toLowerCase().split(/[^a-z]+/)) {
    if (word && Object.prototype.hasOwnProperty.call(WORD_TO_CATEGORY, word)) {
      return WORD_TO_CATEGORY[word];
    }
  }
  return null;
}

// Google Places types -> category token, or null when nothing matched.
function categoryFromTypes(types) {
  if (!Array.isArray(types) || types.length === 0) return null;
  if (types.includes('night_club')) return 'nightclub';
  if (types.includes('bar') || types.includes('pub')) return 'bar';
  if (types.includes('cafe') || types.includes('coffee_shop')) return 'cafe';
  if (types.includes('gym') || types.includes('fitness_center')) return 'gym';
  if (types.includes('shopping_mall')) return 'mall';
  if (types.includes('museum')) return 'museum';
  if (types.includes('movie_theater')) return 'movie_theater';
  if (types.includes('fast_food_restaurant') || types.includes('meal_takeaway')) return 'fast_food';
  if (types.includes('bakery') || types.includes('ice_cream_shop')) return 'dessert';
  if (types.includes('brewery')) return 'brewery';
  if (types.includes('bowling_alley') || types.includes('amusement_park')
      || types.includes('video_arcade')) return 'entertainment';
  if (types.includes('park') || types.includes('national_park')
      || types.includes('state_park')) return 'park';
  // Explicit restaurant types only — Google's cuisine types all end in _restaurant
  // (italian_restaurant, breakfast_restaurant, ...).
  if (types.some((t) => typeof t === 'string' && (t === 'restaurant' || t.endsWith('_restaurant')))) {
    return 'restaurant';
  }
  return null;
}

// The short word: 'bar', 'cafe', 'club', ... — 'venue' when unknown.
function venueNoun(category) {
  const token = normalizeCategory(category);
  return token ? NOUN_BY_CATEGORY[token] : FALLBACK_NOUN;
}

// The full label: "the bar says", "the cafe says", "the venue says".
function ownerAttribution(category) {
  return `the ${venueNoun(category)} says`;
}

module.exports = {
  NOUN_BY_CATEGORY,
  FALLBACK_NOUN,
  normalizeCategory,
  categoryFromTypes,
  venueNoun,
  ownerAttribution,
};
