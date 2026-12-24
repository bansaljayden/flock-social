/** Its order, what is still coming up, and the add form. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import CalendarScreen from '../screens/CalendarScreen';
import { dayAndTime, hasStarted, inDayOrder, minutesOf } from '../lib/planDay';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

describe('reading a time', () => {
  test.each([
    ['8:00 PM', 1200], ['8:00\u202fPM', 1200], ['12:15 AM', 15], ['12:00 PM', 720], ['20:30', 1230],
    ['TBD', null], ['', null], [undefined, null], ['13:00 PM', null], ['25:00', null], ['8:75 PM', null],
  ])('%s', (time, minutes) => {
    expect(minutesOf({ time })).toBe(minutes);
  });

  test("a flock's own clock time wins over a label in the phone's language", () => {
    expect(minutesOf({ time: '午後8:00', minutes: 1200 })).toBe(1200);
    expect(minutesOf({ time: '0:00', minutes: 0 })).toBe(0);
  });
});

test('a day is listed in clock order, with the untimed at the end in the order they came', () => {
  const day = [
    { id: 'a', time: 'TBD' },
    { id: 'b', time: '10:00 PM' },
    { id: 'c', time: '' },
    { id: 'd', time: '8:00 PM' },
    { id: 'flock', time: '6 Uhr', minutes: 18 * 60 },
  ];
  expect(inDayOrder(day).map((e) => e.id)).toEqual(['flock', 'd', 'b', 'a', 'c']);
  expect(day[0].id).toBe('a');
});

test('what has started is not coming up, and no time is never past', () => {
  const now = new Date(2026, 11, 16, 20, 0);
  expect(hasStarted({ time: '7:59 PM' }, now)).toBe(true);
  expect(hasStarted({ time: '8:00 PM' }, now)).toBe(false);
  expect(hasStarted({ time: 'TBD' }, now)).toBe(false);
});

test('a day with no time is said alone', () => {
  expect(dayAndTime('Today', { time: '8:00 PM' })).toBe('Today at 8:00 PM');
  expect(dayAndTime('Today', { time: 'TBD' })).toBe('Today');
  expect(dayAndTime('Fri', { time: '' })).toBe('Fri');
});

/* ── The screen ─────────────────────────────────────────────────────────── */
const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nothing = () => null;

const Plans = ({ events = [], day, open = false, onRemember = () => {} }) => {
  const [showAddEvent, setShowAddEvent] = React.useState(open);
  const [calendarMonth, setCalendarMonth] = React.useState(day);
  const [selectedDate, setSelectedDate] = React.useState(day);
  const [feedScroll] = React.useState({ calendar: { ref: onRemember, onScroll: () => {} } });
  return (
    <CalendarScreen
      EmptyMark={nothing}
      ListSkeleton={nothing}
      SearchInputLocal={({ initialValue, onCommit, ...rest }) => <input {...rest} defaultValue={initialValue} />}
      BottomNav={nothing}
      SafetyButton={nothing}
      addEventToCalendar={() => {}}
      calendarError=""
      calendarLoading={false}
      calendarMonth={calendarMonth}
      closeEventForm={() => setShowAddEvent(false)}
      colors={{}}
      confirmClick={() => {}}
      calendarEdit={null}
      feedScroll={feedScroll}
      flocksError=""
      flocksLoading={false}
      formatDateStr={keyOf}
      getDaysInMonth={(d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()}
      getEventsForDate={(key) => inDayOrder(events.filter((e) => e.date === key))}
      getFirstDayOfMonth={(d) => new Date(d.getFullYear(), d.getMonth(), 1).getDay()}
      isDark={false}
      liveWeather={null}
      loadCalendar={() => {}}
      loadFlocks={() => {}}
      newEventCategory="social"
      newEventTime=""
      newEventTitle=""
      newEventVenue=""
      removeCalendarEvent={() => {}}
      selectedDate={selectedDate}
      setCalendarMonth={setCalendarMonth}
      setCurrentScreen={() => {}}
      setCurrentTab={() => {}}
      setNewEventCategory={() => {}}
      setNewEventTime={() => {}}
      setNewEventTitle={() => {}}
      setNewEventVenue={() => {}}
      setSelectedDate={setSelectedDate}
      setSelectedFlockId={() => {}}
      setShowAddEvent={setShowAddEvent}
      showAddEvent={showAddEvent}
      styles={{ card: {}, input: {} }}
      weatherForecast={[]}
    />
  );
};

// December 2026 starts on a Tuesday; the 16th is in the week of the 13th.
const DAY = new Date(2026, 11, 16, 12, 0);
const dayButtons = () => screen.getAllByRole('button')
  .map((b) => b.getAttribute('aria-label') || '')
  .filter((name) => /^\d+(,|$)/.test(name))
  .map((name) => Number.parseInt(name, 10));

test('Add opens the form ahead of the day\'s events, and the month folds to that week', () => {
  render(<Plans day={DAY} events={[{ id: 1, title: 'Dinner', venue: 'TBD', date: '2026-12-16', time: '8:00 PM' }]} />);
  expect(dayButtons()).toHaveLength(31);

  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  const title = screen.getByRole('textbox', { name: 'Event title' });
  expect(title.compareDocumentPosition(screen.getAllByText('Dinner')[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(dayButtons()).toEqual([13, 14, 15, 16, 17, 18, 19]);

  fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
  expect(dayButtons()).toHaveLength(31);
  fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(dayButtons()).toHaveLength(31);
});

test('Add from another month comes back to the month of the day it adds to', () => {
  render(<Plans day={DAY} />);
  fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
  expect(screen.getByRole('heading', { name: 'January' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(screen.getByRole('heading', { name: 'December' })).toBeTruthy();
});

test('an empty day does not sit under the open form, and the box still remembers its place', () => {
  const remember = jest.fn();
  const { unmount } = render(<Plans day={DAY} open onRemember={remember} />);
  expect(screen.queryByText('Nothing on this day')).toBeNull();
  // One attach however often the screen redraws: a second one would put the
  // scroll back under the person's finger.
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText('Nothing on this day')).toBeTruthy();
  expect(remember).toHaveBeenCalledTimes(1);
  unmount();
  expect(remember).toHaveBeenLastCalledWith(null);
});

describe('what scrolls', () => {
  const size = { w: window.innerWidth, h: window.innerHeight };
  const sizeTo = (w, h) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: h });
  };
  afterEach(() => sizeTo(size.w, size.h));
  const scroller = () => document.querySelectorAll('[data-kb-scroll]');
  const monthScrolls = () => {
    expect(scroller()).toHaveLength(1);
    const box = scroller()[0];
    expect(box.style.overflowY).toBe('auto');
    expect(box.contains(screen.getByRole('button', { name: 'Add' }))).toBe(true);
    return box.contains(screen.getByRole('heading', { level: 1 }));
  };

  test('a tall screen keeps the month in place over the day', () => {
    sizeTo(390, 844);
    render(<Plans day={DAY} />);
    expect(monthScrolls()).toBe(false);
  });

  test('a short one scrolls as one page, and that page is the box whose place is remembered', () => {
    sizeTo(320, 568);
    const remember = jest.fn();
    render(<Plans day={DAY} onRemember={remember} />);
    expect(monthScrolls()).toBe(true);
    expect(remember).toHaveBeenCalledTimes(1);
    expect(remember).toHaveBeenCalledWith(scroller()[0]);
  });

  test('the keyboard shortens the window and moves nothing; turning the phone does', () => {
    sizeTo(390, 844);
    render(<Plans day={DAY} open />);
    sizeTo(390, 500);
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(scroller()[0].contains(screen.getByRole('heading', { level: 1 }))).toBe(false);
    sizeTo(844, 390);
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(scroller()).toHaveLength(1);
    expect(scroller()[0].contains(screen.getByRole('heading', { level: 1 }))).toBe(true);
  });
});

/* ── App.js ─────────────────────────────────────────────────────────────── */
test('a list read before an add, a change or a remove does not replace it', () => {
  expect(APP).toMatch(/if \(calendarWritesRef\.current !== writes\) return read\(\);/);
  expect(APP).toMatch(/\.\.\.prev\.filter\(e => typeof e\.id !== 'number'\)\]\);/);
  expect(APP.match(/calendarWritesRef\.current \+= 1;/g)).toHaveLength(9);
});

test('removing an event that is already gone leaves it gone', () => {
  const at = APP.indexOf('const deleteSavedCalendarEvent');
  expect(APP.slice(at, at + 900)).toMatch(/if \(err\?\.status === 404\) return;\s+setCalendarEvents\(prev => \(prev\.some/);
});

test('Plans opened on a later day opens on that day, unless another was picked', () => {
  expect(APP).toMatch(/if \(selectedDate\.toDateString\(\) === opened\.toDateString\(\)\) \{\s+setSelectedDate\(now\);\s+setCalendarMonth\(now\);/);
});
