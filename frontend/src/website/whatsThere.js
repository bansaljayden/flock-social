// What the site's own lists say of a place a plan names the way they fill it in ("Kome, Center
// Valley, PA"): what is on there that night, or else what there is to do. GuestInvite.js loads this
// for a plan with such a name in it.
import { nightOf } from '../lib/planTime';
import { DAYS, NEW_YEARS_EVE, nightNow } from './tonightNow';
import { asOwnersSay as nightsAsOwnersSay, hourText, whereOf } from './tonightList';
import { asOwnersSay as eveAsOwnersSay } from './newYearsEveList';
import { ownersNow } from './ownersNights';

const inMinutes = (at) => at.split(':').reduce((hours, minutes) => hours * 60 + Number(minutes), 0);
const siteOf = (url) => new URL(url).hostname.replace(/^www\./, '');

// Everything a list has under each name a plan can give a place.
const byName = (areas, rowsOf) => {
  const found = new Map();
  for (const area of areas) {
    for (const place of area.places) {
      const name = whereOf(area, place);
      found.set(name, [...(found.get(name) || []), ...rowsOf(place)]);
    }
  }
  return found;
};

const dateOf = (night) => `${night.getFullYear()}-${String(night.getMonth() + 1).padStart(2, '0')}-${String(night.getDate()).padStart(2, '0')}`;

async function onThatNight(night) {
  const date = dateOf(night);
  const owners = await ownersNow();
  if (date === NEW_YEARS_EVE) {
    const { default: list } = await import('./newYearsEve.json');
    return byName(list.areas.map((area) => eveAsOwnersSay(area, owners)), (place) => [
      { at: place.at, url: place.u, words: [place.w, place.p, place.o && `${place.o}+`] },
    ]);
  }
  // A weekly night is most likely not on when its day is a holiday.
  const day = DAYS[(night.getDay() + 6) % 7][0];
  if (nightNow(new Date(night.getFullYear(), night.getMonth(), night.getDate(), 12)).notes[day]) return new Map();
  const { default: list } = await import('./tonight.json');
  return byName(list.areas.map((area) => nightsAsOwnersSay(area, owners)), (place) => place.on
    .filter(([weekday, , , from, until]) => weekday === day && !(from > date) && !(until && until < date))
    .map(([, at, what]) => ({ at, url: place.u, words: [what] })));
}

async function toDoThere(night) {
  const { default: list } = await import('./thingsToDo.json');
  const date = dateOf(night);
  return byName(list.areas, (place) => (place.e < date ? [] : [{ url: place.u, words: [place.w] }]));
}

/** { [name]: { line, site, href } } for those of `names` that are on a list. `when` is the plan's time, or null. */
export async function whatsThere(names, when) {
  const night = nightOf(when || new Date());
  const [on, toDo] = await Promise.all([when ? onThatNight(night) : new Map(), toDoThere(night)]);
  // Of two things on that night, the one nearest the plan's own hour.
  const start = when ? when.getHours() * 60 + when.getMinutes() : 0;
  const nearest = (rows) => [...rows].sort((a, b) => Math.abs(inMinutes(a.at) - start) - Math.abs(inMinutes(b.at) - start))[0];
  return Object.fromEntries(names.flatMap((name) => {
    const row = nearest(on.get(name) || []) || (toDo.get(name) || [])[0];
    if (!row) return [];
    // The dot stays on the line of the words before it.
    const line = [row.at && hourText(row.at), ...row.words].filter(Boolean).join('\u00a0\u00b7 ');
    return [[name, { line, site: siteOf(row.url), href: row.url }]];
  }));
}
