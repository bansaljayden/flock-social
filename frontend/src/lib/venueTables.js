
const num = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

export const timeMs = (iso) => {
  if (typeof iso !== 'string' && !(iso instanceof Date)) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
};

export const TABLE_STATE_WORDS = Object.freeze({
  free: 'Free',
  seated: 'Seated',
  waiting: 'Needs a server',
  needs_clearing: 'Needs clearing',
});

const knownState = (s) => typeof s === 'string' && Object.prototype.hasOwnProperty.call(TABLE_STATE_WORDS, s);

export function tablesFrom(data) {
  const list = data && Array.isArray(data.tables) ? data.tables : [];
  return list
    .filter((t) => t && num(t.number) !== null && knownState(t.state))
    .map((t) => ({ ...t, number: num(t.number) }))
    .sort((a, b) => a.number - b.number);
}

// Never below zero: a phone clock a little behind the server's would count down.
export function msSince(since, nowMs) {
  const t = timeMs(since);
  if (t === null || !Number.isFinite(nowMs)) return null;
  return Math.max(0, nowMs - t);
}

export function clockText(ms) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function durationText(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return 'under 1 min';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

export function tileTimeText(table, nowMs) {
  const ms = msSince(table.since, nowMs);
  if (ms === null) return null;
  if (table.state === 'seated' || table.state === 'waiting') return clockText(ms);
  if (table.state === 'free') return `Free for ${durationText(ms)}`;
  if (table.state === 'needs_clearing') return `Waiting to be cleared ${durationText(ms)}`;
  return null;
}

// A ticking clock would be read out as a time of day.
export function tileClockSpoken(table, nowMs) {
  const ms = msSince(table.since, nowMs);
  if (ms === null) return null;
  return table.state === 'waiting' ? `seated ${durationText(ms)}` : `for ${durationText(ms)}`;
}

// Nothing below one: "0 people" at a seated table says nothing.
export function peopleText(people) {
  const n = num(people);
  if (n === null || n < 1) return null;
  const whole = Math.round(n);
  return `${whole} ${whole === 1 ? 'person' : 'people'}`;
}

// Null, zero or anything that is not a whole number says nothing.
export function seatsText(seats) {
  const n = num(seats);
  if (n === null || !Number.isInteger(n) || n < 1) return null;
  return `${n} ${n === 1 ? 'seat' : 'seats'}`;
}

// `seats` is the unit's own count ("4 seats"). Without one, `party_max` is only the largest party
// seen lately ("seats 4 so far", `seen`), and the line must not claim more.
export function seatsLine(table) {
  const known = seatsText(table && table.seats);
  if (known) return { text: known, seen: false };
  const n = num(table && table.party_max);
  if (n === null || !Number.isInteger(n) || n < 1) return null;
  return { text: `seats ${n} so far`, seen: true };
}

// Longest wait first; one with no usable time goes last.
export function tableAlerts(tables, nowMs) {
  return tables
    .filter((t) => t.state === 'waiting' || t.state === 'needs_clearing')
    .map((t) => {
      const ms = msSince(t.since, nowMs);
      let text;
      if (t.state === 'waiting') {
        text = ms === null
          ? `Table ${t.number}: nobody has stopped by yet`
          : `Table ${t.number}: seated ${durationText(ms)}, nobody has stopped by yet`;
      } else {
        text = ms === null
          ? `Table ${t.number}: needs clearing`
          : `Table ${t.number}: left ${durationText(ms)} ago, needs clearing`;
      }
      return { number: t.number, state: t.state, ms, text };
    })
    .sort((a, b) => {
      if (a.ms === null || b.ms === null) {
        return (a.ms === null) - (b.ms === null) || a.number - b.number;
      }
      return b.ms - a.ms || a.number - b.number;
    });
}

export function nextFreePick(data, tables, nowMs) {
  const seated = tables.filter((t) => t.state === 'seated');
  const pool = seated.length ? seated : tables.filter((t) => t.state === 'waiting');
  if (!pool.length) return null;
  const age = (t) => msSince(t.since, nowMs);
  const byAge = (a, b) => {
    const am = age(a);
    const bm = age(b);
    if (am === null || bm === null) return (am === null) - (bm === null) || a.number - b.number;
    return bm - am || a.number - b.number;
  };
  const hint = data ? num(data.next_free) : null;
  const estimate = (t) => timeMs(t.likely_free_at);
  const estimated = pool.filter((t) => estimate(t) !== null);
  if (estimated.length) {
    const ranked = estimated.sort((a, b) => estimate(a) - estimate(b) || byAge(a, b));
    const soonest = estimate(ranked[0]);
    return ranked.find((t) => estimate(t) === soonest && t.number === hint) || ranked[0];
  }
  const ranked = pool.slice().sort(byAge);
  return ranked.find((t) => t.number === hint && age(t) === age(ranked[0])) || ranked[0];
}

export function nextFreeLine(data, tables, nowMs, clock = clockIn(null)) {
  const table = nextFreePick(data, tables, nowMs);
  if (!table) return null;
  const at = timeMs(table.likely_free_at);
  if (at !== null && Number.isFinite(nowMs) && at > nowMs) {
    const when = clock.time(table.likely_free_at);
    if (when) return { text: `Next likely free: Table ${table.number} (likely free around ${when})`, timed: true };
  }
  const ms = msSince(table.since, nowMs);
  return {
    text: ms === null
      ? `Next likely free: Table ${table.number}`
      : `Next likely free: Table ${table.number} (seated ${durationText(ms)})`,
    timed: false,
  };
}

export function freeSummary(tables) {
  const free = tables.filter((t) => t.state === 'free').length;
  return `${free} of ${tables.length} free`;
}

// Shown while the server marks the tables stale (no reading for over 3 minutes).
export function staleLines(tables, updatedAtMs, nowMs) {
  const free = tables.filter((t) => t.state === 'free').length;
  const ms = updatedAtMs === null ? null : msSince(new Date(updatedAtMs), nowMs);
  return {
    lead: ms === null ? 'No recent table readings.' : `No table readings for ${durationText(ms)}.`,
    detail: `Last reading had ${free} of ${tables.length} free.`,
  };
}

// Shown while the last read failed and the board is a reading old.
export function refreshLines(readAtMs, nowMs, what = 'the last reading') {
  const ms = msSince(new Date(readAtMs), nowMs);
  return {
    lead: "Couldn't refresh just now.",
    detail: ms === null ? `Showing ${what}.` : `Showing ${what} from ${durationText(ms)} ago.`,
  };
}

const zoneFormat = (timeZone, options) => {
  if (typeof timeZone !== 'string' || !timeZone) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone });
  } catch {
    return null;
  }
};

const CLOCK_PARTS = { weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true };

// One per zone, built once: the board re-renders every second, and the formatter is the expensive
// half.
const CLOCKS = new Map();

const DAY_MS = 24 * 60 * 60 * 1000;

// A bare "Fri 7:00 PM" on a Friday reads as tonight.
export function clockIn(timeZone) {
  const key = typeof timeZone === 'string' ? timeZone : '';
  if (CLOCKS.has(key)) return CLOCKS.get(key);
  const zoned = zoneFormat(timeZone, CLOCK_PARTS);
  const format = zoned || new Intl.DateTimeFormat('en-US', CLOCK_PARTS);
  const parts = (t) => {
    const out = {};
    for (const p of format.formatToParts(t)) out[p.type] = p.value;
    return out;
  };
  const read = (iso) => {
    const t = timeMs(iso);
    return t === null ? null : parts(t);
  };
  // Rebuilt from the parts, so the thin space some engines put before "PM" never reaches the page.
  const timeOf = (p) => `${p.hour}:${p.minute} ${p.dayPeriod}`;
  const dayOf = (p) => `${p.year}-${p.month}-${p.day}`;
  const clock = {
    venue: !!zoned,
    time: (iso) => {
      const p = read(iso);
      return p ? timeOf(p) : null;
    },
    day: (t) => {
      const ms = typeof t === 'number' ? (Number.isFinite(t) ? t : null) : timeMs(t);
      return ms === null ? null : dayOf(parts(ms));
    },
    when: (iso, nowMs) => {
      const p = read(iso);
      if (!p) return null;
      if (!Number.isFinite(nowMs)) return `${p.weekday} ${timeOf(p)}`;
      const t = timeMs(iso);
      const day = dayOf(p);
      if (day === dayOf(parts(nowMs))) return `${t < nowMs ? 'Earlier today' : 'Today'} ${timeOf(p)}`;
      if (t < nowMs) return day === dayOf(parts(nowMs - DAY_MS)) ? `Yesterday ${timeOf(p)}` : `${p.weekday} ${timeOf(p)}`;
      if (t - nowMs >= 6 * DAY_MS) return `${p.weekday} ${p.month}/${p.day} ${timeOf(p)}`;
      return `${p.weekday} ${timeOf(p)}`;
    },
  };
  if (CLOCKS.size < 32) CLOCKS.set(key, clock);
  return clock;
}

export function waitRows(waits) {
  const list = waits && Array.isArray(waits.by_party) ? waits.by_party : [];
  return list
    .filter((r) => r && num(r.party) !== null && num(r.party) > 0)
    .map((r) => ({ ...r, party: Math.round(num(r.party)) }))
    .sort((a, b) => a.party - b.party)
    .map((r) => ({ party: r.party, open: r.open_now === true, text: waitText(r, waits) }));
}

// On the row, else beside the list.
function openTables(row, waits) {
  for (const v of [row && row.open, waits && waits.open]) {
    const n = num(v);
    if (n !== null && n >= 0) return Math.round(n);
  }
  return null;
}

// row.open_now null: tables are open and none is known to seat the party, which is not the same as
// none does. false: the server's estimate, so "about".
export function waitText(row, waits) {
  const party = Math.round(num(row.party));
  const table = num(row.table);
  if (row.open_now === true) {
    return table !== null ? `Party of ${party}: table ${table} is open now` : `Party of ${party}: a table is open now`;
  }
  if (row.open_now === null) {
    const open = openTables(row, waits);
    return open !== null
      ? `Party of ${party}: ${open} ${open === 1 ? 'table' : 'tables'} open, seats unknown`
      : `Party of ${party}: tables open, seats unknown`;
  }
  const minutes = num(row.minutes);
  const wait = minutes === null || minutes < 0 ? null : minutes < 1 ? 'under 1 min' : `about ${durationText(minutes * 60000)}`;
  if (wait && table !== null) return `Party of ${party}: ${wait}, table ${table} next`;
  if (wait) return `Party of ${party}: ${wait}`;
  if (table !== null) return `Party of ${party}: table ${table} next, no estimate yet`;
  return `Party of ${party}: no table that fits right now`;
}

// The same words as the board's.
export function waitsStaleLines(updatedAtMs, nowMs) {
  const ms = updatedAtMs === null ? null : msSince(new Date(updatedAtMs), nowMs);
  return {
    lead: ms === null ? 'No recent table readings.' : `No table readings for ${durationText(ms)}.`,
    detail: 'Waits are from the last reading.',
  };
}

export function incomingRows(incoming, clock, nowMs) {
  const list = incoming && Array.isArray(incoming.flocks) ? incoming.flocks : [];
  return list
    .filter((f) => f && typeof f === 'object')
    .map((f, i) => ({
      key: f.id === null || f.id === undefined ? `row-${i}` : String(f.id),
      at: timeMs(f.event_time),
      text: incomingText(f, clock, nowMs),
      fit: suggestionText(f.suggestion, clock, nowMs, f.event_time),
      confirmed: f.status === 'confirmed',
    }))
    .sort((a, b) => {
      if (a.at === null || b.at === null) return (a.at === null) - (b.at === null);
      return a.at - b.at;
    });
}

// The day leads, since the list runs from 12 hours ago to a week ahead. The feed sends a confirmed
// plan only to the venue it is locked in at.
export function incomingText(flock, clock, nowMs) {
  const party = num(flock.party);
  const who = party !== null && party > 0 ? `party of ${Math.round(party)}` : 'a flock';
  const when = clock.when(flock.event_time, nowMs);
  const status = flock.status === 'confirmed' ? 'confirmed' : 'considering you';
  if (!when) return `${who[0].toUpperCase()}${who.slice(1)}, ${status}`;
  return `${when}: ${who}, ${status}`;
}

export function suggestionText(suggestion, clock, nowMs, eventTime) {
  const table = suggestion && typeof suggestion === 'object' ? num(suggestion.table) : null;
  if (table === null) return 'No table that fits yet';
  if (suggestion.free_now === true) return `Table ${table} is free now`;
  const fits = `Table ${table} fits them`;
  const at = timeMs(suggestion.likely_free_at);
  if (at === null || !Number.isFinite(nowMs)) return fits;
  const planAt = timeMs(eventTime);
  if (planAt !== null && clock.day(planAt) !== clock.day(nowMs)) return fits;
  if (at <= nowMs) return `Table ${table} should be free now`;
  const when = clock.day(at) === clock.day(planAt === null ? nowMs : planAt) ? clock.time(suggestion.likely_free_at) : null;
  if (planAt !== null && at > planAt) {
    return when ? `Table ${table} may not be free in time (likely around ${when})` : `Table ${table} may not be free in time`;
  }
  return when ? `Table ${table} likely free by ${when}` : fits;
}

export const localHourOf = (iso) => {
  const t = timeMs(iso);
  return t === null ? null : new Date(t).getHours();
};

export const hourOfIn = (timeZone) => {
  if (typeof timeZone !== 'string' || !timeZone) return localHourOf;
  let format;
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
  } catch {
    return localHourOf;
  }
  return (iso) => {
    const t = timeMs(iso);
    if (t === null) return null;
    const part = format.formatToParts(t).find((p) => p.type === 'hour');
    const hour = part ? Number(part.value) : NaN;
    // An engine that ignores hourCycle writes midnight as "24".
    return Number.isInteger(hour) ? hour % 24 : null;
  };
};

// Every row that starts in that local hour, averaged.
export function tablesByLocalHour(hours, hourOf = localHourOf) {
  const sums = new Array(24).fill(0);
  const counts = new Array(24).fill(0);
  let tables = 0;
  for (const row of Array.isArray(hours) ? hours : []) {
    if (!row) continue;
    const hour = hourOf(row.hour);
    const occupied = num(row.occupied);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || occupied === null || occupied < 0) continue;
    sums[hour] += occupied;
    counts[hour] += 1;
    const total = num(row.total);
    if (total !== null && total > tables) tables = total;
  }
  const slots = sums.map((sum, hour) => ({
    hour,
    avg: counts[hour] ? sum / counts[hour] : null,
    samples: counts[hour],
  }));
  return { slots, tables };
}

// Null when no hour is flagged, or every hour is.
function longestRunStart(flag) {
  let start = null;
  let longest = 0;
  for (let i = 0; i < 24; i += 1) {
    // Only the first hour of a run starts one.
    if (!flag[i] || flag[(i + 23) % 24]) continue;
    let length = 0;
    while (length < 24 && flag[(i + length) % 24]) length += 1;
    if (length > longest) {
      longest = length;
      start = i;
    }
  }
  return start === null ? null : { start, length: longest };
}

export function hoursToDraw(slots) {
  const has = slots.map((s) => s.avg !== null);
  if (!has.some(Boolean)) return [];
  if (has.every(Boolean)) {
    const level = slots.map((s) => Math.round(s.avg * 10) / 10);
    const low = Math.min(...level);
    const quiet = longestRunStart(level.map((v) => v === low));
    const first = quiet ? quiet.start : 0;
    return Array.from({ length: 24 }, (_, k) => slots[(first + k) % 24]);
  }
  return hoursInClockOrder(has).map((h) => slots[h]);
}

export function hoursInClockOrder(has) {
  if (!has.some(Boolean)) return [];
  if (has.every(Boolean)) return Array.from({ length: 24 }, (_, h) => h);
  const gap = longestRunStart(has.map((h) => !h));
  const first = (gap.start + gap.length) % 24;
  return Array.from({ length: 24 - gap.length }, (_, k) => (first + k) % 24);
}

export const BUSY_SHARE = 0.8;

export function tableHoursChart(hours, hourOf = localHourOf) {
  const { slots, tables } = tablesByLocalHour(hours, hourOf);
  const bars = hoursToDraw(slots);
  if (!bars.length) return null;
  const measured = bars.filter((s) => s.avg !== null);
  const peak = measured.reduce((a, b) => (b.avg > a.avg ? b : a));
  const busy = new Set(peak.avg > 0
    ? measured.filter((s) => s.avg >= peak.avg * BUSY_SHARE).map((s) => s.hour)
    : []);
  return { bars, peak, busy, tables };
}

export const hourLabel = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`;

// Null when so few tables were in use that it rounds to nothing.
export function busiestText(chart) {
  if (!chart) return null;
  const avg = Math.round(chart.peak.avg * 10) / 10;
  if (!(avg > 0)) return null;
  const when = hourLabel(chart.peak.hour);
  const all = Math.round(chart.tables);
  return all > 0
    ? `Busiest around ${when}, with ${avg} of ${all} ${all === 1 ? 'table' : 'tables'} in use on average.`
    : `Busiest around ${when}, with ${avg} ${avg === 1 ? 'table' : 'tables'} in use on average.`;
}

export const TABLE_STATS_DAYS = 28;

export const DOW_SHORT = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

// Monday first, so Friday and Saturday sit together.
export const WEEK_FROM_MONDAY = Object.freeze([1, 2, 3, 4, 5, 6, 0]);

const dowOf = (v) => {
  const n = num(v);
  return n !== null && Number.isInteger(n) && n >= 0 && n <= 6 ? n : null;
};
const clockHourOf = (v) => {
  const n = num(v);
  return n !== null && Number.isInteger(n) && n >= 0 && n <= 23 ? n : null;
};
const nonNegative = (v) => {
  const n = num(v);
  return n !== null && n >= 0 ? n : null;
};

export function turnGrid(byHour) {
  const cells = new Map();
  const has = new Array(24).fill(false);
  let measured = 0;
  let maxMedian = 0;
  let maxSeatings = 0;
  for (const row of Array.isArray(byHour) ? byHour : []) {
    if (!row) continue;
    const dow = dowOf(row.dow);
    const hour = clockHourOf(row.hour);
    if (dow === null || hour === null) continue;
    const median = nonNegative(row.median);
    const seatings = nonNegative(row.seatings) || 0;
    if (median === null && seatings <= 0) continue;
    cells.set(dow * 24 + hour, { dow, hour, median, seatings });
    has[hour] = true;
    if (median === null) continue;
    measured += 1;
    if (median > maxMedian) maxMedian = median;
    if (seatings > maxSeatings) maxSeatings = seatings;
  }
  const hours = hoursInClockOrder(has);
  if (!hours.length || !measured) return null;
  const rows = WEEK_FROM_MONDAY.map((dow) => ({
    dow,
    label: DOW_SHORT[dow],
    cells: hours.map((hour) => {
      const c = cells.get(dow * 24 + hour);
      if (!c) return null;
      return {
        ...c,
        shade: c.median === null || maxMedian <= 0 ? 0 : c.median / maxMedian,
        busy: c.median !== null && maxSeatings > 0 && c.seatings >= maxSeatings * BUSY_SHARE,
      };
    }),
  }));
  return { hours, rows, maxMedian, maxSeatings };
}

export function turnCellLabel(dayLabel, cell) {
  if (!cell || cell.median === null) return null;
  return `${dayLabel} ${hourLabel(cell.hour)}: typical turn ${durationText(cell.median * 60000)}${cell.busy ? ', most seatings' : ''}`;
}

export const TURN_GRID_KEY = 'A stronger blue means a longer typical turn. The amber ring marks the hours with the most seatings.';

// The end is exclusive and may pass 24 for a run over midnight.
export function hourRangeText(start, end) {
  const h12 = (h) => ((h % 24) + 11) % 12 + 1;
  const period = (h) => ((h % 24) < 12 ? 'AM' : 'PM');
  if (period(start) === period(end) && end - start < 12) return `${h12(start)} to ${h12(end)} ${period(end)}`;
  return `${h12(start)} ${period(start)} to ${h12(end)} ${period(end)}`;
}

export function dayHourRanges(cells) {
  const byDow = new Map();
  for (const c of cells) {
    const dow = dowOf(c && c.dow);
    const hour = clockHourOf(c && c.hour);
    if (dow === null || hour === null) continue;
    if (!byDow.has(dow)) byDow.set(dow, new Set());
    byDow.get(dow).add(hour);
  }
  const runs = [];
  for (const dow of WEEK_FROM_MONDAY) {
    const hours = [...(byDow.get(dow) || [])].sort((a, b) => a - b);
    let i = 0;
    while (i < hours.length) {
      let j = i;
      while (j + 1 < hours.length && hours[j + 1] === hours[j] + 1) j += 1;
      const run = { dow, start: hours[i], end: hours[j] + 1 };
      const last = runs[runs.length - 1];
      if (last && last.end === 24 && run.start === 0 && dow === (last.dow + 1) % 7) last.end = 24 + run.end;
      else runs.push(run);
      i = j + 1;
    }
  }
  if (!runs.length) return null;
  return runs.map((r) => `${DOW_SHORT[r.dow]} ${hourRangeText(r.start, r.end)}`).join(', ');
}

// `any` is false when there are too few seatings yet.
export function turnTimes(stats) {
  if (!stats || typeof stats !== 'object') return null;
  const tm = stats.turn_minutes && typeof stats.turn_minutes === 'object' ? stats.turn_minutes : {};
  const grid = turnGrid(tm.by_hour);
  const full = Array.isArray(stats.full_hours)
    ? dayHourRanges(stats.full_hours.filter((r) => r && (r.share === null || r.share === undefined || num(r.share) > 0)))
    : null;
  const days = num(stats.days);
  const out = {
    days: days !== null && Number.isInteger(days) && days > 0 ? days : TABLE_STATS_DAYS,
    median: nonNegative(tm.median),
    grid,
    busiest: grid ? dayHourRanges(grid.rows.flatMap((r) => r.cells.filter((c) => c && c.busy))) : null,
    longest: longestTurnText(grid),
    waited: (() => {
      const s = num(stats.waited_share);
      return s !== null && s >= 0 && s <= 1 ? s : null;
    })(),
    cleared: nonNegative(stats.clear_minutes_median),
    full,
    timeZone: venueZoneOf(stats.timeZone),
  };
  out.any = out.median !== null || out.grid !== null || out.waited !== null || out.cleared !== null || out.full !== null;
  return out;
}

export const isUtcZone = (zone) => typeof zone === 'string' && /^(utc|etc\/utc)$/i.test(zone.trim());

export const venueZoneOf = (zone) => (typeof zone === 'string' && zone && !isUtcZone(zone) ? zone : null);

// What a median means, said without the word.
export const medianTurnText = (minutes) => `Half the parties stay under ${durationText(minutes * 60000)}, half stay longer.`;

// Under half a percent is "under 1%", not a zero that says it never happens.
export function waitedShareText(share) {
  const pct = Math.round(share * 100);
  const words = pct === 0 && share > 0 ? 'under 1%' : `${pct}%`;
  return `Waited for a server: ${words} of seatings`;
}

// A median, so "typically" and not "on average".
export const clearedText = (minutes) => `Cleared after: about ${durationText(minutes * 60000)}, typically`;

// Ties go to the first from Monday.
export function longestTurnText(grid) {
  if (!grid || !(grid.maxMedian > 0)) return null;
  for (const row of grid.rows) {
    const cell = row.cells.find((c) => c && c.median === grid.maxMedian);
    if (cell) return `Longest turns: ${row.label} ${hourLabel(cell.hour)}, ${durationText(cell.median * 60000)}`;
  }
  return null;
}

export function cameraLookResultText(look) {
  if (!look) return null;
  switch (look.result) {
    case 'found': {
      const n = Number.isInteger(look.found) ? look.found : null;
      if (n === null) return 'Found tables';
      return `Found ${n} table${n === 1 ? '' : 's'}`;
    }
    case 'clear': return 'Table clear';
    case 'dishes': return 'Dishes left';
    case 'person': return 'Someone there, dropped';
    case 'failed': return "Didn't work";
    default: return null;
  }
}

export const cameraLookTargetText = (look) => (
  look && look.look === 'table' && Number.isInteger(look.table) ? `Table ${look.table}` : 'Whole room'
);

export function cameraLookRows(data, clock) {
  const looks = data && Array.isArray(data.looks) ? data.looks : [];
  const rows = [];
  looks.forEach((l, i) => {
    const result = cameraLookResultText(l);
    if (!result) return;
    const own = clock.time(l.at);
    const arrived = own ? null : clock.time(l.received_at);
    rows.push({
      key: `${l.at || l.received_at || ''}-${i}`,
      time: own || (arrived ? `about ${arrived}` : 'Time unknown'),
      target: cameraLookTargetText(l),
      result,
    });
  });
  return rows;
}
