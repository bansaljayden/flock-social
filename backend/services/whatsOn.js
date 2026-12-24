// What is on near somebody, for Birdie's whats_on (routes/ai.js): a few nights of the kind and on the
// day they asked for, or what comes closest to it, with a note that says so.
const { nightsAround } = require('./nightsNear');
const { isHoliday, listedNightsAt, listedPlace } = require('./listedNights');
const { eventDay } = require('../utils/venueEventDate');
const { venueEventIsOver21 } = require('../utils/over21');
const { DEFAULT_VENUE_TIMEZONE, civilTime, instantForWallClock, validTimeZone, zoneOffsetMinutes } = require('../utils/venueZone');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MOST = 12;
const MOST_OF_A_KIND = 4;
const CLOSEST = 4;
// What began longer ago than this is no use to somebody who still has to get there.
const BEGAN_MS = 1.5 * HOUR_MS;

// As flockcorp.com/tonight names them (frontend/src/website/tonightList.js).
const KINDS = [
  ['trivia', /trivia|quiz|game show/i],
  ['live music', /live music|jazz|piano|vinyl|^dj night/i],
  ['karaoke', /karaoke/i],
  ['open mic', /open mic|\bjam\b/i],
  ['bingo', /bingo/i],
  ['bowling', /bowl/i],
  ['skating', /skat/i],
  ['group runs', /\bruns?\b/i],
  ['games', /\bgames?\b(?! show)|pinball|laser tag|arcade|\bchess\b|mahjong|table tennis/i],
  ['climbing', /climb|\bjump\b/i],
  ['dancing', /danc|salsa/i],
];
const kindOf = (title) => (KINDS.find(([, named]) => named.test(title)) || ['other'])[0];

// For somebody under 18, or of an age nobody knows, the nights search_venues would let through (isBarVenue
// in routes/ai.js): something for all ages or a place that is no bar by its name, before 10 PM.
const ALL_AGES = /\b(?:bowling|skat(?:e|ing)|climbing|jump|laser tag|go-karts|arcade|pinball|tubing|rides|(?:contra|country|square) danc\w*|family|kids|teen|student|fireworks|magic show)\b/i;
const ALL_AGES_PLACE = new RegExp(`\\b(?:${[
  'games', 'gaming', 'game (?:shop|vault|cafe)', 'strategist', 'coffee(?:house)?', 'roasters', 'library', 'church', 'center',
  'restaurant', 'grille?', 'kitchen', 'pizza', 'pizzeria', 'diner', 'bistro', 'trattoria', 'steakhouse', 'chophouse', 'deli', 'bakery',
  'market', 'burgers?', 'bareburger', 'wild wings', 'taco', 'seafood', 'chowder',
].join('|')})\\b`, 'i');
const FOR_ADULTS = /\badults?\b|\bcollege\b|\b(?:18|19|21)\b/i;
const BAR_NAME = /\b(?:bars?|barcade|pubs?|taverns?|tap|tap ?rooms?|taphouse|ales?|alehouse|brew\w*|beers?|bier\w*|wines?|winery|vineyards?|distill\w*|spirits|saloon|cider\w*|lounge|cocktails?|night ?club|hops|whiskey|cantina|drafts?|barrel\w*|cellars?)\b/i;
const forAllAges = ({ name }, { title, starts_at: at = '' }) => (
  (ALL_AGES.test(title) || (ALL_AGES_PLACE.test(name) && kindOf(title) !== 'group runs'))
  && !FOR_ADULTS.test(title) && !BAR_NAME.test(name) && at >= '05:00' && at < '22:00'
);

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const dayPlus = (day, n) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);
const weekdayOf = (day) => new Date(day).getUTCDay();

/** The first and last day of "tonight", "this weekend", "friday" or "2027-01-08", or null for anything else. */
function daysOf(asked, today) {
  const text = String(asked || '').trim().toLowerCase()
    .replace(/^(?:this|on|the)\s+/, '').replace(/\s+(?:night|evening|afternoon|morning)$/, '');
  if (!text || text === 'week') return [today, dayPlus(today, 6)];
  if (/^(?:tonight|today|now|night|evening|afternoon)$/.test(text)) return [today, today];
  if (text === 'tomorrow') return [dayPlus(today, 1), dayPlus(today, 1)];
  if (text === 'weekend') {
    const sunday = dayPlus(today, (7 - weekdayOf(today)) % 7);
    const friday = dayPlus(sunday, -2);
    return [friday > today ? friday : today, sunday];
  }
  const weekday = WEEKDAYS.indexOf(text);
  const day = weekday >= 0 ? dayPlus(today, (weekday - weekdayOf(today) + 7) % 7) : eventDay(text);
  return day && day >= today ? [day, day] : null;
}

/** "40.63,-75.37" as { lat, lng }, or null. */
function spotOf(location) {
  const [lat, lng, more] = typeof location === 'string' ? location.split(',').map((n) => (n.trim() ? Number(n) : NaN)) : [];
  return more === undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

const wordsOf = (text) => (typeof text === 'string' ? text : '').toLowerCase()
  .replace(/['‘’]/g, '').replace(/\bnye\b/g, 'new years eve').match(/[a-z0-9]+/g) || [];
/** Which nights are of the kind they asked for: one of the kinds by its name, or the nights with those words. */
function askedFor(kind, nights) {
  const text = typeof kind === 'string' ? kind.trim().toLowerCase().replace(/\bquiz(?:zo)?\b/, 'trivia').replace(/\s+nights?$/, '') : '';
  if (!text) return () => true;
  const words = wordsOf(text).map((w) => w.replace(/s$/, ''));
  const said = (n) => words.every((w) => wordsOf(n.e.title).some((x) => x.startsWith(w)));
  const isKind = KINDS.some(([name]) => name === text);
  if (!isKind && words.length > 0 && nights.some(said)) return said;
  const [, named] = KINDS.find(([name, re]) => name === text || re.test(text)) || [];
  return (n) => Boolean(named) && named.test(n.e.title);
}

const hourOf = ({ e }) => e.starts_at || '99:99';
const byDay = (a, b) => a.e.event_date.localeCompare(b.e.event_date) || hourOf(a).localeCompare(hourOf(b)) || a.place.metres - b.place.metres;
const byDistance = (a, b) => a.place.metres - b.place.metres || byDay(a, b);

/** The nearest, no more than four of a kind while something else is on. With onePerPlace, each place's soonest. */
function pick(nights, { several, onePerPlace = several }) {
  const places = new Set();
  const list = onePerPlace ? [...nights].sort(byDay).filter(({ place }) => !places.has(place.id) && places.add(place.id)) : [...nights];
  list.sort(byDistance);
  const count = {};
  const mixed = list.filter(({ kind }) => { count[kind] = (count[kind] || 0) + 1; return count[kind] <= MOST_OF_A_KIND; });
  const most = [...mixed, ...list.filter((n) => !mixed.includes(n))].slice(0, MOST);
  return most.sort(several ? byDay : byDistance);
}

// An hour before 4 AM belongs to the night it ends.
function startOf(e, zone, now) {
  if (!e.starts_at) return null;
  const [hour, minute] = e.starts_at.split(':').map(Number);
  const [year, month, day] = dayPlus(e.event_date, hour < 4 ? 1 : 0).split('-').map(Number);
  return instantForWallClock({ year, month, day, hour, minute }, zone, now.getTime());
}
const two = (n) => String(n).padStart(2, '0');
/** An instant as "2027-01-07T19:30-05:00". */
function withOffset(ms, zone) {
  const minutes = zoneOffsetMinutes(ms, zone);
  const off = Math.abs(minutes);
  return `${new Date(ms + minutes * 60000).toISOString().slice(0, 16)}${minutes < 0 ? '-' : '+'}${two(Math.floor(off / 60))}:${two(off % 60)}`;
}
function dayName(day, today, at) {
  const ahead = Math.round((Date.parse(day) - Date.parse(today)) / DAY_MS);
  if (ahead === 0) return at && at >= '04:00' && at < '17:00' ? 'today' : 'tonight';
  if (ahead === 1) return 'tomorrow';
  return new Date(day).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC', ...(ahead < 7 ? {} : { month: 'long', day: 'numeric' }) });
}

const NO_SPOT = 'This person has not shared a location and named no town. Ask them which town, once.';
const NOT_A_SPOT = 'Give location as the latitude and longitude of the town they named, like "40.6259,-75.3705".';
const NO_DAY = 'That is not a day from today on. Give day as tonight, tomorrow, weekend, a weekday or a date like 2027-01-08.';
const HOLIDAY = 'Most places skip their weekly nights that day, a holiday.';
const NOTHING = 'Nothing that fits what they asked is listed near there.';
const CLOSEST_ONES = 'These come closest: the next nights of that kind, then what else is on that day.';
const SEARCH_INSTEAD = 'Look for a place with search_venues.';

/**
 * `near` is where the person is, { lat, lng }; `location` ("lat,lng"), `kind`, `day` and `place` (a name)
 * are what the model asked for. `young` is somebody treated as under 18, `over21` somebody known to be 21.
 * { nights, note? } or { error }.
 */
async function whatsOn({ near = null, location, kind, day, place: named, young = true, over21 = false, viewerId = null, zone = null, now = new Date() }) {
  const at = location ? spotOf(location) : near;
  if (!at) return { error: location ? NOT_A_SPOT : NO_SPOT };
  const asker = validTimeZone(zone) || DEFAULT_VENUE_TIMEZONE;
  const { year, month, day: date } = civilTime(now.getTime() - 4 * HOUR_MS, asker);
  const today = `${year}-${two(month)}-${two(date)}`;
  const days = daysOf(day, today);
  if (!days) return { error: NO_DAY };
  const [from, to] = days;
  const several = from !== to;

  // As of noon on the first day, so that a weekly night gives its next date from then on.
  const around = (await nightsAround(at, { viewerId, now: new Date(`${from}T17:00:00Z`) })).flatMap(({ place, e }) => {
    if (!over21 && venueEventIsOver21(e)) return [];
    const placeZone = listedPlace(place.id) ? DEFAULT_VENUE_TIMEZONE : asker;
    const start = startOf(e, placeZone, now);
    if (start !== null && now.getTime() - start > BEGAN_MS) return [];
    return [{ place, e, start, zone: placeZone, kind: kindOf(e.title) }];
  });
  const suited = young ? around.filter(({ place, e }) => forAllAges(place, e)) : around;
  const ofKind = askedFor(kind, suited);
  const placeWords = wordsOf(named);
  const isAsked = (n) => ofKind(n) && placeWords.every((w) => wordsOf(n.place.name).includes(w));
  const then = suited.filter(({ e }) => e.event_date <= to);

  let nights = pick(then.filter(isAsked), { several, onePerPlace: several && placeWords.length === 0 });
  const note = [];
  if (nights.length === 0) {
    const next = suited.filter((n) => isAsked(n) && n.e.event_date <= dayPlus(from, 7)).sort(byDay);
    nights = [...next.slice(0, CLOSEST), ...pick(then, { several }).slice(0, CLOSEST)];
    note.push(...(!several && isHoliday(from) ? [HOLIDAY] : []), NOTHING, nights.length > 0 ? CLOSEST_ONES : SEARCH_INSTEAD);
  }

  return {
    nights: nights.map(({ place, e, start, zone: placeZone, kind: k }) => ({
      place_id: place.id,
      name: place.name,
      ...(place.town ? { town: place.town } : {}),
      what: e.title,
      ...(k === 'other' ? {} : { kind: k }),
      date: e.event_date,
      day: dayName(e.event_date, today, e.starts_at),
      time: e.event_time,
      ...(start === null ? {} : { starts: withOffset(start, placeZone) }),
      ...(e.repeats_weekly ? { weekly: true } : {}),
      ...(start !== null && start <= now.getTime() ? { started: true } : {}),
    })),
    ...(note.length > 0 ? { note: note.join(' ') } : {}),
  };
}

/** What a listed place has on, in the words an answer can use for it. */
const wordsForNights = (placeId, now = new Date()) => listedNightsAt(placeId, now).map(({ title }) => `${title}, ${kindOf(title)} night`);

module.exports = { whatsOn, wordsForNights, KINDS, kindOf };
