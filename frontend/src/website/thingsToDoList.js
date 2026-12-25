// The words and links of /things-to-do (ThingsToDo.js), from the places in thingsToDo.json.
import { startWith, whereOf } from './tonightList';

// id, its heading, its chip, its word in a description.
const KINDS = [
  ['bowling', 'Bowling and arcades', 'Bowling', 'bowling'],
  ['skating', 'Skating', 'Skating', 'skating'],
  ['climbing', 'Climbing and trampolines', 'Climbing', 'climbing'],
  ['sports', 'Courts and sports', 'Sports'],
  ['escape', 'Escape rooms', 'Escape rooms', 'escape rooms'],
  ['golf', 'Mini golf, karts and axe throwing', 'Golf, karts, axes'],
  ['make', 'Make something', 'Make something', 'crafts'],
  ['games', 'Board games and cards', 'Board games', 'board games'],
  ['shows', 'Movies and shows', 'Movies and shows', 'shows'],
  ['outside', 'Outside', 'Outside'],
  ['museums', 'Museums and galleries', 'Museums', 'museums'],
];

/** An area's places by kind, less those whose season was over before `date`. */
export const groupsOf = (area, date) => KINDS.map(([id, title, chip]) => ({
  id,
  title,
  chip,
  places: area.places.filter((place) => place.k === id && !(place.e < date)),
})).filter((group) => group.places.length > 0);

// What a plan is called when every place in it has the same thing to do. With more than one in
// common it is the one they name first.
const PLAN_NAMES = [
  ['Bowling', /[Bb]owl|\bLanes\b|\d lanes\b/],
  ['Skating', /\bskat(e|ing)\b/i],
  ['Climbing', /\bclimb|\bboulder/i],
  ['Trampolines', /\btrampoline/i],
  ['Escape room', /escap/i],
  ['Laser tag', /\blaser tag\b/i],
  ['Mini golf', /\bmini golf\b/i],
  ['Axe throwing', /\baxe\b/i],
  ['Go-karts', /\bkarts?\b/i],
  ['Arcade', /\barcade|\bpinball\b/i],
  ['Pool', /\bpool\b/i],
  ['Curling', /\bcurling\b/i],
  ['Paintball', /\bpaintball\b/i],
  ['Skiing', /\bskiing\b/i],
  ['Pottery', /\bpottery\b|\bceramic/i],
  ['Painting', /\bpainting\b|\bpaint nights\b/i],
  ['Board games', /\bboard games?\b/i],
  ['Game night', /\bgame night\b/i],
  ['Movies', /\bmovies?\b|\bfilms?\b|\bcinema\b/i],
  ['See a show', /\bcomedy\b|\bconcerts?\b|\bmusicals?\b|\bplays\b|\bimprov\b|\blive music\b/i],
];
// What a place of such a kind is there for, when its own words leave it out.
const GIVEN = { skating: 'skating', escape: 'escape room', games: 'game night' };
const total = (all) => all.reduce((sum, n) => sum + n, 0);

export const planNameOf = (places) => {
  const [first] = PLAN_NAMES
    .map(([name, word]) => ({ name, at: places.map((p) => `${p.n} ${p.w} ${GIVEN[p.k] || ''}`.search(word)) }))
    .filter(({ at }) => at.every((i) => i >= 0))
    .sort((a, b) => total(a.at) - total(b.at));
  return first ? first.name : 'Hang out';
};

// The kinds that keep earlier hours than a night out, for the hours the form offers (StartPlan.js).
const OPEN = new Map([['museums', 'day'], ['outside', 'day'], ['make', 'afternoon'], ['sports', 'afternoon']]);

/** The start form with these places filled in. */
export const planHref = (places, area) => {
  const hours = places.map(({ k }) => OPEN.get(k));
  return startWith(places.map((place) => whereOf(area, place)), {
    plan: planNameOf(places),
    ...(hours.every(Boolean) ? { open: hours.includes('day') ? 'day' : 'afternoon' } : {}),
  });
};

const LINK = 'Pick up to four and friends vote on one link.';
const sentence = (words) => {
  const all = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0];
  return all.charAt(0).toUpperCase() + all.slice(1);
};

/** The title, description and heading of an area's page, or of the list of areas. */
export const headOf = (area) => {
  if (!area) {
    return {
      title: 'Things to do with friends near you | Flock',
      description: `Bowling, skating, climbing, escape rooms and shows from Connecticut to Baltimore, by area. ${LINK}`,
      heading: 'Things to do with friends near you',
    };
  }
  const words = KINDS.map(([id, , , word]) => ({ word, count: area.places.filter((p) => p.k === id).length }))
    .filter(({ word, count }) => word && count > 1)
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map(({ word }) => word);
  return {
    title: `Things to do with friends in ${area.short || area.in || area.name} | Flock`,
    description: `${sentence(words)} around ${area.towns}. ${LINK}`,
    heading: `Things to do with friends in ${area.in || area.name}`,
  };
};
