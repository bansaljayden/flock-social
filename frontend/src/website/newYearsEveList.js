// The words and links of /new-years-eve (NewYearsEve.js, NewYearsEveDrops.js, NewYearsEveDrop.js,
// NewYearsEveKids.js).
import { NEW_YEARS_EVE } from './tonightNow';
import { ownerOf } from './ownersNights';
import { hourText, inTown, sameSpot, startWith, whereOf } from './tonightList';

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
const NBSP = String.fromCharCode(0xa0);
// Midnight is the end of the night.
const inTheNight = (at) => (at < '06:00' ? `24${at}` : at);
const byHour = (a, b) => inTheNight(a).localeCompare(inTheNight(b));

/** An area with the parties that owners have changed since the site was built (ownersNights.js). */
export const asOwnersSay = (area, owners) => {
  if (owners.size === 0) return area;
  const stands = (place) => ownerOf(owners, place).same.some(([day, at]) => day === NEW_YEARS_EVE && at === place.at);
  const owned = area.places.filter((place) => ownerOf(owners, place));
  const changed = owned.filter((place, i) => owned.findIndex(sameSpot(place)) === i).flatMap((place) => ownerOf(owners, place).nights
    .filter(([, , , , until]) => until === NEW_YEARS_EVE)
    .map(([, at, w]) => ({ n: place.n, t: place.t, u: place.u, k: place.k, w, at })));
  return { ...area, places: [...area.places.filter((place) => !ownerOf(owners, place) || stands(place)), ...changed] };
};

/** Whether a place is over by `hour` (tonightNow.js), like a noon party at 3 PM: `e` is when. */
export const isOver = (place, hour) => place.e <= hour;

/** Whether nobody can get in any more. A list says so where the price stands, and offers no plan for it. */
export const isFull = (place) => place.p === 'Sold out';

/** Groups of places less what is over by `hour`. */
export const stillOn = (groups, hour = '') => groups
  .map((group) => ({ ...group, places: group.places.filter((place) => !isOver(place, hour)) }))
  .filter((group) => group.places.length > 0);

/** An area's places by kind, each kind in clock order. */
export const groupsOf = (area, hour) => stillOn(KINDS.map(([id, title]) => ({
  id,
  title,
  places: area.places
    .filter((place) => place.k === id)
    .sort((a, b) => byHour(a.at, b.at) || a.n.localeCompare(b.n)),
})), hour);

// What holds for the whole party stands after its town: "Tasting menu in Princeton, two seatings".
const HOUR = '(noon|\\d\\d?(:\\d\\d)?( [AP]M)?)';
const ASIDE = new RegExp([
  `^${HOUR}((,| to| and| or) ${HOUR})*$`,
  '^(ages|until|over by|ending with|free (in|by)|(cover|shows|VIP) from|open (to|until|bar (if|until|tickets))|last seating|seatings at|each with|for midnight|more shows|come early|wear|bring|dress in|a new hour|the last year|the run itself|midnight German|\\$\\d+ minimum)\\b',
  '^((two|three|four) (shows|seatings|sessions|slots)|late seatings|no cover|BYOB|shoes included|standing room|rain or shine|pajamas encouraged|a la carte)$',
].join('|'), 'i');
// "Bowling parties at 1, 3:30, 6:30 and 9:30" ends in hours of its own.
const AT_HOURS = / at \d[\d:]*(, \d[\d:]*)+ (and|or) \d[\d:]*$/;

/** The words of a row with its town in them. */
export const withTown = (words, town) => {
  const parts = words.split(', ');
  let n = parts.length;
  while (n > 1 && ASIDE.test(parts[n - 1]) && !AT_HOURS.test(words)) n -= 1;
  return [`${parts.slice(0, n).join(', ')} ${inTown(town)}`, ...parts.slice(n)].join(', ');
};

/** What a row says: what is on, in which town, until when and for whom, as far as the place itself says so. */
export const wordsFor = (place, town = '') => [
  town ? withTown(place.w, town) : place.w,
  place.to && `until ${hourText(place.to).replace(/^[NM]/, (first) => first.toLowerCase()).replace(' ', NBSP)}`,
  place.a,
  place.o && `${place.o} and over`,
].filter(Boolean).join(', ');

const inMinutes = (at) => at.split(':').reduce((hours, minutes) => hours * 60 + Number(minutes), 0);
const asClock = (minutes) => [Math.floor(minutes / 60) % 24, minutes % 60].map((n) => String(n).padStart(2, '0')).join(':');

// When people meet for a place: when it starts, or an hour before the thing falls where the street
// opens long before that, and half an hour before one that is all there is.
const LONG = 150;
// One event with a start, and what drops is part of it.
const FROM_THE_START = new Set(['Adventure Park USA', 'Buck Motorsports Park', 'Moon Tavern', 'Stateside Live', 'The Iron Masquerade', 'The Kartrite', 'Valley Tavern Chicken Drop']);
const meetAt = ({ n, at, falls = at === '00:00' ? at : undefined }) => {
  if (!falls || FROM_THE_START.has(n)) return at;
  const moment = inMinutes(falls) + (falls < '06:00' ? 24 * 60 : 0);
  if (at === falls) return asClock(moment - 30);
  // Doors a few minutes before midnight are the show itself.
  if (at >= '06:00' && moment - inMinutes(at) < 10) return asClock(Math.round((moment - 30) / 30) * 30);
  return moment - inMinutes(at) > LONG ? asClock(Math.round((moment - 60) / 30) * 30) : at;
};

/** The hour a plan with these places starts at: the one most of them share, or else the first, and the evening before the afternoon. */
export const planHour = (places) => {
  const hours = places.map(meetAt).sort(byHour);
  const evening = hours.filter((at) => inTheNight(at) >= '16:00');
  const among = evening.length > 0 ? evening : hours;
  const sharing = (at) => among.filter((other) => other === at).length;
  return among.reduce((best, at) => (sharing(at) > sharing(best) ? at : best));
};

/**
 * Whether a plan from a place's own page could only be for its end. Once the thing has fallen, or a
 * party that prints no hour for it has started, the start form (website/StartPlan.js) sets a plan
 * for the next hour: friends get half an hour of what is left, or no plan is asked for.
 */
export const tooLateToPlan = ({ e, falls = '', at }, hour) => Boolean(e && hour
  && (falls ? falls >= '06:00' && falls <= hour : at <= hour)
  && (Number(hour.slice(0, 2)) + 1) * 60 + 30 > inMinutes(e));

/** When a party that prints no hour for the thing itself ends, where its last hour is that and is still ahead. */
export const endsAt = ({ e, falls, hours }, hour) => {
  const [last] = hours.slice(-1);
  return !falls && last && last[0] === e && e > hour ? e : '';
};

/** The start form with these places filled in. `by` is when a single one falls before midnight. */
export const planHref = (places, area) => {
  const { falls = '' } = places.length === 1 ? places[0] : {};
  return startWith(places.map((place) => whereOf(area, place)), {
    plan: "New Year's Eve", on: NEW_YEARS_EVE, at: planHour(places), ...(falls >= '06:00' && { by: falls }),
  });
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
  const titled = `New Year's Eve ${YEAR} in ${area.short || area.in || area.name}: ${area.places.length}`;
  return {
    // A search result has room for about sixty letters.
    title: titled.length > 46 ? `${titled} events` : `${titled} things to do`,
    description: `New Year's Eve ${words} around ${area.towns}, with start times. ${LINK}`,
    heading: `New Year's Eve ${YEAR} in ${area.in || area.name}`,
  };
};

/** The lists of one thing in every area, as links beside the areas. */
export const EVERYWHERE = [
  { id: 'drops', name: 'Drops', towns: 'A giant strawberry, a 16-foot bologna and more' },
  { id: 'fireworks', name: 'Fireworks and drone shows', towns: 'The first at 5 PM, the last at ten past midnight' },
  { id: 'kids', name: "Noon Year's Eve for kids", towns: 'Countdowns at noon and before bedtime' },
];

const countIn = (groups) => groups.reduce((n, group) => n + group.places.length, 0);
const SHOWS = 'fireworks';
const STATES = [['PA', 'Pennsylvania'], ['NJ', 'New Jersey'], ['NY', 'New York'], ['CT', 'Connecticut'], ['DE', 'Delaware'], ['MD', 'Maryland']];

/** What is dropped or raised, from the parts of newYearsEveDrops.json. */
export const dropsIn = (parts) => parts.filter(({ id }) => id !== SHOWS);

/** The fireworks and drone shows by state, with the drops that have them too. */
export const showsIn = (parts) => {
  const shows = parts.flatMap(({ id, places }) => (id === SHOWS ? places : places.filter(({ w }) => /fireworks|drone/i.test(w))));
  return STATES.map(([state, title]) => ({
    id: title.toLowerCase().replace(' ', '-'),
    title,
    places: shows.filter(({ t }) => t.endsWith(`, ${state}`)).sort((a, b) => byHour(a.falls || a.at, b.falls || b.at)),
  }));
};

export const dropsHead = (groups) => ({
  title: `New Year's Eve ${YEAR} drops in Pennsylvania and nearby | Flock`,
  description: `A giant strawberry, a 16-foot bologna and ${countIn(groups) - 2} more things that drop on New Year's Eve, and when. ${LINK}`,
  heading: `New Year's Eve ${YEAR} drops`,
});

export const showsHead = (groups) => ({
  title: `New Year's Eve ${YEAR} fireworks near you, by state | Flock`,
  description: `Where ${countIn(groups)} fireworks and drone shows are on New Year's Eve, from Pittsburgh to Connecticut, and when. ${LINK}`,
  heading: `New Year's Eve ${YEAR} fireworks`,
});

/** The address of one drop's or show's own page (newYearsEveDropPages.json). */
export const pageOf = ({ list, id }) => `/new-years-eve/${list}/${id}`;

/** An hour as a sentence says it, with noon and midnight in small letters. */
export const saidHour = (at) => hourText(at).replace(/^[NM]/, (letter) => letter.toLowerCase());

/** What a drop's page calls the hour of the thing itself. */
export const fallsWord = ({ list, a, up, say }) => {
  if (say) return say;
  if (list === 'fireworks') return a.startsWith('drone') ? 'Drones' : 'Fireworks';
  return up ? 'Goes up' : 'Drops';
};

/** When a drop's day starts, which its row on a list of parties can put later. */
export const startOf = ({ first, at }) => first || at;

// The same thing a second time that night, and a smaller one before it for children.
const AGAIN = /^(Second|Third) (ball drop|fireworks)|(drops|crawls) again\b|^The same party again|^Afternoon session ends with a ball drop/;
const EARLY = /^(Baby|Early|First chip) .*drop/;
const joined = (words) => words.join(', ').replace(/, ([^,]+)$/, ' and $1');

/** The title, description and heading of one drop's or show's page. */
export const dropHead = (page) => {
  const { h, falls, spot, t, p, full, hours: all } = page;
  const at = startOf(page);
  const starts = `starts at ${saidHour(at)}`;
  const saidOf = (kind) => all.filter(([hour, what]) => hour !== falls && kind.test(what)).map(([hour]) => saidHour(hour));
  const [early] = saidOf(EARLY);
  const hours = falls ? [`${fallsWord(page).toLowerCase()} at ${joined([saidHour(falls), ...saidOf(AGAIN)])}`, early && `an early one at ${early}`, at !== falls && starts] : [starts];
  const [town, state] = t.split(', ');
  const named = h.endsWith(town) ? `${h}, ${state}` : `${h} in ${t}`;
  const whole = `${h} ${YEAR}: ${full ? "sold out for New Year's Eve" : `New Year's Eve ${falls ? 'at' : 'from'} ${saidHour(falls || at)}`}`;
  // A search result has room for about sixty letters, and the name comes first.
  const title = whole.length <= 62 ? whole : `${h}, New Year's Eve ${YEAR}`;
  return {
    title: title.length <= 52 ? `${title} | Flock` : title,
    description: full
      ? `${full} ${h} on New Year's Eve: ${hours.filter(Boolean).join(', ')}. See what else is near.`
      : [`${named} on New Year's Eve: ${hours.filter(Boolean).join(', ')}`, spot, p, 'See what else is near.'].filter(Boolean).join('. '),
    heading: h,
  };
};

const MORNING_AFTER = '2027-01-01';
const stamp = (at) => `${at < '06:00' ? MORNING_AFTER : NEW_YEARS_EVE}T${at}:00-05:00`;

/** One drop or show as schema.org's Event, or nothing where no street is known. */
export const eventOf = (page, origin) => {
  const { h, falls, hours, spot, t, p, u, by, official, list, id, v } = page;
  if (!spot) return null;
  const start = stamp(startOf(page));
  // The last hour on its program: the end of the party, or the drop itself.
  const end = [falls, ...hours.map(([hour]) => hour)].filter(Boolean).map(stamp).sort().pop();
  const full = isFull(page);
  const price = p && !full && (p === 'Free' ? 0 : Number((p.match(/\$(\d+(?:\.\d\d)?)/) || [])[1]));
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: h,
    description: dropHead(page).description,
    startDate: start,
    ...(end > start && { endDate: end }),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    image: [`${origin}/cards/${list}/${id}.jpg?v=${v}`],
    url: origin + pageOf(page),
    location: {
      '@type': 'Place',
      name: spot.split(',')[0],
      address: { '@type': 'PostalAddress', streetAddress: spot, addressLocality: t.replace(/, [A-Z]{2}$/, ''), addressRegion: t.slice(-2), addressCountry: 'US' },
    },
    ...(p && !full && { isAccessibleForFree: price === 0, offers: { '@type': 'Offer', price, priceCurrency: 'USD', url: u, availability: 'https://schema.org/InStock' } }),
    ...(full && { offers: { '@type': 'Offer', url: u, availability: 'https://schema.org/SoldOut' } }),
    ...(by && { organizer: [].concat(by).map((name) => ({ '@type': 'Organization', name, ...(official && { url: u }) })) }),
  };
};

export const kidsHead = (groups) => ({
  title: `Noon Year's Eve ${YEAR} near you, for kids | Flock`,
  description: `Noon ball drops, skates and early countdowns for kids on New Year's Eve in ${groups.length} areas, with hours and prices. ${LINK}`,
  heading: `Noon Year's Eve ${YEAR}, for kids`,
});
