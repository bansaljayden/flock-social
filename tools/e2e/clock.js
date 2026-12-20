/* A spec that only ever runs at whatever hour somebody happens to start it tests half of
   that. */
'use strict';

function zoneForLocalHour(hour, now = new Date()) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error(`not an hour: ${hour}`);
  let offset = (((hour - now.getUTCHours()) % 24) + 24) % 24;
  if (offset > 14) offset -= 24;
  if (offset === 0) return 'Etc/UTC';
  return `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}

/* For page.clock, when a spec has to sit on a screen while the hour turns. */
function localTime(hour, minute, now = new Date()) {
  const at = new Date(now.getTime());
  at.setUTCMinutes(minute, 0, 0);
  return { timezoneId: zoneForLocalHour(hour, now), at };
}

module.exports = { zoneForLocalHour, localTime };
