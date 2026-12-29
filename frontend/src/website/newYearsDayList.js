// The words and links of /new-years-day (NewYearsDay.js), from newYearsDay.json.
import DATA from './newYearsDay.json';
import { NEW_YEARS_DAY, NEW_YEARS_EVE } from './tonightNow';
import { hourText, startWith, whereOf } from './tonightList';

const YEAR = NEW_YEARS_DAY.slice(0, 4);
const DAY = "New Year's Day";
const LINK = 'Pick up to four and friends vote on one link.';
const DOT = String.fromCharCode(0xb7);
const NBSP = String.fromCharCode(0xa0);

// What a list goes by among the others, what a plan of it is called, and its page's head.
const KINDS = {
  'first-day-hikes': {
    pic: 'hikes',
    many: 'hikes',
    name: 'First Day Hikes',
    plan: 'First Day Hike',
    heading: `First Day Hikes ${YEAR}`,
    title: `First Day Hikes ${YEAR}: PA, NJ, NY, MD, DE and CT | Flock`,
    description: (n) => `${n} hikes on January 1, ${YEAR}, in Pennsylvania, New Jersey, New York, Maryland, Delaware and Connecticut, with start times. Friends vote on one link.`,
  },
  'polar-plunges': {
    pic: 'plunges',
    many: 'plunges',
    name: 'Polar bear plunges',
    plan: 'Polar bear plunge',
    heading: `${DAY} ${YEAR} polar plunges`,
    title: `Polar bear plunges, ${DAY} ${YEAR}: PA, NJ, NY, MD | Flock`,
    description: (n) => `When ${n} polar bear plunges go in on January 1, ${YEAR}, from the Jersey Shore to Long Island and Pittsburgh. ${LINK}`,
  },
  'pork-and-sauerkraut': {
    pic: 'dinners',
    many: 'places',
    name: 'Pork and sauerkraut',
    plan: 'Pork and sauerkraut',
    heading: `Pork and sauerkraut on ${DAY} ${YEAR}`,
    title: `Pork and sauerkraut dinners, ${DAY} ${YEAR}, PA | Flock`,
    description: (n) => `${n} fire companies, churches and restaurants with pork and sauerkraut on January 1, ${YEAR}, and their hours. ${LINK}`,
  },
  brunch: {
    pic: 'brunch',
    many: 'places',
    name: 'Brunch and dinner',
    plan: `${DAY} brunch`,
    heading: `${DAY} ${YEAR} brunch and dinner`,
    title: `${DAY} ${YEAR} brunch in Philadelphia and Baltimore | Flock`,
    description: (n) => `${n} restaurants open for brunch or dinner on January 1, ${YEAR}, from Pittsburgh to the Delaware beaches, with hours. ${LINK}`,
  },
  runs: {
    pic: 'runs',
    many: 'runs',
    name: 'Runs and 5Ks',
    plan: `${DAY} run`,
    heading: `${DAY} ${YEAR} runs`,
    title: `${DAY} ${YEAR} runs and 5Ks in PA, NJ, MD and CT | Flock`,
    description: (n) => `${n} runs and walks on January 1, ${YEAR}, with start times and prices. ${LINK}`,
  },
};

/** Where the states that keep a list of their parks' hikes keep it. They add to it until the day. */
export const STATE_LISTS = [
  { id: 'pa', name: 'Pennsylvania', href: 'https://events.dcnr.pa.gov/first-day-hikes' },
  { id: 'nj', name: 'New Jersey', href: 'https://dep.nj.gov/parksandforests/first-day-hikes/' },
  { id: 'md', name: 'Maryland', href: 'https://dnr.maryland.gov/publiclands/Pages/firstdayhikes.aspx' },
  { id: 'ny', name: 'New York', href: 'https://parks.ny.gov/events/first-day-hikes' },
];

export const MORE = 'more';
const countIn = (parts) => parts.reduce((n, part) => n + part.places.length, 0);
// A pick carries its list with it, which names the plan.
const ofKind = (k, parts) => parts.map((part) => ({ ...part, places: part.places.map((place) => ({ ...place, k })) }));
const saidHour = (at) => hourText(at).replace(/^[NM]/, (letter) => letter.toLowerCase()).replace(' ', NBSP);

/** The lists, each with its parts, and what else is on that day. */
export const LISTS = DATA.lists.map(({ id, parts }) => ({ id, ...KINDS[id], parts: ofKind(id, parts) }));
export const ELSE = ofKind(MORE, DATA.more);

/** The lists as links, each with how many it holds and when the first begins. */
export const listLinks = () => LISTS.map(({ id, pic, many, name, parts }) => {
  const first = parts.flatMap(({ places }) => places.map(({ at }) => at)).sort()[0];
  return { id, name, pic: `/art/day/${pic}.webp`, towns: `${countIn(parts)} ${many}, the first at ${saidHour(first)}` };
});

/** The title, description and heading of a list's page, or of the page of all of them. */
export const dayHead = (list) => {
  if (list) return { title: list.title, description: list.description(countIn(list.parts)), heading: list.heading };
  return {
    title: `${DAY} ${YEAR} near you: hikes, plunges and brunch | Flock`,
    description: `Hikes, polar bear plunges, brunch, runs, parades and concerts on January 1, ${YEAR}, with start times. ${LINK}`,
    heading: `${DAY} ${YEAR} near you`,
  };
};

/** What a row says: its town, what it is, and what somebody has to know before they set out. */
export const dayWords = ({ t, w, g, to, r, o }) => [
  `${t.slice(0, -', PA'.length)} ${DOT} ${w}`,
  g && `sign-in from ${saidHour(g)}`,
  to && `until ${saidHour(to)}`,
  r && 'sign up first',
  o && `${o} and over`,
].filter(Boolean).join(', ');

// Sign-in can open hours before a swim: people meet an hour ahead of it, or when sign-in opens if that is later.
const meetAt = ({ at, g }) => {
  const [hours, minutes] = at.split(':');
  const ahead = `${String(Number(hours) - 1).padStart(2, '0')}:${minutes < '30' ? '00' : '30'}`;
  return g && (g > ahead ? g : ahead);
};

/** The start form with these places filled in. `by` is when a single swim itself starts. */
export const dayHref = (places) => {
  const kinds = new Set(places.map(({ k }) => k));
  const [only] = kinds;
  const at = places.map((place) => meetAt(place) || place.at).sort()[0];
  return startWith(places.map((place) => whereOf(null, place)), {
    plan: (kinds.size === 1 && KINDS[only]?.plan) || DAY,
    // The small hours end the day they are picked with (lib/planTime.js).
    on: at < '04:00' ? NEW_YEARS_EVE : NEW_YEARS_DAY,
    at,
    ...(places.length === 1 && places[0].g && { by: places[0].at }),
  });
};
