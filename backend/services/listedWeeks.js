// The weekly nights of data/weeklyNights.json and the holidays they are off. A venue that joins is
// given them as its own events (listedNights.js), and those skip the same holidays.
const { dayOfEvent, endsOn, eventDay, eventTimeMinutes, isUpcoming, weekFrom } = require('../utils/venueEventDate');
const { off, places } = require('../data/weeklyNights.json');

const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const nightsById = Object.fromEntries(places.map(([id, , , , , nights]) => [id, nights]));

/** Whether most weekly nights are off that day ('YYYY-MM-DD'). */
const isHoliday = (day) => off.includes(day);
const weekOn = (day) => weekFrom(day, 1);
const offHolidays = (day) => (isHoliday(day) ? offHolidays(weekOn(day)) : day);

/** Whether a venue's weekly event is one of its listed nights: the same weekday and hour. */
function isListedNight(e) {
  if (!Object.hasOwn(nightsById, e.google_place_id)) return false;
  const weekday = WEEK[(new Date(eventDay(e.event_date)).getUTCDay() + 6) % 7];
  const at = eventTimeMinutes(e.event_time);
  return at !== null && nightsById[e.google_place_id].some(([on, hour]) => on === weekday && eventTimeMinutes(hour) === at);
}

/** The date a venue's event is on next (dayOfEvent). A holiday its owner picked as its date stays. */
function dayOfOwnEvent(e, now = new Date()) {
  const day = dayOfEvent(e, now);
  if (!isUpcoming(day, now) || day === eventDay(e.event_date) || !isListedNight(e)) return day;
  const next = offHolidays(day);
  return e.last_date && next > e.last_date ? weekFrom(day, -1) : next;
}

/** next_date for a weekly event on that day: null on its last, and left out when simply a week later. */
function dateAfterEvent(e, day) {
  if (endsOn(e, day)) return { next_date: null };
  const next = isListedNight(e) ? offHolidays(weekOn(day)) : weekOn(day);
  if (e.last_date && next > e.last_date) return { next_date: null };
  return next === weekOn(day) ? {} : { next_date: next };
}

module.exports = { WEEK, isHoliday, offHolidays, weekOn, dayOfOwnEvent, dateAfterEvent };
