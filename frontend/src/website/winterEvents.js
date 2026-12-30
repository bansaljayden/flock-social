// The words of the page of one thing on in winter (WinterEvent.js), from winterPages.json.
import { hourText } from './tonightList';
import { LISTS } from './winterList';

const MONTHS = ['January', 'February', 'March'];
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const saidHour = (at) => hourText(at).replace(/^[NM]/, (letter) => letter.toLowerCase());
const monthDay = (date) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8))}`;

/** Its own picture, or its list's. */
export const picOf = ({ list, pic }) => `/art/winter/big/${pic || LISTS.find(({ id }) => id === list).pic}.webp`;
export const pathOf = ({ list, id }) => `/winter/${list}/${id}`;
export const longDay = (date) => `${WEEK[new Date(`${date}T12:00:00Z`).getUTCDay()]}, ${monthDay(date)}`;

/** "February 12 to 21", "February 19 and 20", "January 29 to February 7", "February 6", and of a show that
    comes back on single days, weeks apart (x): "January 3, February 7 and March 7". */
export const datesText = ({ d, e, x, days }) => {
  if (d === e) return monthDay(d);
  if (x) return days.map(([date]) => monthDay(date)).join(', ').replace(/, ([^,]+)$/, ' and $1');
  return `${monthDay(d)} ${Date.parse(e) - Date.parse(d) === 864e5 ? 'and' : 'to'} ${d.slice(0, 7) === e.slice(0, 7) ? Number(e.slice(8)) : monthDay(e)}`;
};
export const whenText = (page) => `${page.d === page.e ? longDay(page.d) : datesText(page)}, 2027`;
const inShort = (text) => text.replace(/\b(Jan|Feb|Mar)[a-z]+/g, '$1');

/** The one moment of a plunge that names no closing hour, when everybody goes in. */
export const plungeAt = ({ list, days: [[, from, until]] }) => (list === 'polar-plunges' && !until && from) || '';
/**
 * Whether what is on one day alone is behind us at an hour of that day, '' until the day comes
 * (tonightNow.js): a plunge once people are in, anything else at the hour it closes. A closing hour
 * of midnight is the night's own, and no hour of the day is past it.
 */
export const passedBy = (page, hour) => {
  const [, from, until] = page.days[0];
  const moment = plungeAt(page);
  return page.days.length === 1 && Boolean(hour) && (moment ? moment <= hour : until > from && until <= hour);
};

/**
 * The hour one day alone closes, once a plan from its page could only be for that: it has opened,
 * it is still on, and the start form (website/StartPlan.js) sets a plan for the next hour, which
 * leaves friends less than half an hour of it.
 */
export const closesBy = (page, hour) => {
  const [, from, until] = page.days[0];
  if (page.days.length !== 1 || !hour || from > hour || hour >= until) return '';
  const left = Number(until.slice(0, 2)) * 60 + Number(until.slice(3)) - (Number(hour.slice(0, 2)) + 1) * 60;
  return left < 30 ? until : '';
};

/** A day's hours: "11 AM to 4 PM", "from 4 PM", "until 9 PM", or nothing. */
export const hoursText = ([, from, to]) => (from && to && `${saidHour(from)} to ${saidHour(to)}`)
  || (from && `from ${saidHour(from)}`) || (to && `until ${saidHour(to)}`) || '';
/** The hours of its one day, or of every day of a show that comes back when they are the same. */
export const openText = (page) => ((page.days.length === 1 || (page.x && new Set(page.days.map(hoursText)).size === 1)) && hoursText(page.days[0])) || '';

const partOf = ({ list, id }) => LISTS.find((one) => one.id === list).parts.find(({ places }) => places.some(({ s }) => s === id));
/** Its row on its list. */
export const rowOf = (page) => partOf(page).places.find(({ s }) => s === page.id);

const daysApart = (a, b) => Math.abs(Date.parse(a.d) - Date.parse(b.d));
/** The others of its kind in its part of the map, the five nearest to its date, soonest first. */
export const othersOf = (page) => partOf(page).places
  .filter(({ s }) => s !== page.id)
  .sort((a, b) => daysApart(a, page) - daysApart(b, page) || a.n.localeCompare(b.n))
  .slice(0, 5)
  .sort((a, b) => a.d.localeCompare(b.d) || a.n.localeCompare(b.n));

const TITLE = 80;
/** The title and description of its page: the name, the town where the name has none, and the dates. */
export const eventHead = (page) => {
  const { n, t, spot, more, list, wide } = page;
  const town = t.slice(0, -', PA'.length);
  const where = wide || n.includes(town) ? '' : ` in ${t}`;
  const dates = page.x ? inShort(datesText(page)) : datesText(page);
  const long = `${n} 2027${where}: ${dates}`;
  const start = page.days[0][1];
  const moment = { 'polar-plunges': 'plunge', runs: 'start' }[list];
  const at = openText(page) && start ? `, ${moment ? `${moment} at ${saidHour(start)}` : openText(page)}` : '';
  const facts = `${n}${where}: ${whenText(page)}${at}. ${spot}.`;
  // As much of what to know as a search result has room for.
  const said = more.reduce((text, line) => (text.length + line.length + 2 <= 200 ? `${text} ${line}.` : text), facts);
  return { title: `${long.length <= TITLE ? long : `${n}${where}, ${dates}`} | Flock`, description: said };
};

const stamp = (date, hour) => (hour ? `${date}T${hour}:00${date >= '2027-03-14' ? '-04:00' : '-05:00'}` : date);
/** One of them as schema.org's Event, or as one for each day of a show that comes back. */
export const eventOf = (page, origin) => {
  const { n, t, x, days, spot, p, u, by, official } = page;
  if (x) return days.map((day) => eventOf({ ...page, x: 0, days: [day] }, origin));
  const [first, last] = [days[0], days[days.length - 1]];
  const price = p && (p === 'Free' ? 0 : Number((p.match(/\$(\d+(?:\.\d\d)?)/) || [])[1]));
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: n,
    description: eventHead(page).description,
    startDate: stamp(first[0], first[1]),
    ...((days.length > 1 || last[2]) && { endDate: stamp(last[0], last[2]) }),
    eventStatus: 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    image: [origin + picOf(page)],
    url: origin + pathOf(page),
    location: {
      '@type': 'Place',
      name: spot.split(/[,;]/)[0],
      address: { '@type': 'PostalAddress', streetAddress: spot, addressLocality: t.slice(0, -', PA'.length), addressRegion: t.slice(-2), addressCountry: 'US' },
    },
    ...(p && { isAccessibleForFree: price === 0, offers: { '@type': 'Offer', price, priceCurrency: 'USD', url: u, availability: 'https://schema.org/InStock' } }),
    ...(by && { organizer: { '@type': 'Organization', name: by, ...(official && { url: u }) } }),
  };
};
