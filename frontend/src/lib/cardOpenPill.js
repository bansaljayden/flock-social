// Returns { text, tone } with tone 'open', 'later' or 'closed', or null for no pill.
import { isLaterDay } from './usualNight';

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// An instant's wall clock in `timeZone` ({ y, mo, d, h, m }), or null for a
// zone this engine does not know.
function wallIn(ms, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const f = {};
    for (const x of parts) f[x.type] = Number(x.value);
    if (![f.year, f.month, f.day, f.hour, f.minute].every(Number.isInteger)) return null;
    return { y: f.year, mo: f.month, d: f.day, h: f.hour % 24, m: f.minute };
  } catch {
    return null;
  }
}

export function opensLaterToday(iso, now = new Date(), timeZone = null) {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t) || t <= now.getTime()) return null;
  const local = (ms) => {
    const x = new Date(ms);
    return { y: x.getFullYear(), mo: x.getMonth() + 1, d: x.getDate(), h: x.getHours(), m: x.getMinutes() };
  };
  const zoned = typeof timeZone === 'string' && timeZone ? [wallIn(t, timeZone), wallIn(now.getTime(), timeZone)] : null;
  const [at, today] = zoned && zoned[0] && zoned[1] ? zoned : [local(t), local(now.getTime())];
  if (at.y !== today.y || at.mo !== today.mo || at.d !== today.d) return null;
  return `${at.h % 12 === 0 ? 12 : at.h % 12}${at.m ? `:${String(at.m).padStart(2, '0')}` : ''} ${at.h < 12 ? 'AM' : 'PM'}`;
}

export function cardOpenPill(v, now = new Date()) {
  if (!v) return null;
  if (isLaterDay(v.for_date, now)) {
    if (v.hours_that_day !== 'closed') return null;
    const [y, mo, d] = v.for_date.split('-').map(Number);
    return { text: `Closed ${DAYS_SHORT[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]}`, tone: 'closed' };
  }
  if (v.is_open === true) return { text: 'Open', tone: 'open' };
  if (v.is_open === false) {
    const opens = opensLaterToday(v.opens_at, now, v.opens_tz);
    return opens ? { text: `Opens ${opens}`, tone: 'later' } : { text: 'Closed', tone: 'closed' };
  }
  return null;
}
