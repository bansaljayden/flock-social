import { haversineKm } from './distance';

export const VENUE_FILTERS = ['All', 'Food', 'Nightlife', 'Activities', 'Live Music', 'Sports'];
export const filterWord = (category) => (category === 'Activities' ? 'activity' : String(category).toLowerCase());

const ACTIVITY_TYPE = /bowling|arcade|amusement|miniature_golf|indoor_golf|go_kart|adventure_sports|ice_skating|paintball|karaoke|escape_room|art_studio/;
const ACTIVITY_NAME = /\b(?:escape (?:rooms?|games?)|(?:axe|hatchet) throwing|bowling|arcade|laser tag|mini(?:ature)? golf|karaoke|go[- ]karts?|trampoline)\b/;
const isActivity = (v) => ACTIVITY_TYPE.test((v.types || []).join(' ').toLowerCase()) || ACTIVITY_NAME.test((v.name || '').toLowerCase());

// The places around a person are searched for as food and bars, so the Activities filter asks
// for its own. Google's answer can reach states away, so only the ones near the point join.
export const ACTIVITY_SEARCH = 'fun activities for groups';
const ACTIVITY_KM = 40;
export const activitiesNear = (venues, at) => (venues || []).filter((v) => isActivity(v)
  && Number.isFinite(v.location?.latitude) && Number.isFinite(v.location?.longitude)
  && haversineKm(at.lat, at.lng, v.location.latitude, v.location.longitude) <= ACTIVITY_KM);

/** The pins with `more` after them, each place once and each with its own id. */
export const withMorePins = (pins, more) => {
  const have = new Set(pins.map((v) => v.place_id));
  const fresh = more.filter((v) => !have.has(v.place_id));
  if (fresh.length === 0) return pins;
  const top = pins.reduce((n, v) => (typeof v.id === 'number' && v.id > n ? v.id : n), 0);
  return [...pins, ...fresh.map((v, i) => ({ ...v, id: top + i + 1 }))];
};

/** Which venues a Discover category filter shows. */
export const venueMatchesCategory = (v, filterCategory) => {
  const t = (v.types || []).join(' ').toLowerCase();
  const nm = (v.name || '').toLowerCase();
  let show = true;
  if (filterCategory && filterCategory !== 'All') {
    if (filterCategory === 'Food') {
      show = t.includes('restaurant') || t.includes('cafe') || t.includes('food') || t.includes('bakery') || t.includes('meal') || t.includes('pizza') || t.includes('diner') || t.includes('bar') || t.includes('juice') || t.includes('smoothie') || t.includes('brunch') || t.includes('breakfast') || (v.category === 'Food' && !isActivity(v));
    } else if (filterCategory === 'Nightlife') {
      show = t.includes('bar') || t.includes('night_club') || t.includes('club') || t.includes('liquor') || t.includes('lounge') || v.category === 'Nightlife';
    } else if (filterCategory === 'Live Music') {
      show = t.includes('music') || t.includes('concert') || t.includes('performing_arts') || nm.includes('music') || nm.includes('jazz') || v.category === 'Live Music';
    } else if (filterCategory === 'Sports') {
      show = t.includes('stadium') || t.includes('gym') || t.includes('sports') || t.includes('bowling') || t.includes('fitness') || nm.includes('sport') || v.category === 'Sports';
    } else if (filterCategory === 'Activities') {
      show = isActivity(v);
    }
  }
  return show;
};
