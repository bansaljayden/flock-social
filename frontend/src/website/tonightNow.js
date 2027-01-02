// What day it is where the places are, and which of the days ahead are holidays.
// functions/_middleware.js reads this too.
const ZONE = 'America/New_York';

/** How many things of a month /winter shows before the rest is asked for. */
export const AT_FIRST = 12;

/** What the clocks show where the places are, as a Date that reads the same on this one. */
export function clockThere(at = new Date()) {
  const is = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(at)) is[type] = Number(value);
  return new Date(is.year, is.month - 1, is.day, is.hour % 24, is.minute, is.second);
}
/** The moment a Date from clockThere stands for. */
export const momentThere = (shown) => new Date(2 * shown - clockThere(shown));

export const DAYS = [
  ['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'],
  ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday'],
];

const HOLIDAYS = { '1-1': "New Year's Day", '7-4': 'July 4', '12-24': 'Christmas Eve', '12-25': 'Christmas Day', '12-31': "New Year's Eve" };
const EASTER = ['2027-3-28', '2028-4-16', '2029-4-1', '2030-4-21', '2031-4-13', '2032-3-28'];

const holidayOn = (date) => {
  const [year, month, day, weekday] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCDay()];
  if (month === 11 && weekday === 4 && day >= 22 && day <= 28) return 'Thanksgiving';
  if (month === 5 && weekday === 1 && day >= 25) return 'Memorial Day';
  if (month === 9 && weekday === 1 && day <= 7) return 'Labor Day';
  if (EASTER.includes(`${year}-${month}-${day}`)) return 'Easter';
  return HOLIDAYS[`${month}-${day}`] || '';
};

/**
 * { day: 'thu', date: '2026-12-24', through: '2026-12-30', notes: { thu: 'Christmas Eve, so check
 * with the place first.' } }, where through is the last of the week's seven days.
 */
export function nightNow(now = new Date()) {
  const at = clockThere(now);
  const notes = {};
  let today = '';
  let through = '';
  let first = '';
  for (let ahead = 0; ahead < 7; ahead += 1) {
    const date = new Date(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate() + ahead));
    const [id] = DAYS[(date.getUTCDay() + 6) % 7];
    through = date.toISOString().slice(0, 10);
    if (!ahead) [today, first] = [id, through];
    const holiday = holidayOn(date);
    if (holiday) notes[id] = `${holiday}, so check with the place first.`;
  }
  return { day: today, date: first, through, notes };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthOf = (date) => MONTHS[Number(date.slice(5, 7)) - 1];

/** The date so many days after another. */
export const daysAfter = (date, n) => {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + n);
  return day.toISOString().slice(0, 10);
};

/** "Jan 8", from its date. */
export const shortDay = (date) => `${monthOf(date).slice(0, 3)} ${Number(date.slice(8))}`;

/**
 * This week's weekend, on Monday the one ahead: { said: 'Jan 8 to 10', parts }. A part is a day of it,
 * { id: 'sat', name: 'Saturday', title: 'Saturday, January 9', day: '2027-01-09', holiday, over }, and
 * the first is for what is on from Friday to Sunday, which goes by the Friday.
 */
export function weekendNow(now = new Date()) {
  const { day: today, date, notes } = nightNow(now);
  const since = DAYS.findIndex(([id]) => id === today);
  const days = DAYS.slice(4).map(([id, name], i) => {
    const day = daysAfter(date, 4 + i - since);
    return { id, name, title: `${name}, ${monthOf(day)} ${Number(day.slice(8))}`, day, holiday: Boolean(notes[id]), over: day < date };
  });
  const [first, , last] = days.map(({ day }) => day);
  return {
    said: `${shortDay(first)} to ${first.slice(0, 7) === last.slice(0, 7) ? Number(last.slice(8)) : shortDay(last)}`,
    parts: [{ id: 'weekend', name: 'All weekend', title: 'All weekend', day: first, holiday: false, over: false }, ...days],
  };
}

/** Whether something is on then: what has a day of its own on that day, and a weekly night between its first and its last, but on no holiday. */
export const isOn = ({ day, holiday }, from, until) => !(from > day || until < day) && (!holiday || (Boolean(from) && from === until));

/** The night /new-years-eve is about, and whether it is still to come or on now. */
export const NEW_YEARS_EVE = '2026-12-31';
export const eveAhead = (now = new Date()) => nightNow(now).date <= NEW_YEARS_EVE;

/** The day /new-years-day is about, and whether it is still to come or on now. */
export const NEW_YEARS_DAY = '2027-01-01';
export const dayAhead = (now = new Date()) => nightNow(now).date <= NEW_YEARS_DAY;

/** The last day /winter has anything on. */
export const WINTER_ENDS = '2027-03-31';
export const winterOn = (now = new Date()) => nightNow(now).date <= WINTER_ENDS;

/** The hour it is there on a day, "15:05": before the day nothing is over, after it all is. */
export function hourOn(day, now = new Date()) {
  const { date } = nightNow(now);
  if (date !== day) return date < day ? '' : '24:00';
  const at = clockThere(now);
  return [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
}
export const hourOfEve = (now) => hourOn(NEW_YEARS_EVE, now);
