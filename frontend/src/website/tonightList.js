// The words and links of /tonight (Tonight.js), from the nights in tonight.json.
import { DAYS } from './tonightNow';
import { ownerOf } from './ownersNights';

// id, its chip, its word in a sentence, the names it goes by. A night can be two of them:
// "Trivia or music bingo".
const KIND_OF = [
  ['trivia', 'Trivia', 'trivia', /trivia|quiz|game show/i],
  ['music', 'Live music', 'live music', /live music|jazz|piano|vinyl|^dj night/i],
  ['karaoke', 'Karaoke', 'karaoke', /karaoke/i],
  ['open-mic', 'Open mic', 'open mics', /open mic|\bjam\b/i],
  ['bingo', 'Bingo', 'bingo', /bingo/i],
  ['bowling', 'Bowling', 'bowling', /bowl/i],
  ['skating', 'Skating', 'skating', /skat/i],
  ['running', 'Group runs', 'group runs', /\bruns?\b/i],
  ['games', 'Games', 'game nights', /\bgames?\b(?! show)|pinball|laser tag|arcade|\bchess\b|mahjong|table tennis/i],
  ['climbing', 'Climbing and jumping', 'climbing', /climb|\bjump\b/i],
  ['dancing', 'Dancing', 'dancing', /danc|salsa/i],
];
const OTHER = ['other', 'Other'];

export const kindsOf = (what) => {
  const found = KIND_OF.filter((kind) => kind[3].test(what)).map(([id]) => id);
  return found.length ? found : [OTHER[0]];
};

const countOf = (area, id) => area.places.reduce((n, place) => n + place.on.filter(([, , what]) => kindsOf(what).includes(id)).length, 0);

/** An area with only the nights that are on between two dates. */
export const nightsWithin = (area, { date, through }) => ({
  ...area,
  places: area.places.map((place) => ({ ...place, on: place.on.filter(([, , , from, until]) => !(from > through || until < date)) })),
});

/** The kinds an area has: [id, chip]. */
export const kindsIn = (area) => [...KIND_OF, OTHER].filter(([id]) => countOf(area, id) > 0).map(([id, chip]) => [id, chip]);

/** "19:30" as "7:30 PM", "12:00" as "Noon", "00:00" as "Midnight". */
export const hourText = (at) => {
  const [hour, minute] = at.split(':').map(Number);
  if (hour === 12 && !minute) return 'Noon';
  if (!hour && !minute) return 'Midnight';
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, '0')}` : ''} ${hour < 12 ? 'AM' : 'PM'}`;
};

/** "in Bethlehem", "on the Upper East Side". */
export const inTown = (town) => {
  if (/^(Upper|Lower) .+ Side$/.test(town)) return `on the ${town}`;
  return /^(East Village|West Village|Financial District|Garment District)$/.test(town) ? `in the ${town}` : `in ${town}`;
};

/** A place's town and state, "Bethlehem, PA". A town in its area's own state is listed without it. */
export const townOf = (area, place) => (/, [A-Z]{2}$/.test(place.t) ? place.t : `${place.t}, ${area.state}`);

/** A place as the start form takes it: "The Copper Finch, Bethlehem, PA". */
export const whereOf = (area, place) => `${place.n}, ${townOf(area, place)}`;

export const sameSpot = (a) => (b) => a.n === b.n && a.t === b.t;

/**
 * The start form (StartPlan.js) with these places filled in, on the clock where they are. It goes
 * after a # because a crawler reads an address only up to there, and hundreds of filled-in forms are
 * one page to a search engine.
 */
export const startWith = (wheres, filled) => {
  const q = new URLSearchParams({ ...filled, zone: 'ET' });
  for (const where of wheres) q.append('where', where);
  return `/start#${q}`;
};

// "Trivia" as the name of a plan.
const PLAN_NAMES = { Trivia: 'Trivia night', Karaoke: 'Karaoke night', Bingo: 'Bingo night', 'Open mic': 'Open mic night' };

/** The start form filled in with one night. */
export const startHref = (area, place, [day, at, what]) => startWith([whereOf(area, place)], { plan: PLAN_NAMES[what] || what, on: day, at });

/** An area with the nights that owners have changed since the site was built (ownersNights.js). */
export const asOwnersSay = (area, owners) => (owners.size === 0 ? area : {
  ...area,
  places: area.places.map((place) => {
    const own = ownerOf(owners, place);
    if (!own) return place;
    const still = place.on.filter(([day, at]) => own.same.some((night) => night[0] === day && night[1] === at));
    return { ...place, on: [...still, ...own.nights] };
  }),
});

/** An area's nights, one list a day, in clock order. */
export const nightsByDay = (area) => DAYS.map(([id, name]) => ({
  id,
  name,
  nights: area.places
    .flatMap((place) => place.on.filter(([day]) => day === id).map((night) => ({ place, night })))
    .sort((a, b) => a.night[1].localeCompare(b.night[1]) || a.place.n.localeCompare(b.place.n)),
})).filter((day) => day.nights.length > 0);

const SEND = 'Pick a night and send your friends one link to plan it.';
const LEADS = { music: 'Trivia nights and live music', bingo: 'Trivia and bingo nights', karaoke: 'Trivia and karaoke nights' };

/** The title, description and heading of an area's page, or of the list of areas. */
export const headOf = (area) => {
  if (!area) {
    return {
      title: `${LEADS.music} near you | Flock`,
      description: `Weekly trivia, live music, bowling and skating from New York to Baltimore. ${SEND}`,
      heading: `${LEADS.music} near you`,
    };
  }
  const most = KIND_OF.map(([id, , word]) => ({ id, word, count: countOf(area, id) }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count);
  const words = most.slice(0, 4).map(({ word }) => word);
  const last = words.pop();
  const next = most.find(({ id }) => LEADS[id]);
  const lead = next ? LEADS[next.id] : 'Trivia nights';
  return {
    title: `${lead} in ${area.short || area.in || area.name} | Flock`,
    description: `Weekly ${words.length ? `${words.join(', ')} and ` : ''}${last} around ${area.towns}. ${SEND}`,
    heading: `${lead} in ${area.in || area.name}`,
  };
};
