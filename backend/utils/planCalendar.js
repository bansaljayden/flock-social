'use strict';
// A plan as a calendar event: the file a phone opens, and the same event as a Google Calendar
// address. A weekly plan is written as a clock on the wall with no zone, so its hour holds when the
// clocks change.
const crypto = require('crypto');
const { civilTime, DEFAULT_VENUE_TIMEZONE } = require('./venueZone');

// Nobody says when a plan ends. One on the evening of December 31 is there for midnight.
const LENGTH_MS = 2 * 60 * 60 * 1000;
const endOf = (atMs) => {
  const at = civilTime(atMs, DEFAULT_VENUE_TIMEZONE);
  const past = at.month === 12 && at.day === 31 && at.hour >= 17 ? ((24 - at.hour) * 60 - at.minute + 30) * 60 * 1000 : 0;
  return atMs + Math.max(LENGTH_MS, past);
};
const REMIND = '-PT3H';

const two = (n) => String(n).padStart(2, '0');
const stamp = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}T${two(d.getUTCHours())}${two(d.getUTCMinutes())}00`;
};

const oneLine = (value) => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
// RFC 5545: these three are escaped in text, and no line is longer than 75 bytes.
const text = (value) => oneLine(value).replace(/[\\;,]/g, '\\$&');
function fold(line) {
  const out = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > 75) {
      out.push(current);
      current = ' ';
      bytes = 1;
    }
    current += ch;
    bytes += size;
  }
  return [...out, current].join('\r\n');
}

/** `at` is when the plan is, `weeklyZone` the zone of one that is on every week, else null. */
function planCalendar({ name, place, at, weeklyZone, url }) {
  const atMs = new Date(at).getTime();
  const wall = weeklyZone ? civilTime(atMs, weeklyZone) : null;
  const from = wall ? Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) : atMs;
  const [start, end] = [from, wall ? from + LENGTH_MS : endOf(from)].map((ms) => stamp(ms) + (wall ? '' : 'Z'));
  const title = oneLine(name) || 'Plan';
  const where = oneLine(place);
  const note = `Say if you're in: ${url}`;

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Flock//flockcorp.com//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${crypto.createHash('sha256').update(url).digest('hex').slice(0, 32)}@flockcorp.com`,
    `DTSTAMP:${stamp(Date.now())}Z`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    ...(wall ? ['RRULE:FREQ=WEEKLY'] : []),
    `SUMMARY:${text(title)}`,
    ...(where ? [`LOCATION:${text(where)}`] : []),
    `DESCRIPTION:${text(note)}`,
    `URL:${url}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${text(title)}`,
    `TRIGGER:${REMIND}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n';

  const google = `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${start}/${end}`,
    details: note,
    ...(where ? { location: where } : {}),
    ...(wall ? { ctz: weeklyZone, recur: 'RRULE:FREQ=WEEKLY' } : {}),
  }).toString()}`;

  return { ics, google };
}

module.exports = { planCalendar };
