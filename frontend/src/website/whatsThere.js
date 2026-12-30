// What the site's own lists say of a place a plan names the way they fill it in ("Kome, Center
// Valley, PA"): what is on there that night, or else what there is to do. GuestInvite.js loads this
// for a plan with such a name in it.
import { dateKeyOf, nightOf } from '../lib/planTime';
import { clockThere, DAYS, NEW_YEARS_DAY, NEW_YEARS_EVE, nightNow } from './tonightNow';
import { asOwnersSay as nightsAsOwnersSay, hourText, whereOf } from './tonightList';
import { asOwnersSay as eveAsOwnersSay, wordsFor } from './newYearsEveList';
import { ownersNow } from './ownersNights';

// The small hours end the night, so they come after 11 PM.
const inNight = (minutes) => (minutes < 240 ? minutes + 1440 : minutes);
const inMinutes = (at) => inNight(at.split(':').reduce((hours, minutes) => hours * 60 + Number(minutes), 0));
const siteOf = (url) => new URL(url).hostname.replace(/^www\./, '');
const inWords = (at) => hourText(at).replace(/^[NM]/, (first) => first.toLowerCase()).replace(' ', '\u00a0');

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

// What starts at midnight on New Year's Day is still the night before.
async function onNewYearsDay(found, isOn) {
  const { default: { lists, more } } = await import('./newYearsDay.json');
  for (const { places } of [...lists.flatMap(({ parts }) => parts), ...more]) {
    for (const { n, t, at, u, w, p } of places.filter((place) => isOn(place.at))) {
      const name = `${n}, ${t}`;
      found.set(name, [...(found.get(name) || []), { at, url: u, words: [w, p] }]);
    }
  }
  return found;
}

async function onThatNight(night) {
  const date = dateKeyOf(night);
  const owners = await ownersNow();
  if (date === NEW_YEARS_EVE) {
    const [{ default: list }, { default: drops }] = await Promise.all([import('./newYearsEve.json'), import('./newYearsEveDrops.json')]);
    const found = byName(list.areas.map((area) => eveAsOwnersSay(area, owners)), (place) => [
      { at: place.at, url: place.u, page: place.s, words: [wordsFor({ ...place, o: 0 }), place.p, place.o && `${place.o}+`] },
    ]);
    // What falls in a town without an area page: "A gazebo", or of a show the words about it.
    for (const { id, places } of drops.parts) {
      for (const place of places) {
        const name = `${place.n}, ${place.t}`;
        const words = place.w.split(' \u00b7 ')[1];
        const what = id === 'fireworks' ? `${/drone/i.test(place.d) ? 'Drones' : 'Fireworks'} ${words}` : place.d;
        if (!found.has(name)) found.set(name, [{ at: place.falls || place.at, falls: Boolean(place.falls), url: place.u, page: place.s, words: [what, place.p] }]);
      }
    }
    return onNewYearsDay(found, (at) => at < '04:00');
  }
  if (date === NEW_YEARS_DAY) return onNewYearsDay(new Map(), (at) => at >= '04:00');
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
  const date = dateKeyOf(night);
  return byName(list.areas, (place) => (place.e < date ? [] : [{ url: place.u, words: [place.w] }]));
}

/**
 * { [name]: { line, site, href } } for those of `names` that are on a list. `when` is the plan's time, or null.
 * What has a page here leads to it, with `ours` set: the whole night is there, and the way to the place's own site.
 */
export async function whatsThere(names, when) {
  // The lists' hours are those where the places are.
  const there = clockThere(when || new Date());
  const zone = when && there.getHours() !== when.getHours() ? '\u00a0ET' : '';
  const night = nightOf(there);
  const [on, toDo] = await Promise.all([when ? onThatNight(night) : new Map(), toDoThere(night)]);
  // Of two things on that night, the one nearest the plan's own hour.
  const start = inNight(there.getHours() * 60 + there.getMinutes());
  const nearest = (rows) => [...rows].sort((a, b) => Math.abs(inMinutes(a.at) - start) - Math.abs(inMinutes(b.at) - start))[0];
  return Object.fromEntries(names.flatMap((name) => {
    const row = nearest(on.get(name) || []) || (toDo.get(name) || [])[0];
    if (!row) return [];
    // The plan's own hour is over the places already, and another one says what it is the hour of.
    const lead = row.at && inMinutes(row.at) !== start && `${row.falls ? 'At' : 'Starts at'} ${inWords(row.at)}${zone}`;
    // The dot stays on the line of the words before it.
    const line = [lead, ...row.words].filter(Boolean).join('\u00a0\u00b7 ');
    if (row.page) return [[name, { line, site: 'Details', href: `/new-years-eve/${row.page}`, ours: true }]];
    return [[name, { line, site: siteOf(row.url), href: row.url }]];
  }));
}
