/** Changing an event saved on Plans: what the form opens with, and what it sends. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import CalendarScreen from '../screens/CalendarScreen';
import { categoryOf, inkOf } from '../lib/eventCategory';
import { clockOf, inDayOrder, typedDay } from '../lib/planDay';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const LIGHT = { navy: '#1e293b', foodText: '#9a3412', nightlife: '#1a3a5c', music: '#2d5a87' };

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nothing = () => null;

// App.js's side of the form, with the saves answered by hand.
const Plans = ({ events, saves }) => {
  const [calendarMonth, setCalendarMonth] = React.useState(new Date(2026, 11, 16));
  const [selectedDate, setSelectedDate] = React.useState(new Date(2026, 11, 16));
  const [showAddEvent, setShowAddEvent] = React.useState(false);
  const [calendarEdit, setCalendarEdit] = React.useState(null);
  const [title, setTitle] = React.useState('');
  const [venue, setVenue] = React.useState('');
  const [date, setDate] = React.useState('');
  const [time, setTime] = React.useState('');
  const [category, setCategory] = React.useState('social');
  const [feedScroll] = React.useState({ calendar: { ref: nothing, onScroll: nothing } });
  const closeEventForm = () => { setShowAddEvent(false); setCalendarEdit(null); setTitle(''); setVenue(''); setTime(''); };
  return (
    <CalendarScreen
      EmptyMark={nothing}
      ListSkeleton={nothing}
      SearchInputLocal={({ initialValue, onCommit, ...rest }) => <input {...rest} value={initialValue} onChange={(e) => onCommit(e.target.value)} />}
      BottomNav={nothing}
      SafetyButton={nothing}
      addEventToCalendar={nothing}
      calendarError=""
      calendarLoading={false}
      calendarMonth={calendarMonth}
      closeEventForm={closeEventForm}
      colors={LIGHT}
      confirmClick={nothing}
      calendarEdit={calendarEdit}
      feedScroll={feedScroll}
      flocksError=""
      flocksLoading={false}
      formatDateStr={keyOf}
      getDaysInMonth={(d) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()}
      getEventsForDate={(key) => inDayOrder(events.filter((e) => e.date === key))}
      getFirstDayOfMonth={(d) => new Date(d.getFullYear(), d.getMonth(), 1).getDay()}
      isDark={false}
      liveWeather={null}
      loadCalendar={nothing}
      loadFlocks={nothing}
      newEventCategory={category}
      newEventDate={date}
      newEventTime={time}
      newEventTitle={title}
      newEventVenue={venue}
      removeCalendarEvent={nothing}
      saveCalendarEvent={(event, fields) => new Promise((done) => saves.push({ event, fields, done }))}
      selectedDate={selectedDate}
      setCalendarMonth={setCalendarMonth}
      setCurrentScreen={nothing}
      setCurrentTab={nothing}
      setCalendarEdit={setCalendarEdit}
      setNewEventCategory={setCategory}
      setNewEventDate={setDate}
      setNewEventTime={setTime}
      setNewEventTitle={setTitle}
      setNewEventVenue={setVenue}
      setSelectedDate={setSelectedDate}
      setSelectedFlockId={nothing}
      setShowAddEvent={setShowAddEvent}
      showAddEvent={showAddEvent}
      styles={{ card: {}, input: {} }}
      weatherForecast={[]}
    />
  );
};

const DINNER = { id: 7, title: 'Dinner', venue: 'TBD', date: '2026-12-16', time: '8:00 PM', color: '#fb923c' };
const open = (events = [DINNER]) => {
  const saves = [];
  render(<Plans events={events} saves={saves} />);
  fireEvent.click(screen.getByRole('button', { name: `Edit ${events[0].title}` }));
  return saves;
};
const button = (name) => screen.getByRole('button', { name });
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test('the form opens on the event as it is saved', () => {
  open();
  expect(screen.getByText('Edit event')).toBe(document.activeElement);
  expect(screen.getByLabelText('Event title').value).toBe('Dinner');
  expect(screen.getByLabelText('Venue (optional)').value).toBe('');
  expect(screen.getByLabelText('Day').value).toBe('2026-12-16');
  expect(screen.getByLabelText('Time').value).toBe('20:00');
  // Added in dark mode: the shade is still its category.
  expect(button('Dining').getAttribute('aria-pressed')).toBe('true');
});

test('Save sends the whole event once, and waits for the answer', async () => {
  const saves = open();
  type('Event title', 'Late dinner');
  type('Time', '21:30');
  type('Day', '2027-01-03');
  expect(screen.getByRole('heading', { name: 'January' })).toBeTruthy();
  fireEvent.click(button('Save'));
  fireEvent.click(button('Saving…'));
  expect(saves).toHaveLength(1);
  expect(saves[0].event.id).toBe(7);
  expect({ ...saves[0].fields, time: saves[0].fields.time.replace('\u202f', ' ') })
    .toEqual({ title: 'Late dinner', venue: 'TBD', date: '2027-01-03', time: '9:30 PM', color: '#9a3412' });
  await act(async () => { saves[0].done(); });
  expect(button('Save').disabled).toBe(false);
});

test('a time nobody touched keeps its own words', () => {
  const saves = open([{ ...DINNER, time: 'after the game' }]);
  expect(screen.getByLabelText('Time').value).toBe('');
  type('Event title', 'Pizza');
  fireEvent.click(button('Save'));
  expect(saves[0].fields.time).toBe('after the game');
});

test('a day tapped on the calendar moves the event there, and Cancel goes back to its day', () => {
  open();
  fireEvent.click(button('18'));
  expect(screen.getByLabelText('Day').value).toBe('2026-12-18');
  type('Day', '2027-02-09');
  expect(screen.getByRole('heading', { name: 'February' })).toBeTruthy();
  fireEvent.click(button('Cancel'));
  expect(screen.getByRole('heading', { name: 'December' })).toBeTruthy();
  expect(button(/^16, has plans/).getAttribute('aria-pressed')).toBe('true');
});

test('half a date cannot be saved, and does not move the calendar', () => {
  open();
  for (const typed of ['', '0202-12-16']) {
    type('Day', typed);
    expect(button('Save').disabled).toBe(true);
    expect(screen.getByRole('heading', { name: 'December' })).toBeTruthy();
  }
});

test('one form at a time, and none for an event still being added', () => {
  const saves = [];
  const { unmount } = render(<Plans events={[{ ...DINNER, id: 'tmp-1' }]} saves={saves} />);
  expect(screen.queryByRole('button', { name: 'Edit Dinner' })).toBeNull();
  expect(button('Remove Dinner')).toBeTruthy();
  unmount();

  open([DINNER, { ...DINNER, id: 8, title: 'Drinks', time: '10:00 PM' }]);
  expect(screen.queryByRole('button', { name: 'Edit Drinks' })).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
  expect(screen.getByText('New event')).toBeTruthy();
  expect(screen.getByLabelText('Event title').value).toBe('');
  expect(screen.queryByLabelText('Day')).toBeNull();
});

test('the clock and the day a field can hold', () => {
  expect(clockOf({ time: '8:05 PM' })).toBe('20:05');
  expect(clockOf({ time: '12:00 AM' })).toBe('00:00');
  expect(clockOf({ time: 'TBD' })).toBe('');
  expect(keyOf(typedDay('2026-12-16'))).toBe('2026-12-16');
  for (const bad of ['', '2026-02-30', '0202-12-16', undefined]) expect(typedDay(bad)).toBeNull();
});

test('a saved colour is drawn in the theme on screen', () => {
  const palette = (name) => {
    const at = APP.indexOf(`const ${name} = {`);
    const body = APP.slice(at, APP.indexOf('\n};', at));
    return Object.fromEntries([...body.matchAll(/^ {2}(\w+): '(#\w+)'/gm)].map((m) => [m[1], m[2]]));
  };
  const [light, dark] = [palette('colorsLight'), palette('colorsDark')];
  for (const key of ['navy', 'foodText', 'nightlife', 'music']) {
    expect(inkOf(dark[key], light)).toBe(light[key]);
    expect(inkOf(light[key], dark)).toBe(dark[key]);
  }
  // The two older palettes' shades, as rows saved before them still carry.
  expect(['#0d2847', '#e2e8f0', '#F97316'].map(categoryOf)).toEqual(['social', 'social', 'dining']);
  expect(inkOf('#123456', light)).toBe('#123456');
  expect(inkOf(null, light)).toBe(light.navy);
  expect(APP).toContain('color: inkOf(e.color, colors)');
});
