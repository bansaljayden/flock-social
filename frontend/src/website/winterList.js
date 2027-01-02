// The words and links of /winter (Winter.js), from winter.json.
import DATA from './winter.json';
import { nightNow } from './tonightNow';
import { hourText, startWith, whereOf } from './tonightList';

const YEAR = 2027;
const LINK = 'Pick up to four and friends vote on one link.';
const DOT = String.fromCharCode(0xb7);
const NBSP = String.fromCharCode(0xa0);
const NB_HYPHEN = String.fromCharCode(0x2011);
const MONTHS = ['January', 'February', 'March'];

// What a list goes by among the others, what a plan of it is called, and its page's head.
const KINDS = {
  'christmas-lights': {
    pic: 'lights',
    many: 'shows',
    name: 'Christmas lights',
    plan: 'Christmas lights',
    heading: `Christmas lights still on in January ${YEAR}`,
    title: `Christmas lights still on in January ${YEAR}: PA, NJ, NY, MD | Flock`,
    description: (n) => `${n} Christmas light shows and displays open after New Year's Day ${YEAR}, with last nights, hours and prices. ${LINK}`,
  },
  'ice-rinks': {
    pic: 'rinks',
    many: 'rinks',
    name: 'Ice rinks',
    plan: 'Ice skating',
    heading: `Outdoor ice rinks open in winter ${YEAR}`,
    title: `Outdoor ice rinks open in ${YEAR}: PA, NJ, NY, CT and MD | Flock`,
    description: (n) => `${n} outdoor ice rinks open in January and February ${YEAR}, with last days, hours, ticket and skate prices. ${LINK}`,
  },
  'igloo-dining': {
    pic: 'igloos',
    many: 'places',
    name: 'Igloo dining',
    plan: 'Igloo dining',
    heading: `Igloo dining in winter ${YEAR}`,
    title: `Igloo dining in ${YEAR}: PA, NJ, NY, CT and MD | Flock`,
    description: (n) => `${n} restaurants, wineries and rooftops with igloos to book this winter, with prices, hours and how many fit in one. ${LINK}`,
  },
  'ice-festivals': {
    pic: 'ice',
    many: 'festivals',
    name: 'Ice festivals',
    plan: 'Ice festival',
    heading: `Ice festivals and winterfests ${YEAR}`,
    title: `Ice festivals & winterfests ${YEAR}: PA, NJ, NY, MD, CT, DE | Flock`,
    description: (n) => `${n} ice festivals and winterfests from January to March ${YEAR}: ice carving, fire shows, skating and sledding. ${LINK}`,
  },
  'restaurant-weeks': {
    pic: 'dining',
    many: 'weeks',
    name: 'Restaurant weeks',
    plan: 'Restaurant week',
    heading: `Restaurant weeks, winter ${YEAR}`,
    title: `Winter restaurant weeks ${YEAR}: PA, NJ, NY, MD and CT | Flock`,
    description: (n) => `${n} restaurant weeks from January to March ${YEAR}, from Philadelphia to Pittsburgh, with dates and menu prices. ${LINK}`,
  },
  'murder-mystery-dinners': {
    pic: 'mystery',
    many: 'shows',
    name: 'Murder mystery dinners',
    plan: 'Murder mystery dinner',
    heading: `Murder mystery dinners and shows ${YEAR}`,
    title: `Murder mystery dinners ${YEAR}: PA, NJ, NY, MD, CT and DE | Flock`,
    description: (n) => `${n} murder mystery dinners and shows from January to March ${YEAR}, with dates, hours, prices and what you get. ${LINK}`,
  },
  'laser-shows-and-stargazing': {
    pic: 'stars',
    many: 'shows and star nights',
    name: 'Laser shows and stargazing',
    plan: 'Night under the stars',
    heading: `Planetarium laser shows and stargazing ${YEAR}`,
    title: `Laser shows & stargazing nights ${YEAR}: PA, NJ, NY, CT, MD | Flock`,
    description: (n) => `${n} planetarium laser shows, star shows and telescope nights from January to March ${YEAR}, with hours and prices. ${LINK}`,
  },
  'shows-and-fairs': {
    pic: 'fairs',
    many: 'shows',
    name: 'Shows and fairs',
    plan: 'Show or fair',
    heading: `Shows and fairs, winter ${YEAR}`,
    title: `Winter shows ${YEAR}: Farm Show, flowers, cars, comics | Flock`,
    description: (n) => `${n} farm, flower, auto, train, boat and comic shows from January to March ${YEAR}, with dates and ticket prices. ${LINK}`,
  },
  'card-and-record-shows': {
    pic: 'cards',
    many: 'shows',
    name: 'Card and record shows',
    plan: 'Card or record show',
    heading: `Card and record shows, winter ${YEAR}`,
    title: `Card shows and record shows ${YEAR}: PA, NJ, NY, CT, MD | Flock`,
    description: (n) => `${n} trading card shows and vinyl record shows from January to March ${YEAR}, with their hours and entry prices. ${LINK}`,
  },
  'model-train-shows': {
    pic: 'trains',
    many: 'shows',
    name: 'Model train shows',
    plan: 'Model train show',
    heading: `Model train shows, winter ${YEAR}`,
    title: `Model train shows ${YEAR}: PA, NJ, NY and DE | Flock`,
    description: (n) => `${n} model train shows and railroad club open houses from January to March ${YEAR}, with hours and entry prices. ${LINK}`,
  },
  'reptile-shows': {
    pic: 'reptiles',
    many: 'shows',
    name: 'Reptile shows',
    plan: 'Reptile show',
    heading: `Reptile shows, winter ${YEAR}`,
    title: `Reptile shows and expos ${YEAR}: PA, NJ, NY and MD | Flock`,
    description: (n) => `${n} reptile shows and expos from January to March ${YEAR}, with their hours and what it costs to get in. ${LINK}`,
  },
  'bridal-shows': {
    pic: 'bridal',
    many: 'shows',
    name: 'Bridal shows',
    plan: 'Bridal show',
    heading: `Bridal shows and wedding expos ${YEAR}`,
    title: `Bridal shows & wedding expos ${YEAR}: PA, NJ, NY, MD, CT | Flock`,
    description: (n) => `${n} bridal shows and wedding expos from January to March ${YEAR}, most of them free, with hours and places. ${LINK}`,
  },
  'owl-prowls-and-moon-hikes': {
    pic: 'owls',
    many: 'evenings',
    name: 'Owl prowls and moon hikes',
    plan: 'Night walk',
    heading: `Owl prowls and moon hikes, winter ${YEAR}`,
    title: `Owl prowls, moon hikes, stargazing ${YEAR}: PA, NJ, NY, CT | Flock`,
    description: (n) => `${n} owl prowls, full moon hikes and stargazing nights from January to March ${YEAR}, with hours and prices. ${LINK}`,
  },
  'polar-plunges': {
    pic: 'plunges',
    many: 'plunges',
    name: 'Polar bear plunges',
    plan: 'Polar bear plunge',
    heading: `Polar bear plunges, winter ${YEAR}`,
    title: `Polar bear plunges ${YEAR}: PA, NJ, NY, CT, MD and DE | Flock`,
    description: (n) => `${n} polar bear plunges from New Year's Day to March ${YEAR}, with dates and what it costs to jump. ${LINK}`,
  },
  runs: {
    pic: 'runs',
    many: 'runs',
    name: 'Runs and 5Ks',
    plan: 'Winter run',
    heading: `Runs and 5Ks, winter ${YEAR}`,
    title: `Winter 5Ks and fun runs ${YEAR}: PA, NJ, NY, CT, MD | Flock`,
    description: (n) => `${n} 5Ks and fun runs from January to March ${YEAR}, Valentine's and St. Patrick's ones too, with hours and prices. ${LINK}`,
  },
  'mlk-day': {
    pic: 'mlk',
    many: 'events',
    name: 'MLK Day',
    plan: 'MLK Day',
    heading: `Martin Luther King Jr. Day ${YEAR}`,
    title: `MLK Day ${YEAR} events: PA, NJ, NY, MD, CT and DE | Flock`,
    description: (n) => `${n} concerts, celebrations and days of service for MLK Day, January 18, ${YEAR}, with hours and prices. ${LINK}`,
  },
  'groundhog-day': {
    pic: 'groundhogs',
    many: 'events',
    name: 'Groundhog Day',
    plan: 'Groundhog Day',
    heading: `Groundhog Day ${YEAR}`,
    title: `Groundhog Day ${YEAR} events in PA, NY, MD and CT | Flock`,
    description: (n) => `${n} Groundhog Day events for February 2, ${YEAR}: Punxsutawney and the smaller ones, with hours and prices. ${LINK}`,
  },
  'lunar-new-year': {
    pic: 'lunar',
    many: 'events',
    name: 'Lunar New Year',
    plan: 'Lunar New Year',
    heading: `Lunar New Year ${YEAR}`,
    title: `Lunar New Year ${YEAR} parades and festivals: PA, NJ, NY | Flock`,
    description: (n) => `${n} Lunar New Year parades, lion dances and festivals around February 6, ${YEAR}, with dates and hours. ${LINK}`,
  },
  'st-patricks-parades': {
    pic: 'parades',
    many: 'parades',
    name: "St. Patrick's parades",
    plan: "St. Patrick's parade",
    heading: `St. Patrick's Day parades ${YEAR}`,
    title: `St. Patrick's Day parades ${YEAR}: PA, NJ, NY, CT, MD | Flock`,
    description: (n) => `${n} St. Patrick's Day parades from March 6 to March 21, ${YEAR}, with dates, step-off times and routes. ${LINK}`,
  },
};

const countIn = (parts) => parts.reduce((n, part) => n + part.places.length, 0);
const saidHour = (at) => hourText(at).replace(/^[NM]/, (letter) => letter.toLowerCase()).replace(' ', NBSP);
const saidDay = (date) => `${MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)}${NBSP}${Number(date.slice(8))}`;

/** A show that comes back more often than this says its first and last date and leaves the rest to its page. */
export const MANY = 6;

/** "Feb 12", "Feb 12 to 14", "Jan 29 to Feb 7", each day of a show that comes back (x): "Jan 3, Feb 7", or
    of one that opened before the winter (since) its last day: "until Jan 3", in its own words where it names none (til).
    What is on every week says which days: "Every Fri to Mar 26". */
export const daysText = ({ d, e, x, since, til, every }) => {
  if (every) return every.replace(/ (to|from) (\w+) (\d+)$/, ` $1${NBSP}$2${NBSP}$3`);
  if (til) return til.replace(/ /g, NBSP).replace('-', NB_HYPHEN);
  if (since) return `until${NBSP}${saidDay(e)}`;
  if (x && x.length <= MANY) return x.map(saidDay).join(', ');
  if (d === e) return saidDay(d);
  return `${saidDay(d)} to${NBSP}${d.slice(0, 7) === e.slice(0, 7) ? Number(e.slice(8)) : saidDay(e)}`;
};

/** The lists, each with its parts. A pick carries its list with it, which names the plan, and the page we have of it.
    A show that stands on a second list has its page's list there (`in`). */
export const LISTS = DATA.lists.map(({ id, parts }) => ({
  id, ...KINDS[id], parts: parts.map((part) => ({ ...part, places: part.places.map((place) => ({ ...place, k: id, page: place.s && `/winter/${place.in || id}/${place.s}` })) })),
}));

/** The lists of places that are open for weeks, so they have their hours by the week and stand under no month. */
export const BY_THE_WEEK = new Set(['ice-rinks', 'igloo-dining']);

// On for more than a week, so there is time for it: it goes under what is soon over.
const isLong = ({ d, e, since }) => Number(Boolean(since) || Date.parse(e) - Date.parse(d) > 7 * 864e5);

/** Everything else on the lists, by the month it starts in. */
export const byMonth = () => {
  const all = LISTS.flatMap(({ parts }) => parts.flatMap(({ places }) => places)).filter((place) => !place.in && !BY_THE_WEEK.has(place.k));
  return MONTHS.map((title, i) => ({
    id: title.toLowerCase(),
    title,
    places: all.filter(({ d }) => Number(d.slice(5, 7)) === i + 1).sort((a, b) => isLong(a) - isLong(b) || a.d.localeCompare(b.d) || a.e.localeCompare(b.e) || a.n.localeCompare(b.n)),
  })).filter(({ places }) => places.length > 0);
};

/** Without what was over before that date. */
export const stillAhead = (parts, date) => parts
  .map((part) => ({ ...part, places: part.places.filter(({ e }) => e >= date) }))
  .filter(({ places }) => places.length > 0);

/** The lists as links, each with how many it holds. */
export const listLinks = () => LISTS.map(({ id, pic, many, name, parts }) => {
  const places = parts.flatMap((part) => part.places);
  // These and most of the light shows are open already.
  const days = id === 'christmas-lights' || BY_THE_WEEK.has(id) ? `until ${saidDay(places.filter(({ til }) => !til).map(({ e }) => e).sort().pop())}` : `from ${saidDay(places.map(({ d }) => d).sort()[0])}`;
  return { id, name, pic: `/art/winter/${pic}.webp`, towns: `${countIn(parts)} ${many} ${days}` };
});

/** The title, description and heading of a list's page, or of the page of all of them. */
export const winterHead = (list) => {
  if (list) return { title: list.title, description: list.description(countIn(list.parts)), heading: list.heading };
  return {
    title: `Winter ${YEAR} festivals, shows and restaurant weeks | Flock`,
    description: `Ice festivals, restaurant weeks, the Farm Show, flower and auto shows and polar plunges, January to March ${YEAR}. ${LINK}`,
    heading: `Winter ${YEAR} festivals and shows`,
  };
};

/** Whether a row's words name its hour themselves: "Shows at 7 and 8 PM". */
const namesHour = (words, hour) => new RegExp(`\\b${hour.replace(/\s/, '( and [\\d:]+)* ')}\\b`).test(words);
/** What a row says: its town, what it is, and what somebody has to know before they set out. */
export const winterWords = ({ t, w, d, e, x, h, r, o, k }) => [
  `${t.slice(0, -', PA'.length)} ${DOT} ${w}`,
  // Something of several days keeps other hours on the others.
  h && (x || d === e) && !namesHour(w, saidHour(h)) && `${{ 'polar-plunges': 'in at', runs: 'at' }[k] || 'from'} ${saidHour(h)}`,
  r && 'sign up first',
  o && `${o} and over`,
].filter(Boolean).join(', ');

// The day to plan for: a thing's last Saturday, or its last day when it has none ahead. Many
// restaurants leave the set menu off on a Saturday, so a restaurant week gets its last Thursday. A
// show that comes back gets its next day, and what is open for weeks the next of the days named for it (y).
const dayFor = ({ d, e, x, y, k }) => {
  if (x || y) return (x || Object.keys(y)).find((date) => date >= nightNow().date) || e;
  const day = new Date(`${e}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + (k === 'restaurant-weeks' ? 3 : 1)) % 7));
  const date = day.toISOString().slice(0, 10);
  return date >= d && date >= nightNow().date ? date : e;
};

// A one-day thing starts at its hour, and people meet for a plunge an hour before the water.
const meetAt = ({ d, e, x, h, k }) => {
  if (d !== e || !h || k !== 'polar-plunges') return (x || d === e) && h;
  const [hours, minutes] = h.split(':');
  return `${String(Number(hours) - 1).padStart(2, '0')}:${minutes < '30' ? '00' : '30'}`;
};

// The start form reads an hour before 4 AM as the end of the night before, so that night is the day it is given.
const nightFor = (date, at) => {
  if (at >= '04:00') return date;
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
};

/** The start form with these places filled in. A thing of several days gets
 *  the early afternoon, or dinner time at a restaurant. */
export const winterHref = (places) => {
  const kinds = new Set(places.map(({ k }) => k));
  const [only] = kinds;
  const [first] = [...places].sort((a, b) => dayFor(a).localeCompare(dayFor(b)));
  // y has the hour for each of its days, and m the hour to meet for something of several days, or with no hour posted yet.
  const at = first.y?.[dayFor(first)] || meetAt(first) || first.m || (first.k === 'restaurant-weeks' ? '19:00' : '13:00');
  return startWith(places.map((place) => whereOf(null, place)), {
    // A plan at a place is named for what people do there.
    plan: places.length === 1 && !BY_THE_WEEK.has(only) ? first.n : (kinds.size === 1 && KINDS[only]?.plan) || 'Winter day out',
    on: nightFor(dayFor(first), at),
    at,
    // When a single plunge itself is: a plan made in its last half hour is for it, not for the hour after.
    ...(places.length === 1 && first.k === 'polar-plunges' && meetAt(first) && { by: first.h }),
  });
};
