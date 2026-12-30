// The words and links of /this-weekend (ThisWeekend.js). What has a date comes from thisWeekend.json,
// which is made from the lists of winter and New Year's Day and from the calendars of theaters and
// arenas (`v` is the hall a show is in), and the weekly nights from tonight.json.
import WEEKEND from './thisWeekend.json';
import { afterMidnight, hourText, inTown, kindsOf, planOf, searchName, startWith, whereOf } from './tonightList';
import { daysAfter, isOn, nightNow, shortDay } from './tonightNow';

const DOT = String.fromCharCode(0xb7);
const LINK = 'Pick up to four and friends vote on one link.';
const PARTS = ['sun', 'fri', 'sat'];
const NAMES = { fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
// How many days after its Friday a date is.
const sinceFriday = (date) => (new Date(`${date}T12:00:00Z`).getUTCDay() + 2) % 7;
const partOf = (date) => PARTS[(sinceFriday(date) + 1) % 3];

// One row for each day something is on, or one for a weekend it is on from Friday to Sunday. A play
// starts at its own hour on each of the three.
const datedRows = ({ s, u, on, ...thing }) => {
  const weekends = new Map();
  for (const day of on) {
    const friday = daysAfter(day[0], -sinceFriday(day[0]));
    weekends.set(friday, [...(weekends.get(friday) || []), day]);
  }
  const row = { ...thing, u: s ? `/winter/${thing.k}/${s}` : u };
  return [...weekends].flatMap(([friday, days]) => (days.length === 3 && !thing.v
    ? [{ ...row, part: 'weekend', at: friday, from: friday, e: days[2][0], days }]
    : days.map(([date, hour, till]) => ({ ...row, part: partOf(date), at: `${date} ${hour}`, from: date, e: date, hour, till }))));
};

const nightRows = (area) => area.places.flatMap(({ n, t, u, on }) => on.filter(([day]) => NAMES[day])
  .map(([day, hour, what, from, until]) => ({ n, t, u, what, part: day, at: `${day} ${hour}`, from: from || undefined, e: until, hour })));

// By the hour, what has a date before what is on every week. With no hour it is open for the day.
const inOrder = (a, b) => afterMidnight(a.hour || '04:00') - afterMidnight(b.hour || '04:00')
  || (a.hour || '').localeCompare(b.hour || '')
  || Number(Boolean(a.what)) - Number(Boolean(b.what))
  || Number(a.k === 'restaurant-weeks') - Number(b.k === 'restaurant-weeks');

/** An area's weekend by day, for PlanPicks. With `every`, all of the weekends there are, for the file the site serves. */
export const groupsOf = (area, { parts }, every = false) => {
  const rows = [...WEEKEND.areas[area.id].flatMap((i) => datedRows(WEEKEND.events[i])), ...nightRows(area)];
  return parts.map((part) => ({
    id: part.id,
    title: part.title,
    chip: part.name,
    places: rows.filter((row) => row.part === part.id && (every || (!part.over && isOn(part, row.from, row.e)))).sort(inOrder),
  })).filter(({ places }) => places.length > 0);
};

const saidHour = (at) => hourText(at).replace(/^[NM]/, (letter) => letter.toLowerCase());

/** What a row says: its town, what it is, and what somebody has to know before they set out. */
export const weekendWords = ({ t, w, what, till, last, e, r, o }) => (what ? `${what} ${inTown(t)}` : [
  `${t.slice(0, -', PA'.length)} ${DOT} ${w}`,
  till && !/until|\d [AP]M/.test(w) && `until ${saidHour(till)}`,
  last > e && !till && `until ${shortDay(last)}`,
  r && 'sign up first',
  o && `${o} and over`,
].filter(Boolean).join(', '));

const hourBefore = (at) => `${String(Number(at.slice(0, 2)) - 1).padStart(2, '0')}:${at.slice(3) < '30' ? '00' : '30'}`;

// The day and hour to plan for. Something on all weekend is for Saturday, or for Sunday once that is
// over, in the early afternoon or at the hour named for it (m). Many restaurants leave a set menu off on a Saturday, so a restaurant
// week is for dinner on the Friday. People meet for a plunge an hour before the water.
const whenOf = ({ part, what, k, from, hour, days, m }) => {
  if (what) return { part, on: part, at: hour };
  if (days) {
    const meals = k === 'restaurant-weeks';
    const today = nightNow().date;
    const [date, opens] = days.slice(meals ? 0 : 1).find(([day]) => day >= today && !(meals && partOf(day) === 'sat')) || days[2];
    return { part: partOf(date), on: date, at: meals ? '19:00' : m || [opens, '13:00'].sort()[1] };
  }
  return { part, on: from, at: k === 'polar-plunges' && hour ? hourBefore(hour) : m || hour || '13:00' };
};

// Friends meet for a show at its hall. In a vote between several places each says which show it is.
const spotOf = (place, alone) => whereOf(null, place.v ? { ...place, n: alone ? place.v : `${place.n}, ${place.v}` } : place);

/** The start form with these places filled in, for the first of them. */
export const weekendHref = (places) => {
  const plans = places.map((place) => ({ ...whenOf(place), name: place.what ? planOf(place.what) : place.n, by: place.k === 'polar-plunges' && place.hour }))
    .sort((a, b) => a.part.localeCompare(b.part) || a.at.localeCompare(b.at));
  const [{ part, on, at, name, by }] = plans;
  const same = (key, value) => plans.every((plan) => plan[key] === value);
  return startWith(places.map((place) => spotOf(place, places.length === 1)), {
    plan: same('name', name) ? name : `${same('part', part) ? NAMES[part] : 'Weekend'} plans`,
    on,
    at,
    ...(places.length === 1 && by && { by }),
  });
};

/** The title, description and heading of an area's page, or of the list of areas. functions/_lib/tonight.js puts the weekend it is in `said`. */
export const headOf = (area, said) => {
  if (!area) {
    return {
      title: `Things to do this weekend near you, ${said} | Flock`,
      description: `Festivals, shows, trivia and live music by area, from Connecticut to Baltimore, ${said}. ${LINK}`,
      heading: `Things to do this weekend near you, ${said}`,
    };
  }
  const nights = nightRows(area).flatMap(({ what }) => kindsOf(what));
  const words = [['trivia', 'trivia'], ['music', 'live music'], ['karaoke', 'karaoke'], ['bingo', 'bingo'], ['skating', 'skating'], ['running', 'group runs'], ['bowling', 'bowling']]
    .map(([kind, word]) => ({ word, count: nights.filter((k) => k === kind).length }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 2)
    .map(({ word }) => word);
  const title = `Things to do in ${searchName(area)} this weekend`;
  return {
    title: `${title}, ${said}${title.length > 40 ? '' : ' | Flock'}`,
    description: `Festivals, shows, ${words.join(' and ')} around ${area.towns}, ${said}. ${LINK}`,
    heading: `Things to do in ${area.in || area.name} this weekend, ${said}`,
  };
};
