/** A plan's time as a chip label, and the control that picks any time from the clock. */
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');

jest.mock('../services/haptics', () => ({ hapticSelection: jest.fn() }));

const { timeOfChoice, timeChoiceOf, hourSaid, hourChoicesWith, choiceOfClock, clockOfChoice, hourGoneAt, nightOf, onNightOf, resolveEventTime, whenSaidIn } = require('../lib/planTime');
const { AnotherTime, FLOCK_HOUR_CHOICES } = require('../components/ui/FormBits');

afterEach(cleanup);

test('a choice reads as an hour and minutes, morning or evening', () => {
  expect(timeOfChoice('9 PM')).toEqual({ h: 21, min: 0 });
  expect(timeOfChoice('10 AM')).toEqual({ h: 10, min: 0 });
  expect(timeOfChoice('5:30 PM')).toEqual({ h: 17, min: 30 });
  expect(timeOfChoice('12 AM')).toEqual({ h: 0, min: 0 });
  expect(timeOfChoice('12:15 PM')).toEqual({ h: 12, min: 15 });
  expect(timeOfChoice('soon')).toEqual({ h: 21, min: 0 });
});

test('a time is written the way the chips are', () => {
  expect(timeChoiceOf(new Date(2026, 8, 4, 21, 0))).toBe('9 PM');
  expect(timeChoiceOf(new Date(2026, 8, 4, 10, 0))).toBe('10 AM');
  expect(timeChoiceOf(new Date(2026, 8, 4, 17, 30))).toBe('5:30 PM');
  expect(timeChoiceOf(new Date(2026, 8, 4, 0, 5))).toBe('12:05 AM');
});

test('noon and midnight are said as words, and no other time is', () => {
  expect(['12 PM', '12 AM', '12:30 PM', '9 PM', null].map(hourSaid)).toEqual(['Noon', 'Midnight', '12:30 PM', '9 PM', null]);
});

test('the clock picker value and the choice turn into each other', () => {
  expect(choiceOfClock('17:30')).toBe('5:30 PM');
  expect(choiceOfClock('10:00')).toBe('10 AM');
  expect(choiceOfClock('00:05')).toBe('12:05 AM');
  expect(choiceOfClock('12:00')).toBe('12 PM');
  expect(choiceOfClock('17:30:00')).toBe('5:30 PM');
  expect(choiceOfClock('')).toBeNull();
  expect(choiceOfClock('25:00')).toBeNull();
  expect(clockOfChoice('5:30 PM')).toBe('17:30');
  expect(clockOfChoice('10 AM')).toBe('10:00');
  expect(clockOfChoice('12 AM')).toBe('00:00');
  expect(clockOfChoice('9 PM')).toBe('21:00');
  expect(clockOfChoice('soon')).toBe('');
  expect(clockOfChoice(null)).toBe('');
  for (const label of ['7 AM', '11:45 AM', '12 PM', '4:05 PM', '11 PM', '1:30 AM']) {
    expect(choiceOfClock(clockOfChoice(label))).toBe(label);
  }
});

test('a time of the person\'s own sits among the chips in clock order', () => {
  expect(hourChoicesWith(FLOCK_HOUR_CHOICES, '10 AM')).toEqual(['10 AM', ...FLOCK_HOUR_CHOICES]);
  expect(hourChoicesWith(FLOCK_HOUR_CHOICES, '5:30 PM')).toEqual(['5:30 PM', ...FLOCK_HOUR_CHOICES]);
  expect(hourChoicesWith(FLOCK_HOUR_CHOICES, '7:30 PM')).toEqual(['7 PM', '7:30 PM', '8 PM', '9 PM', '10 PM', '11 PM']);
  expect(hourChoicesWith(FLOCK_HOUR_CHOICES, '12:30 AM')).toEqual([...FLOCK_HOUR_CHOICES, '12:30 AM']);
  expect(hourChoicesWith(FLOCK_HOUR_CHOICES, '9 PM')).toBe(FLOCK_HOUR_CHOICES);
  expect(hourChoicesWith(FLOCK_HOUR_CHOICES, null)).toBe(FLOCK_HOUR_CHOICES);
});

describe('an hour past midnight is the end of the day it is picked with', () => {
  const at = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];
  // Thursday, December 24, 5 PM.
  const now = new Date(2026, 11, 24, 17, 0);

  test('New Year\'s Eve at midnight is the midnight that ends it', () => {
    expect(at(resolveEventTime('2026-12-31', '12 AM', now))).toEqual([2027, 1, 1, 0, 0]);
    expect(at(resolveEventTime('2026-12-31', '1:30 AM', now))).toEqual([2027, 1, 1, 1, 30]);
    expect(at(resolveEventTime('2026-12-31', '11:59 PM', now))).toEqual([2026, 12, 31, 23, 59]);
    // From 4 AM an hour is the morning of its own day.
    expect(at(resolveEventTime('2026-12-31', '4 AM', now))).toEqual([2026, 12, 31, 4, 0]);
    expect(at(resolveEventTime('2026-12-31', '10 AM', now))).toEqual([2026, 12, 31, 10, 0]);
  });

  test('so is every word for a day', () => {
    expect(at(resolveEventTime('Tonight', '12 AM', now))).toEqual([2026, 12, 25, 0, 0]);
    expect(at(resolveEventTime('Tomorrow', '12 AM', now))).toEqual([2026, 12, 26, 0, 0]);
    expect(at(resolveEventTime('This Weekend', '1 AM', now))).toEqual([2026, 12, 27, 1, 0]);
    expect(at(resolveEventTime('Next Week', '2 AM', now))).toEqual([2027, 1, 1, 2, 0]);
    // A Saturday and a Sunday keep their own night.
    expect(at(resolveEventTime('This Weekend', '1 AM', new Date(2026, 11, 26, 20, 0)))).toEqual([2026, 12, 27, 1, 0]);
    expect(at(resolveEventTime('This Weekend', '1 AM', new Date(2026, 11, 27, 20, 0)))).toEqual([2026, 12, 28, 1, 0]);
  });

  test('after midnight, tonight is still this night while its hour is ahead', () => {
    const late = new Date(2027, 0, 1, 0, 20);
    expect(at(resolveEventTime('Tonight', '1 AM', late))).toEqual([2027, 1, 1, 1, 0]);
    expect(at(resolveEventTime('Tonight', '12 AM', late))).toEqual([2027, 1, 2, 0, 0]);
    expect(at(resolveEventTime('Tonight', '9 PM', late))).toEqual([2027, 1, 1, 21, 0]);
  });

  test('a small hour has never gone by for tonight, and a form shows a time on its own night', () => {
    expect(hourGoneAt('12 AM', now)).toBe(false);
    expect(hourGoneAt('3:59 AM', now)).toBe(false);
    expect(hourGoneAt('4 AM', now)).toBe(true);
    expect(hourGoneAt('5 PM', now)).toBe(true);
    expect(hourGoneAt('5:01 PM', now)).toBe(false);
    for (const [h, min] of [[0, 0], [3, 59], [4, 0], [12, 0], [23, 59]]) {
      const t = onNightOf(new Date(2026, 11, 31), h, min);
      expect(at(nightOf(t))).toEqual([2026, 12, 31, 0, 0]);
      expect([t.getHours(), t.getMinutes()]).toEqual([h, min]);
    }
  });
});

describe("the day and hour a plan's name says", () => {
  // A Tuesday morning.
  const now = new Date(2026, 11, 22, 11, 30);
  test.each([
    ['Dinner Friday', '2026-12-25', ''],
    ['Dinner Friday at 7', '2026-12-25', '7 PM'],
    ['dinner at 7:30, friday', '2026-12-25', '7:30 PM'],
    ['Friday 7 p.m.', '2026-12-25', '7 PM'],
    ['Party @9', '', '9 PM'],
    ['Bowling tonight', 'Tonight', ''],
    ['Bowling tomorrow at 8', 'Tomorrow', '8 PM'],
    ['Ski trip this weekend', 'This Weekend', ''],
    ['Poker next week', 'Next Week', ''],
    ['Tuesday trivia', '2026-12-22', ''],
    ['Tuesday run 10am', '2026-12-29', '10 AM'],
    ['Movie 10:15am', 'Tomorrow', '10:15 AM'],
    ['Brunch Sunday at 11', '2026-12-27', '11 AM'],
    ['Lunch at 12', '', '12 PM'],
    ['Lunch today at 1', 'Tonight', '1 PM'],
    ['NYE', '2026-12-31', ''],
    ['New Years party at 9', '2026-12-31', '9 PM'],
    ["New Year\u2019s Eve", '2026-12-31', ''],
    ['NYE 9-2am', '2026-12-31', '9 PM'],
    ['NYE 9 - 2am', '2026-12-31', '9 PM'],
    ['NYE 9pm-2am', '2026-12-31', '9 PM'],
    ["New Year's Eve party till 2am", '2026-12-31', ''],
    ["New Year's Eve party 'til 2am", '2026-12-31', ''],
    ["New Year's Day hike", '2027-01-01', ''],
    ['New Year\u2019s Day brunch at 11', '2027-01-01', '11 AM'],
    ['new years day bowling', '2027-01-01', ''],
    ['Party at 9 until 2am', '', '9 PM'],
    ['Party at 9:30 (till 1am)', '', '9:30 PM'],
    ['Bowling 7to9pm', '', '7 PM'],
    ['Bowling 7 to 9pm', '', '7 PM'],
    ['Bowling 7-7:30pm', '', '7 PM'],
    ['Brunch Sunday 11-2pm', '2026-12-27', '11 AM'],
    ['Dinner 7pm, club 10-2am', '', '7 PM'],
    ['Party of 8 - 9pm', '', '9 PM'],
    ['Dec 5 - 9pm', '', '9 PM'],
    ['Dinner - 9pm', '', '9 PM'],
  ])('%s', (name, day, hour) => {
    expect(whenSaidIn(name, now)).toEqual({ day, hour });
  });

  test.each(['', 'Bowling', 'TGI Fridays', "TGI Friday's", 'Ruby Tuesday', 'Dinner next Friday', 'Burgers at 5 Guys', 'Party at 12', 'Maya turns 17'])('%s says neither', (name) => {
    expect(whenSaidIn(name, now)).toEqual({ day: '', hour: '' });
  });

  test("New Year's Eve is a day only in December, and New Year's Day then and on the day itself", () => {
    const on = (name, ...at) => whenSaidIn(name, new Date(...at));
    expect(on('New Years party', 2026, 6, 1, 12, 0)).toEqual({ day: '', hour: '' });
    expect(on("New Year's Day hike", 2026, 6, 1, 12, 0)).toEqual({ day: '', hour: '' });
    expect(on("New Year's Day hike", 2026, 11, 31, 23, 50).day).toBe('2027-01-01');
    expect(on("New Year's Day hike", 2027, 0, 1, 0, 20).day).toBe('2027-01-01');
    expect(on("New Year's Day hike", 2027, 0, 2, 9, 0).day).toBe('');
  });
});

test('Another time opens on the time in hand and answers with a choice', () => {
  const onPick = jest.fn();
  render(React.createElement(AnotherTime, { value: '9 PM', onPick }));
  const field = screen.getByLabelText('Pick another time');
  expect(field.type).toBe('time');
  expect(field.value).toBe('21:00');
  expect(field.closest('label').textContent).toBe('Another time');
  expect(field.closest('label').className).toBe('hit44');
  fireEvent.change(field, { target: { value: '10:30' } });
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(onPick).toHaveBeenCalledWith('10:30 AM');
});

test('a cleared field picks nothing', () => {
  const onPick = jest.fn();
  render(React.createElement(AnotherTime, { value: '5:30 PM', onPick }));
  const field = screen.getByLabelText('Pick another time');
  expect(field.value).toBe('17:30');
  fireEvent.change(field, { target: { value: '' } });
  expect(onPick).not.toHaveBeenCalled();
});

describe('a desktop browser that opens no clock for a time box', () => {
  const realMatchMedia = window.matchMedia;
  const pointer = (fine) => { window.matchMedia = (q) => ({ matches: fine && /pointer: fine/.test(q), media: q }); };
  afterEach(() => { window.matchMedia = realMatchMedia; });

  test('shows the box while it has the keyboard, in place of the words', () => {
    pointer(true);
    render(React.createElement(AnotherTime, { value: '9 PM', onPick: jest.fn() }));
    const field = screen.getByLabelText('Pick another time');
    const words = screen.getByText('Another time');
    expect(field.style.opacity).toBe('0');
    expect(words.style.visibility).toBe('visible');
    fireEvent.focus(field);
    expect(field.style.opacity).toBe('1');
    expect(words.style.visibility).toBe('hidden');
    fireEvent.blur(field);
    expect(field.style.opacity).toBe('0');
    expect(words.style.visibility).toBe('visible');
  });

  test('a phone keeps the words, its own clock covers the box', () => {
    pointer(false);
    render(React.createElement(AnotherTime, { value: '9 PM', onPick: jest.fn() }));
    const field = screen.getByLabelText('Pick another time');
    fireEvent.focus(field);
    expect(field.style.opacity).toBe('0');
    expect(screen.getByText('Another time').style.visibility).toBe('visible');
  });
});
