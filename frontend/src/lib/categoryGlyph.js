// Own-property only: an owner-typed "constructor" draws the place mark.

import Icons, { iconMarkup } from '../components/ui/Icons';

const GLYPHS = {
  Food: 'food', Nightlife: 'cocktail', 'Live Music': 'music', Sports: 'sports', Place: 'mapPin',
  Cafe: 'coffee', Beer: 'beer', Wine: 'wine', Games: 'gamepad',
};
const keyFor = (category) => (
  (typeof category === 'string' && Object.prototype.hasOwnProperty.call(GLYPHS, category) && GLYPHS[category]) || GLYPHS.Place
);
const MARKUP = {};
export const glyphPaths = (category) => {
  const key = keyFor(category);
  if (!MARKUP[key]) MARKUP[key] = [iconMarkup(key)];
  return MARKUP[key];
};

// An SVG <g> scaled from the 24 grid to `size` units and centred on (cx, cy).
export const glyphSvgGroup = (category, { cx, cy, size, color, strokeWidth = 2.4 }) => {
  const k = size / 24;
  const x = cx - size / 2;
  const y = cy - size / 2;
  const d = glyphPaths(category).join('').replace(/currentColor/g, color);
  return `<g transform="translate(${x} ${y}) scale(${k})" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${d}</g>`;
};

// For a list row's empty thumbnail.
export function CategoryGlyph({ category, color = 'currentColor', size = 20 }) {
  return Icons[keyFor(category)](color, size);
}

// Never the letters "bar" inside another word, and not a juice bar.
const NIGHTLIFE_TYPE = /^(?:bar|bar_and_grill|pub|lounge|night_club|nightclub|brewpub|brewery|beer_garden|beer_hall|liquor_store|[a-z_]+_(?:bar|pub|lounge))$/;
const NOT_NIGHTLIFE_TYPE = /^(?:juice|smoothie|snack|salad|coffee|tea|dessert|ice_cream)_bar$/;
const typeTokens = (types) => (Array.isArray(types) ? types : [])
  .filter((x) => typeof x === 'string')
  .map((x) => x.trim().toLowerCase());
const isNightlifeType = (x) => NIGHTLIFE_TYPE.test(x) && !NOT_NIGHTLIFE_TYPE.test(x);

// The closed set the map and its filters share.
export const categorizeVenueTypes = (types) => {
  if (!types || types.length === 0) return 'Food';
  const t = types.join(' ').toLowerCase();
  if (typeTokens(types).some(isNightlifeType)) return 'Nightlife';
  if (t.includes('music') || t.includes('concert') || t.includes('performing_arts')) return 'Live Music';
  if (t.includes('stadium') || t.includes('gym') || t.includes('sports') || t.includes('bowling') || t.includes('fitness')) return 'Sports';
  if (t.includes('restaurant') || t.includes('cafe') || t.includes('bakery') || t.includes('food') || t.includes('pizza') || t.includes('meal') || t.includes('diner') || t.includes('juice') || t.includes('smoothie') || t.includes('brunch') || t.includes('breakfast')) return 'Food';
  return 'Food'; // default for libraries, parks, museums, etc.
};

// Place, the place mark, for a shop, a park or a museum, where the filters' category falls back to
// Food.
const WINE_TYPE = /^(?:wine_bar|winery|wine_lounge)$/;
const BEER_TYPE = /^(?:pub|[a-z_]+_pub|brewery|brewpub|beer_garden|beer_hall|taproom)$/;
const CAFE_TYPE = /^(?:cafe|coffee_shop|tea_house|cafeteria_coffee|coffee)$/;
const GAMES_TYPE = /^(?:amusement_center|video_arcade|arcade|game_store_arcade)$/;
export const glyphCategoryFor = (types) => {
  const list = typeTokens(types);
  if (!list.length) return 'Place';
  const category = categorizeVenueTypes(list);
  if (category === 'Nightlife') {
    if (list.some((x) => WINE_TYPE.test(x))) return 'Wine';
    if (list.some((x) => BEER_TYPE.test(x))) return 'Beer';
    return category;
  }
  if (category !== 'Food') return category;
  if (list.some((x) => GAMES_TYPE.test(x))) return 'Games';
  const t = list.join(' ');
  if (list.some((x) => CAFE_TYPE.test(x)) && !t.includes('restaurant')) return 'Cafe';
  const food = ['restaurant', 'cafe', 'bakery', 'food', 'pizza', 'meal', 'diner', 'juice', 'smoothie', 'brunch', 'breakfast'];
  return food.some((w) => t.includes(w)) ? 'Food' : 'Place';
};
