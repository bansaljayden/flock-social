// The weekly nights on flockcorp.com/tonight and what is on for one date, like New Year's Eve
// (flockcorp.com/new-years-eve), read off venues' own pages and their hosts' schedules
// (data/weeklyNights.json, data/listedDays.json). A place nobody runs on Flock shows them on its
// card, and a venue that joins starts with them as its own events.
const pool = require('../config/database');
const { isUpcoming, nextWeeklyDay } = require('../utils/venueEventDate');
const { venueEventIsOver21 } = require('../utils/over21');
const { upcomingEventsAt } = require('./upcomingVenueEvents');
const list = require('../data/weeklyNights.json');
const { days } = require('../data/listedDays.json');

const DAY_MS = 24 * 60 * 60 * 1000;
// Bars change their nights, so a list nobody has read again in this long is not shown.
const GOOD_FOR_DAYS = 120;
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const readOn = Date.parse(list.read);
const monday = readOn - ((new Date(readOn).getUTCDay() + 6) % 7) * DAY_MS;
// A night is [weekday, hour, name, first date, last date], and what is on once is [date, hour, name].
const isWeekly = ([on]) => WEEK.includes(on);
const nameOfDay = Object.fromEntries(days.map(({ date, name }) => [date, name]));
const AGE_LIMIT = /(?<!\d)21 ?(?:\+|(?:and|&) (?:over|up)\b)/i;
const byId = Object.fromEntries(list.places.map(([id, name, town, lat, lng, nights]) => [id, { id, name, town, lat, lng, nights }]));
for (const { date, places } of days) {
  for (const [id, name, town, lat, lng, on] of places) {
    if (!Object.hasOwn(byId, id)) byId[id] = { id, name, town, lat, lng, nights: [] };
    byId[id].nights = [...byId[id].nights, ...on.map(([at, title]) => [date, at, title])];
  }
}

const stillGood = (now) => now.getTime() < readOn + GOOD_FOR_DAYS * DAY_MS;
if (!stillGood(new Date())) console.warn(`[listed-nights] the list was read on ${list.read}, too long ago to show.`);

/** "19:30" as an owner would type it: "7:30 PM". */
const typed = (at) => {
  const [hour, minutes] = at.split(':').map(Number);
  return `${hour % 12 || 12}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''} ${hour < 12 ? 'AM' : 'PM'}`;
};
const nightId = (placeId, [on, at]) => `listed:${placeId}:${on}:${at}`;

const listedPlace = (placeId) => (Object.hasOwn(byId, placeId) ? byId[placeId] : null);
const listedPlaces = () => Object.values(byId);

// A plan started from one of those pages names the place "Corner Pub, Bethlehem, PA".
const spoken = (text) => text.trim().toLowerCase().replace(/, [a-z]{2}$/, '');
const idBySpoken = Object.fromEntries(listedPlaces().map(({ id, name, town }) => [spoken(`${name}, ${town}`), id]));
const listedIdFor = (text) => (Object.hasOwn(idBySpoken, spoken(text)) ? idBySpoken[spoken(text)] : null);
// On /things-to-do and /new-years-eve, in neither list above, and named so the word or contact check
// would refuse them.
const ALSO_LISTED = new Set(["mom's kitchen & bar, hell's kitchen", 'escape.exe, bethlehem', 'wang chen table tennis club, upper west side']);
/** Whether a plan names a place as our own pages write it. */
const isListedPlace = (text) => listedIdFor(text) !== null || ALSO_LISTED.has(spoken(text));
/** Whether most weekly nights are off that day ('YYYY-MM-DD'). */
const isHoliday = (day) => list.off.includes(day);
const isOver = (night, now) => Boolean(night[4]) && nextDay(night, now) > night[4];
const nightsAt = (placeId, now) => (listedPlace(placeId)?.nights || [])
  .filter((night) => (isWeekly(night) ? stillGood(now) && !isOver(night, now) : isUpcoming(night[0], now)));

const weekOn = (day) => iso(Date.parse(day) + 7 * DAY_MS);
// On a holiday (list.off) a weekly night is most likely not on.
const offHolidays = (day) => (isHoliday(day) ? offHolidays(weekOn(day)) : day);
// A night's next date, from the first one it gives or its weekday in the week the list was read.
function nextDay(night, now) {
  if (!isWeekly(night)) return night[0];
  const [weekday, , , from] = night;
  return offHolidays(nextWeeklyDay(from || iso(monday + WEEK.indexOf(weekday) * DAY_MS), now));
}
// The date after that one where it is not simply a week later, and null where there is none.
function dateAfter([, , , , last], day) {
  const next = offHolidays(weekOn(day));
  if (last && next > last) return { next_date: null };
  return next === weekOn(day) ? {} : { next_date: next };
}

function listedNightsAt(placeId, now = new Date()) {
  return nightsAt(placeId, now).map((night) => {
    const day = nextDay(night, now);
    return {
      id: nightId(placeId, night),
      title: night[2],
      event_date: day,
      event_time: typed(night[1]),
      starts_at: night[1],
      ...(isWeekly(night) ? { repeats_weekly: true, ...dateAfter(night, day) } : {}),
    };
  }).sort((a, b) => a.event_date.localeCompare(b.event_date) || a.starts_at.localeCompare(b.starts_at));
}

function listedNightNamed(id) {
  const place = typeof id === 'string' && id.startsWith('listed:') ? listedPlace(id.split(':')[1]) : null;
  const night = place && place.nights.find((n) => nightId(place.id, n) === id);
  return night ? `Listed night: ${night[2]}, ${DAY_NAMES[night[0]] || night[0]} ${typed(night[1])}, ${place.name}, ${place.town}` : null;
}

async function venuesRunHere(placeId = null) {
  const { rows } = await pool.query(
    `SELECT vp.google_place_id AS place_id, vp.business_name AS name, s.latitude AS lat, s.longitude AS lng
       FROM venue_profiles vp
       JOIN users u ON u.id = vp.user_id AND u.is_banned IS NOT TRUE
       LEFT JOIN venue_place_spots s ON s.google_place_id = vp.google_place_id
        AND s.located_at > NOW() - INTERVAL '30 days'
      WHERE vp.verified = true AND vp.google_place_id IS NOT NULL
        AND ($1::text IS NULL OR vp.google_place_id = $1)`,
    [placeId]
  );
  return rows;
}

/**
 * What the owners of listed places say now, for those pages, which hold what was read when the site
 * was last built. same: the listed nights an account still has, [weekday or date, hour]. nights: what
 * else is on, [weekday, hour, name, first date, last date]. Anybody can read it, so a night renamed
 * for its drinks keeps the name on the list, a party moved to another hour goes by its day's name,
 * and any other night about drinks is left out.
 */
async function nightsOfOwners(now = new Date()) {
  const ids = [...new Set((await venuesRunHere()).map((v) => v.place_id))].filter(listedPlace);
  const events = ids.length > 0 ? await upcomingEventsAt(ids, { now }) : [];
  return ids.map((id) => {
    const { name, town, nights: listed } = listedPlace(id);
    const same = [];
    const nights = [];
    const changed = [];
    const left = new Set(listed);
    for (const e of events) {
      if (e.place_id !== id || !e.starts_at) continue;
      const weekday = WEEK[(new Date(e.event_date).getUTCDay() + 6) % 7];
      const on = e.repeats_weekly ? weekday : e.event_date;
      const drinks = venueEventIsOver21(e);
      const asListed = listed.find((n) => n[0] === on && n[1] === e.starts_at && (n[2] === e.title || drinks));
      if (asListed) {
        left.delete(asListed);
        same.push([on, e.starts_at]);
      } else changed.push({ e, weekday, on, drinks });
    }
    for (const { e, weekday, on, drinks } of changed) {
      const moved = drinks && !e.repeats_weekly && [...left].find((n) => n[0] === on);
      if (drinks && !moved) continue;
      left.delete(moved);
      const title = moved ? `${nameOfDay[on]}${AGE_LIMIT.test(e.title) ? ', 21+' : ''}` : e.title;
      nights.push([weekday, e.starts_at, title, e.event_date, ...(e.repeats_weekly ? [] : [e.event_date])]);
    }
    return { name, town, same, nights };
  });
}

async function listedNightsFor(placeId, now = new Date()) {
  const nights = listedNightsAt(placeId, now);
  return nights.length > 0 && (await venuesRunHere(placeId)).length === 0 ? nights : [];
}

/**
 * Gives a venue verified for the first time its listed nights as its own events, to change or delete
 * like any other. One that has written events already keeps only those. Never rejects.
 */
async function giveListedNights(ownerId, placeId, now = new Date()) {
  const nights = nightsAt(placeId, now);
  if (nights.length === 0) return 0;
  try {
    const { rowCount } = await pool.query(
      `INSERT INTO venue_events (venue_user_id, google_place_id, title, event_date, event_time, capacity, repeats_weekly)
       SELECT $1::int, $2::text, n.title, n.day, n.at, NULL::int, n.weekly
         FROM unnest($3::text[], $4::text[], $5::text[], $6::boolean[]) AS n(title, day, at, weekly)
        WHERE NOT EXISTS (SELECT 1 FROM venue_events WHERE venue_user_id = $1::int)
          -- The record of this verification is already written, so an earlier one makes two.
          AND NOT EXISTS (SELECT 1 FROM moderation_actions
                           WHERE target_user_id = $1::int AND action = 'venue_verified' OFFSET 1)`,
      [ownerId, placeId, nights.map((n) => n[2]), nights.map((n) => nextDay(n, now)), nights.map((n) => typed(n[1])), nights.map(isWeekly)]
    );
    return rowCount;
  } catch (err) {
    console.error('[listed-nights] a new venue did not get its nights:', err && err.message);
    return 0;
  }
}

module.exports = { listedNightsAt, listedNightsFor, listedNightNamed, listedPlace, listedPlaces, listedIdFor, isListedPlace, isHoliday, venuesRunHere, nightsOfOwners, giveListedNights, GOOD_FOR_DAYS };
