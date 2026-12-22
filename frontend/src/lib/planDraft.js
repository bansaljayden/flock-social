/**
 * The plan being typed on the create form, kept on the device so the iPhone closing the app in
 * the background does not lose it. Only the account that typed it gets it back, for half a day;
 * signing out removes every flock_ key (services/api.js).
 */
import { FLOCK_DAY_CHOICES } from '../components/ui/FormBits';

const KEY = 'flock_plan_draft';
const KEEP_MS = 12 * 60 * 60 * 1000;

const calendarDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};
const isDay = (v) => typeof v === 'string' && (FLOCK_DAY_CHOICES.includes(v) || /^\d{4}-\d{2}-\d{2}$/.test(v));
const isHour = (v) => typeof v === 'string' && /^(1[0-2]|[1-9])(:[0-5]\d)? (AM|PM)$/.test(v);
const friendsKept = (list) => (Array.isArray(list) ? list : [])
  .filter((f) => f && (typeof f.id === 'number' || typeof f.id === 'string') && typeof f.name === 'string')
  .slice(0, 25)
  .map((f) => ({ id: f.id, name: f.name, profile_image_url: typeof f.profile_image_url === 'string' ? f.profile_image_url : null }));
const fieldsOf = ({ name = '', date = 'Tonight', time = '9 PM', venue = null, friends = [] } = {}) => ({
  name: typeof name === 'string' ? name : '',
  date,
  time,
  venue: venue && typeof venue === 'object' ? venue : null,
  friends: friendsKept(friends),
});

// What this app gave back when it opened, so that form, unedited, keeps the time it was first kept.
let given = null;

/** What this account had typed, or {} when there is nothing to give back. */
export function readPlanDraft(userId, now = Date.now()) {
  if (userId == null) return {};
  let saved;
  try {
    saved = JSON.parse(window.localStorage.getItem(KEY) || 'null');
  } catch {
    return {};
  }
  if (!saved || typeof saved !== 'object' || saved.userId !== userId || typeof saved.at !== 'number') return {};
  if (!(now - saved.at >= 0 && now - saved.at < KEEP_MS)) return {};
  const fields = fieldsOf(saved);
  const out = {};
  if (fields.name.trim()) out.name = fields.name.slice(0, 255);
  if (fields.friends.length > 0) out.friends = fields.friends;
  if (fields.venue && typeof fields.venue.name === 'string') out.venue = fields.venue;
  // A day picked yesterday means another day now, so the day and hour come back the same day only.
  if (calendarDay(saved.at) === calendarDay(now) && isDay(fields.date) && isHour(fields.time)) {
    out.date = fields.date;
    out.time = fields.time;
  }
  const typed = !!out.name || !!out.friends || (!!out.date && (out.date !== 'Tonight' || out.time !== '9 PM'));
  if (!typed) return {};
  given = { userId, at: saved.at, form: JSON.stringify(fieldsOf(out)) };
  return out;
}

/** Keeps the form as it is now; a form back at its start leaves nothing kept. */
export function writePlanDraft(userId, form, now = Date.now()) {
  if (userId == null) return;
  try {
    const fields = fieldsOf(form);
    // A place with nothing typed beside it is not kept: it would ride into the next, unrelated plan.
    const blank = !fields.name.trim() && fields.friends.length === 0
      && fields.date === 'Tonight' && fields.time === '9 PM';
    if (blank) {
      window.localStorage.removeItem(KEY);
      return;
    }
    let saved = null;
    try { saved = JSON.parse(window.localStorage.getItem(KEY) || 'null'); } catch { saved = null; }
    const kept = saved && saved.userId === userId && typeof saved.at === 'number' ? saved : null;
    const shape = JSON.stringify(fields);
    // The same form written again keeps its first time, so half a day means half a day.
    if (kept && JSON.stringify(fieldsOf(kept)) === shape) return;
    // So does the form exactly as this app gave it back, even once that half day is over; anything
    // else is an edit, timed from now.
    const asGiven = !!kept && !!given && given.userId === userId && given.at === kept.at && given.form === shape;
    if (!asGiven) given = null;
    window.localStorage.setItem(KEY, JSON.stringify({ userId, at: asGiven ? kept.at : now, ...fields }));
  } catch {
    // Storage full or refused: the form still works, it just does not outlast the app.
  }
}
