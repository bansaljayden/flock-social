/**
 * resolveEventTime in lib/planTime.js turns a day chip and an hour chip into the instant a plan is
 * saved at.
 */

const { resolveEventTime } = require('../lib/planTime');

// Saturday 14 and Sunday 15 November 2026, on this machine's clock.
const at = (day, h, m = 0) => new Date(2026, 10, day, h, m);
const dayOf = (d) => [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()];

test('Saturday evening, an earlier hour: Sunday of the same weekend', () => {
  expect(dayOf(resolveEventTime('This Weekend', '6 PM', at(14, 20)))).toEqual([2026, 10, 15, 18]);
});

test('Saturday, the hour still ahead: tonight', () => {
  expect(dayOf(resolveEventTime('This Weekend', '9 PM', at(14, 20)))).toEqual([2026, 10, 14, 21]);
});

test('Sunday, the hour still ahead: today; past it: next Saturday', () => {
  expect(dayOf(resolveEventTime('This Weekend', '9 PM', at(15, 20)))).toEqual([2026, 10, 15, 21]);
  expect(dayOf(resolveEventTime('This Weekend', '6 PM', at(15, 20)))).toEqual([2026, 10, 21, 18]);
});

test('a weekday: the coming Saturday', () => {
  expect(dayOf(resolveEventTime('This Weekend', '9 PM', at(11, 10)))).toEqual([2026, 10, 14, 21]);
});
