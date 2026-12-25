// Changing a plan's HOUR must not move its DAY.
const { localeTime, localeDate, localeDateTime } = require('../lib/localeFormat');
const { dateKeyOf, hourChoicesWith, nightOf, onNightOf, timeChoiceOf, timeOfChoice } = require('../lib/planTime');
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
  const api = new Function('localeTime', 'localeDate', 'localeDateTime', 'timeOfChoice', 'timeChoiceOf', 'hourChoicesWith', 'nightOf', 'onNightOf', 'dateKeyOf', `${block}; return { isDateKey, dateKeyOf, resolveEditTime, dayChipLabel, dayChipFor, dayAfterHourPick, timeOfChoice, timeChoiceOf, hourChoicesWith };`)(localeTime, localeDate, localeDateTime, timeOfChoice, timeChoiceOf, hourChoicesWith, nightOf, onNightOf, dateKeyOf);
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
    const { h, min } = api.timeOfChoice(hour);
    const t = new Date(at.getFullYear(), at.getMonth(), at.getDate(), h, min, 0, 0);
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
  // A plan made for tomorrow morning and opened this afternoon sits on Tomorrow. Tonight
  // at an hour that has gone by lands on tomorrow too, and a plan opened on it moved to
  // today with the next hour picked.
  const at520 = new Date(2026, 8, 3, 17, 20, 0);
  const WORDS = ['Tonight', 'Tomorrow'];
  expect(api.dayChipFor(real, WORDS, new Date(2026, 8, 4, 11, 30), '11:30 AM', at520)).toBe('Tomorrow');
  expect(api.dayChipFor(real, WORDS, new Date(2026, 8, 4, 0, 30), '12:30 AM', at520)).toBe('Tonight');
  expect(api.dayChipFor(real, WORDS, new Date(2026, 8, 4, 19, 0), '7 PM', new Date(2026, 8, 3, 20, 0, 0))).toBe('Tomorrow');
  expect(api.dayChipFor(real, WORDS, new Date(2026, 8, 3, 21, 0), '9 PM', at520)).toBe('Tonight');
  expect(api.dayChipFor(real, WORDS, new Date(2026, 8, 3, 17, 45), '5:45 PM', at520)).toBe('Tonight');
  // Tonight's plan at an hour already gone by is on no word.
  expect(api.dayChipFor(real, WORDS, new Date(2026, 8, 3, 17, 0), '5 PM', at520)).toBe('2026-09-03');
  const chip = api.dayChipFor(real, WORDS, new Date(2026, 8, 4, 11, 30), '11:30 AM', at520);
  const moved = api.resolveEditTime(real, chip, '5:45 PM', at520);
  expect([moved.getDate(), moved.getHours(), moved.getMinutes()]).toEqual([4, 17, 45]);
  // Tonight with an hour that has gone by shows as Tomorrow; any other pick keeps its day.
  expect(api.dayAfterHourPick(real, 'Tonight', '6 AM', at520)).toBe('Tomorrow');
  expect(api.dayAfterHourPick(real, 'Tonight', '5:10 PM', at520)).toBe('Tomorrow');
  expect(api.dayAfterHourPick(real, 'Tonight', '5:45 PM', at520)).toBe('Tonight');
  expect(api.dayAfterHourPick(real, 'Tonight', '9 PM', at520)).toBe('Tonight');
  expect(api.dayAfterHourPick(real, 'Tomorrow', '6 AM', at520)).toBe('Tomorrow');
  expect(api.dayAfterHourPick(real, '2026-09-12', '6 AM', at520)).toBe('2026-09-12');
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
  expect(src).toContain("import { dateKeyOf, hourChoicesWith, nightOf, onNightOf, timeChoiceOf, timeOfChoice } from '../lib/planTime';");
  // The day chip is found with the same resolver the save uses.
  expect(src).toMatch(/dayChoices\.find\(\(d\) => sameLocalDay\(resolveEventTime\(d, '11 PM', dawn\), night\)\s+&& sameLocalDay\(nightOf\(resolveEditTime\(resolveEventTime, d, hourLabel, now\)\), night\)\)/);
  // Every hour picked in the sheet goes through the one handler.
  expect(src).toContain('const next = editDayAfterHour(resolveEventTime, { day: timeEditDay, moved: timeDayMovedRef.current }, t);');
  expect(src).not.toMatch(/onClick=\{\(\) => setTimeEditHour\(t\)\}|onPick=\{setTimeEditHour\}/);
});

test('with the app\'s own days, a plan for tomorrow keeps its day through any hour picked', () => {
  const { resolveEventTime } = require('../lib/planTime');
  const start = src.indexOf('const DATE_KEY_RE');
  const block = src.slice(start, src.indexOf('};', src.indexOf('const dayChipFor')) + 2);
  const api = new Function('localeDate', 'timeOfChoice', 'timeChoiceOf', 'nightOf', 'onNightOf', 'dateKeyOf', `${block}; return { resolveEditTime, dayChipFor };`)(localeDate, timeOfChoice, timeChoiceOf, nightOf, onNightOf, dateKeyOf);
  const DAYS = ['Tonight', 'Tomorrow', 'This Weekend', 'Next Week'];
  const day = (d) => [d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()];
  // Tuesday Dec 22, 5:20 PM: plans for Wednesday morning, and for half past midnight.
  const tuesday = new Date(2026, 11, 22, 17, 20, 0);
  for (const [when, label] of [[new Date(2026, 11, 23, 11, 30), '11:30 AM'], [new Date(2026, 11, 23, 9, 0), '9 AM']]) {
    const chip = api.dayChipFor(resolveEventTime, DAYS, when, label, tuesday);
    expect(chip).toBe('Tomorrow');
    expect(day(api.resolveEditTime(resolveEventTime, chip, '5:45 PM', tuesday))).toEqual([11, 23, 17, 45]);
    expect(day(api.resolveEditTime(resolveEventTime, chip, '8 PM', tuesday))).toEqual([11, 23, 20, 0]);
  }
  expect(api.dayChipFor(resolveEventTime, DAYS, new Date(2026, 11, 22, 21, 0), '9 PM', tuesday)).toBe('Tonight');
  // Half past midnight is still that night's, and an evening hour picked next stays on it.
  expect(api.dayChipFor(resolveEventTime, DAYS, new Date(2026, 11, 23, 0, 30), '12:30 AM', tuesday)).toBe('Tonight');
  expect(day(api.resolveEditTime(resolveEventTime, 'Tonight', '5:45 PM', tuesday))).toEqual([11, 22, 17, 45]);
  // New Year's Eve at midnight, opened on its own day and saved as it was.
  const midnight = new Date(2027, 0, 1, 0, 0);
  expect(api.dayChipFor(resolveEventTime, DAYS, midnight, '12 AM', tuesday)).toBe('2026-12-31');
  expect(api.resolveEditTime(resolveEventTime, '2026-12-31', '12 AM', tuesday)).toEqual(midnight);
  // Ten past midnight: tonight's half past twelve is twenty minutes off, and five past has gone.
  const pastMidnight = new Date(2026, 11, 23, 0, 10, 0);
  expect(day(api.resolveEditTime(resolveEventTime, 'Tonight', '12:30 AM', pastMidnight))).toEqual([11, 23, 0, 30]);
  expect(day(api.resolveEditTime(resolveEventTime, 'Tonight', '12:05 AM', pastMidnight))).toEqual([11, 24, 0, 5]);
  expect(day(api.resolveEditTime(resolveEventTime, 'Tonight', '6:30 PM', new Date(2026, 11, 22, 18, 15)))).toEqual([11, 22, 18, 30]);
  expect(day(api.resolveEditTime(resolveEventTime, 'Tonight', '6:30 PM', new Date(2026, 11, 22, 18, 45)))).toEqual([11, 23, 18, 30]);
  // Sunday evening: next Saturday is not "This Weekend" from here, whatever the hour.
  const sunday = new Date(2026, 11, 20, 20, 0, 0);
  const saturday = api.dayChipFor(resolveEventTime, DAYS, new Date(2026, 11, 26, 19, 0), '7 PM', sunday);
  expect(saturday).toBe('2026-12-26');
  expect(day(api.resolveEditTime(resolveEventTime, saturday, '10 PM', sunday))).toEqual([11, 26, 22, 0]);
  // A weekday's "This Weekend" is Saturday at every hour.
  expect(api.dayChipFor(resolveEventTime, DAYS, new Date(2026, 11, 26, 11, 0), '11 AM', tuesday)).toBe('This Weekend');
  expect(api.dayChipFor(resolveEventTime, DAYS, new Date(2026, 11, 29, 21, 0), '9 PM', tuesday)).toBe('Next Week');
});

test('a day a gone hour moved comes back when the hour picked next is still ahead', () => {
  const { resolveEventTime } = require('../lib/planTime');
  const start = src.indexOf('const DATE_KEY_RE');
  const block = src.slice(start, src.indexOf('};', src.indexOf('const dayChipFor')) + 2);
  const { editDayAfterHour } = new Function('localeDate', 'timeOfChoice', 'timeChoiceOf', 'nightOf', 'onNightOf', `${block}; return { editDayAfterHour };`)(localeDate, timeOfChoice, timeChoiceOf, nightOf, onNightOf);
  // Tuesday Dec 22, 6:10 PM, on a plan for tonight: the hour wheel passes 6 on its way to 6:30.
  const at610 = new Date(2026, 11, 22, 18, 10, 0);
  const passed = editDayAfterHour(resolveEventTime, { day: 'Tonight', moved: false }, '6 PM', at610);
  expect(passed).toEqual({ day: 'Tomorrow', moved: true });
  expect(editDayAfterHour(resolveEventTime, passed, '6:30 PM', at610)).toEqual({ day: 'Tonight', moved: false });
  expect(editDayAfterHour(resolveEventTime, passed, '8 PM', at610)).toEqual({ day: 'Tonight', moved: false });
  // An hour that has gone as well keeps tomorrow, still as a day nobody tapped.
  expect(editDayAfterHour(resolveEventTime, passed, '5 PM', at610)).toEqual({ day: 'Tomorrow', moved: true });
  // A Tomorrow the person tapped stays, and so does any other day.
  expect(editDayAfterHour(resolveEventTime, { day: 'Tomorrow', moved: false }, '6:30 PM', at610)).toEqual({ day: 'Tomorrow', moved: false });
  expect(editDayAfterHour(resolveEventTime, { day: 'Next Week', moved: false }, '6 AM', at610)).toEqual({ day: 'Next Week', moved: false });
  expect(editDayAfterHour(resolveEventTime, { day: '2026-12-26', moved: false }, '6 AM', at610)).toEqual({ day: '2026-12-26', moved: false });
  // Tapping a day, and opening the editor, forget the move.
  expect(src).toMatch(/const pickTimeEditDay = \(d\) => \{\s+timeDayMovedRef\.current = false;\s+setTimeEditDay\(d\);/);
  expect(src).toMatch(/onClick=\{\(\) => pickTimeEditDay\(d\)\}/);
  expect(src).not.toMatch(/onClick=\{\(\) => setTimeEditDay\(d\)\}/);
  expect(src).toMatch(/timeDayMovedRef\.current = false;\s+setShowTimeEditor\(flock\.id\);/);
});
