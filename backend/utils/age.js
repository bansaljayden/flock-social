// Age computation for the server-side age gate (C4).
const MIN_AGE = 13;

// A date of birth is a CALENDAR date, not an instant.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/;

// { y, m, d } with m 1-12, or null.
function calendarParts(value) {
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return null;
    return { y: value.getFullYear(), m: value.getMonth() + 1, d: value.getDate() };
  }
  if (typeof value !== 'string') return null;
  const m = ISO_DATE.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const probe = new Date(2000, mo - 1, d);
  if (probe.getMonth() !== mo - 1 || probe.getDate() !== d) return null;
  // February 29 exists only in a leap year.
  if (mo === 2 && d === 29 && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) return null;
  return { y, m: mo, d };
}

// The age gate is the server's decision alone (routes/auth.js), so it must not move with
// an environment variable.
function todayParts(now) {
  if (typeof now === 'string') return calendarParts(now);
  const t = now instanceof Date ? now : new Date(now);
  if (isNaN(t.getTime())) return null;
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

// Whole years between `dob` and `now`, or null when there is no usable date of birth.
function ageFromDob(dob, now = new Date()) {
  if (!dob) return null;
  const b = calendarParts(dob);
  if (!b) return null;
  const ref = todayParts(now);
  if (!ref) return null;
  let age = ref.y - b.y;
  if (ref.m < b.m || (ref.m === b.m && ref.d < b.d)) age -= 1;
  return age;
}

// frontend BirthYearField.js explains the same choice.
function yearEndDob(dob) {
  const b = calendarParts(dob);
  if (!b) return null;
  return `${String(b.y).padStart(4, '0')}-12-31`;
}

module.exports = { ageFromDob, yearEndDob, MIN_AGE };
