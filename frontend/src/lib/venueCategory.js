/**
 * Which venues a Discover category filter shows.
 *
 * This lived inside the map component, so only the pins were filtered: with
 * "Sports" on, the map hid every other pin (and could say there were none)
 * while the count chip still counted, and the list still listed, every venue.
 * The chip and the list use the same test now (App.js, discoverListVenues).
 * It is here, not in the map's file, because that file is the lazily loaded
 * map and importing from it would pull the map into the first bundle.
 */
export const venueMatchesCategory = (v, filterCategory) => {
  const t = (v.types || []).join(' ').toLowerCase();
  const nm = (v.name || '').toLowerCase();
  let show = true;
  if (filterCategory && filterCategory !== 'All') {
    if (filterCategory === 'Food') {
      show = t.includes('restaurant') || t.includes('cafe') || t.includes('food') || t.includes('bakery') || t.includes('meal') || t.includes('pizza') || t.includes('diner') || t.includes('bar') || t.includes('juice') || t.includes('smoothie') || t.includes('brunch') || t.includes('breakfast') || v.category === 'Food';
    } else if (filterCategory === 'Nightlife') {
      show = t.includes('bar') || t.includes('night_club') || t.includes('club') || t.includes('liquor') || t.includes('lounge') || v.category === 'Nightlife';
    } else if (filterCategory === 'Live Music') {
      show = t.includes('music') || t.includes('concert') || t.includes('performing_arts') || nm.includes('music') || nm.includes('jazz') || v.category === 'Live Music';
    } else if (filterCategory === 'Sports') {
      show = t.includes('stadium') || t.includes('gym') || t.includes('sports') || t.includes('bowling') || t.includes('fitness') || nm.includes('sport') || v.category === 'Sports';
    }
  }
  return show;
};
