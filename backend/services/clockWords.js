// Still the 12-hour clock: "9 PM", "2:30 PM", "12:30 AM".

/** An hour of the day the way an owner says it. */
function spokenClock(hour, minutes = 0) {
  const n = ((Math.trunc(Number(hour)) % 24) + 24) % 24;
  const mm = Number(minutes) || 0;
  if (mm === 0 && n === 0) return 'midnight';
  if (mm === 0 && n === 12) return 'noon';
  const twelve = n % 12 === 0 ? 12 : n % 12;
  return `${twelve}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${n < 12 ? 'AM' : 'PM'}`;
}

module.exports = { spokenClock };
