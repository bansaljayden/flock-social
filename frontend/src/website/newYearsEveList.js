// The words and links of /new-years-eve (NewYearsEve.js), from the places in newYearsEve.json.
import { NEW_YEARS_EVE } from './tonightNow';
import { ownerOf } from './ownersNights';

// id, its heading, its word in a title.
const KINDS = [
  ['drop', 'Drops and fireworks', 'midnight drops'],
  ['party', 'Parties', 'parties'],
  ['music', 'Live music', 'live music'],
  ['dinner', 'Dinner', 'dinners'],
  ['show', 'Comedy and shows', 'shows'],
  ['games', 'Games', 'games'],
  ['family', 'With kids', 'events for kids'],
];
const YEAR = NEW_YEARS_EVE.slice(0, 4);

/** The start form's own limit (StartPlan.js). */
export const PICKS_MAX = 4;

const samePlace = (a) => (b) => a.n === b.n && a.t === b.t;

/** An area with the parties that owners have changed since the site was built (ownersNights.js). */
export const asOwnersSay = (area, owners) => {
  if (owners.size === 0) return area;
  const stands = (place) => ownerOf(owners, place).same.some(([day, at]) => day === NEW_YEARS_EVE && at === place.at);
  const owned = area.places.filter((place) => ownerOf(owners, place));
  const changed = owned.filter((place, i) => owned.findIndex(samePlace(place)) === i).flatMap((place) => ownerOf(owners, place).nights
    .filter(([, , , , until]) => until === NEW_YEARS_EVE)
    .map(([, at, w]) => ({ n: place.n, t: place.t, u: place.u, k: place.k, w, at })));
  return { ...area, places: [...area.places.filter((place) => !ownerOf(owners, place) || stands(place)), ...changed] };
};

/** An area's places by kind, each kind in clock order. */
export const groupsOf = (area) => KINDS.map(([id, title]) => ({
  id,
  title,
  places: area.places
    .filter((place) => place.k === id)
    .sort((a, b) => a.at.localeCompare(b.at) || a.n.localeCompare(b.n)),
})).filter((group) => group.places.length > 0);

const whereOf = (area, place) => `${place.n}, ${place.t}${place.t.includes(',') ? '' : `, ${area.state}`}`;

/** The start form with these places filled in, at the hour of the first of them. */
export const planHref = (area, places) => {
  const q = new URLSearchParams({ plan: "New Year's Eve", on: NEW_YEARS_EVE, at: places.map((p) => p.at).sort()[0] });
  for (const place of places) q.append('where', whereOf(area, place));
  return `/start#${q}`;
};

const LINK = 'Pick up to four and friends vote on one link.';

/** The title, description and heading of an area's page, or of the list of areas. */
export const headOf = (area) => {
  if (!area) {
    return {
      title: `New Year's Eve ${YEAR} near you | Flock`,
      description: `What is on for New Year's Eve from Connecticut to Baltimore, by area, with start times. ${LINK}`,
      heading: `New Year's Eve ${YEAR} near you`,
    };
  }
  const [first, second] = KINDS.map(([id, , word]) => ({ word, count: area.places.filter((p) => p.k === id).length }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count)
    .map(({ word }) => word);
  const words = second ? `${first} and ${second}` : first;
  return {
    title: `New Year's Eve ${YEAR} in ${area.short || area.in || area.name} | Flock`,
    description: `New Year's Eve ${words} around ${area.towns}, with start times. ${LINK}`,
    heading: `New Year's Eve ${YEAR} in ${area.in || area.name}`,
  };
};
