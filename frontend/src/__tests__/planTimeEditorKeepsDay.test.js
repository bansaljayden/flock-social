// Changing a plan's HOUR must not move its DAY.
const { localeTime, localeDate, localeDateTime } = require('../lib/localeFormat');
const { hourChoicesWith, timeChoiceOf, timeOfChoice } = require('../lib/planTime');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'FlockDetail.js'), 'utf8');

test('opening the editor picks the chip that lands on the plan\'s own day', () => {
  expect(src).toMatch(/setTimeEditDay\(dayChipFor\(resolveEventTime, FLOCK_DAY_CHOICES, when, hourLabel\)\);/);
  expect(src).not.toMatch(/\n\s+setTimeEditDay\('Tonight'\);\n\s+setShowTimeEditor\(true\);/);
});

test('a plan on no relative day gets its own date as a chip, and it resolves to that date', () => {
  expect(src).toMatch(/\[\.\.\.FLOCK_DAY_CHOICES, \.\.\.\(isDateKey\(timeEditDay\) \? \[timeEditDay\] : \[\]\)\]\.map/);
  expect(src).toMatch(/const chosen = resolveEditTime\(resolveEventTime, timeEditDay, timeEditHour\);[\s\S]{0,500}?saveFlockEventTime\(flock\.id, chosen\.toISOString\(\)\)/);
  expect(src).not.toMatch(/resolveEventTime\(timeEditDay, timeEditHour\)/);
});

test('the helpers behave', () => {
  // Pull the helper block out and evaluate it: pure functions, no React.
  const start = src.indexOf('const DATE_KEY_RE');
  const end = src.indexOf('const dayChipFor');
  const endOfChip = src.indexOf('};', end) + 2;
  const block = src.slice(start, endOfChip);
  // The lifted source formats dates through lib/localeFormat and reads times through
  // lib/planTime, which the module imports.
  const api = new Function('localeTime', 'localeDate', 'localeDateTime', 'timeOfChoice', 'timeChoiceOf', 'hourChoicesWith', `${block}; return { isDateKey, dateKeyOf, resolveEditTime, dayChipLabel, dayChipFor, timeOfChoice, timeChoiceOf, hourChoicesWith };`)(localeTime, localeDate, localeDateTime, timeOfChoice, timeChoiceOf, hourChoicesWith);
  expect(api.isDateKey('2026-09-12')).toBe(true);
  expect(api.isDateKey('Tonight')).toBe(false);
  const d = api.resolveEditTime(() => { throw new Error('not called'); }, '2026-09-12', '10 PM');
  expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 8, 12, 22]);
  // a plan sitting on 'Tomorrow' picks that chip; one two weeks out gets its date
  const now = new Date(2026, 8, 3, 12, 0, 0);
  const resolve = (day, hour) => {
    const h = api.timeOfChoice(hour).h;
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, 0, 0, 0);
    if (day === 'Tomorrow') t.setDate(t.getDate() + 1);
    if (day === 'Next Week') t.setDate(t.getDate() + 7);
    return t;
  };
  expect(api.dayChipFor(resolve, ['Tonight', 'Tomorrow', 'Next Week'], new Date(2026, 8, 4, 21), '9 PM')).toBe('Tomorrow');
  expect(api.dayChipFor(resolve, ['Tonight', 'Tomorrow', 'Next Week'], new Date(2026, 8, 19, 21), '9 PM')).toBe('2026-09-19');
  expect(api.dayChipLabel('Tonight')).toBe('Tonight');
  expect(api.dayChipLabel('2026-09-19')).toMatch(/Sep 19/);

  expect(api.timeChoiceOf(new Date(2026, 8, 4, 18, 30))).toBe('6:30 PM');
  expect(api.timeChoiceOf(new Date(2026, 8, 4, 21, 0))).toBe('9 PM');
  expect(api.timeChoiceOf(new Date(2026, 8, 4, 0, 5))).toBe('12:05 AM');
  expect(api.timeOfChoice('6:30 PM')).toEqual({ h: 18, min: 30 });
  expect(api.timeOfChoice('12 AM')).toEqual({ h: 0, min: 0 });
  expect(api.timeOfChoice('7:30 PM').h).toBe(19);
  const kept = api.resolveEditTime(() => { throw new Error('not called'); }, '2026-09-12', '6:30 PM');
  expect([kept.getDate(), kept.getHours(), kept.getMinutes()]).toEqual([12, 18, 30]);
  // On a relative day the minutes ride on the hour, and "has it gone by" is
  // judged against the whole time: at 6:15 PM, tonight's 6:30 is still ahead.
  const real = (day, hour, at) => {
    const t = new Date(at.getFullYear(), at.getMonth(), at.getDate(), api.timeOfChoice(hour).h, 0, 0, 0);
    if (day === 'Tomorrow') t.setDate(t.getDate() + 1);
    else if (t <= at) t.setDate(t.getDate() + 1);
    return t;
  };
  const at615 = new Date(2026, 8, 3, 18, 15, 0);
  const tonight = api.resolveEditTime(real, 'Tonight', '6:30 PM', at615);
  expect([tonight.getDate(), tonight.getHours(), tonight.getMinutes()]).toEqual([3, 18, 30]);
  const at645 = new Date(2026, 8, 3, 18, 45, 0);
  const rolled = api.resolveEditTime(real, 'Tonight', '6:30 PM', at645);
  expect([rolled.getDate(), rolled.getHours(), rolled.getMinutes()]).toEqual([4, 18, 30]);
  const tomorrow = api.resolveEditTime(real, 'Tomorrow', '7:30 PM', at615);
  expect([tomorrow.getDate(), tomorrow.getHours(), tomorrow.getMinutes()]).toEqual([4, 19, 30]);
  // The plan's own time sits among the chips in clock order, and a time
  // already on a chip adds nothing.
  const CHIPS = ['7 PM', '8 PM', '9 PM', '10 PM', '11 PM'];
  expect(api.hourChoicesWith(CHIPS, '6:30 PM')).toEqual(['6:30 PM', ...CHIPS]);
  expect(api.hourChoicesWith(CHIPS, '7:30 PM')).toEqual(['7 PM', '7:30 PM', '8 PM', '9 PM', '10 PM', '11 PM']);
  expect(api.hourChoicesWith(CHIPS, '12:30 AM')).toEqual([...CHIPS, '12:30 AM']);
  expect(api.hourChoicesWith(CHIPS, '9 PM')).toBe(CHIPS);
  expect(api.hourChoicesWith(CHIPS, null)).toBe(CHIPS);
});

test('the editor opens on the plan\'s own time and offers it as a chip', () => {
  expect(src).toMatch(/const hourLabel = timeChoiceOf\(when\);\s*setTimeEditHour\(hourLabel\);/);
  expect(src).not.toMatch(/FLOCK_HOUR_CHOICES\.includes\(label\) \? label : '9 PM'/);
  expect(src).toMatch(/const ownTimeChoice = flock\.eventTime && !isNaN\(new Date\(flock\.eventTime\)\.getTime\(\)\) \? timeChoiceOf\(new Date\(flock\.eventTime\)\) : null;/);
  expect(src).toMatch(/\{hourChoicesWith\(hourChoicesWith\(FLOCK_HOUR_CHOICES, ownTimeChoice\), timeEditHour\)\.map\(t => \(/);
  expect(src).toContain("import { hourChoicesWith, timeChoiceOf, timeOfChoice } from '../lib/planTime';");
  // The day chip is found with the same resolver the save uses.
  expect(src).toMatch(/dayChoices\.find\(\(d\) => sameLocalDay\(resolveEditTime\(resolveEventTime, d, hourLabel\), when\)\)/);
});
