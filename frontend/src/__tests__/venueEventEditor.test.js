/**
 * Events now show on the venue card, but only with a calendar date the card can put in
 * order and retire once it has passed.
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { EventModal } from '../App';
import { localDayString } from '../lib/venueEvents';

const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const DASH = read('screens', 'VenueDashboard.js');

const colors = { creamDark: '#e5e0d8', navy: '#0d2847', navyBg: '#0d2847', redText: '#b91c1c' };

const dayFromNow = (n) => {
  const now = new Date();
  return localDayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
};

const mount = (over = {}) => {
  const onSave = jest.fn().mockResolvedValue(undefined);
  render(<EventModal editing={null} onSave={onSave} onCancel={() => {}} colors={colors} {...over} />);
  return { onSave };
};
const dateInput = () => screen.getByLabelText('Event date');
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pick = (value) => fireEvent.change(dateInput(), { target: { value } });

describe('the date is a date', () => {
  test('a calendar picker from today through a year on', () => {
    mount();
    const input = dateInput();
    expect(input.getAttribute('type')).toBe('date');
    expect(input.getAttribute('min')).toBe(dayFromNow(0));
    expect(input.getAttribute('max')).toBe(dayFromNow(365));
  });

  test('a new event needs a title and a date before Create works, and saves the date it was given', async () => {
    const { onSave } = mount();
    const create = screen.getByRole('button', { name: 'Create' });
    expect(create.disabled).toBe(true);
    type('Event title', 'Live jazz');
    expect(create.disabled).toBe(true);
    pick(dayFromNow(4));
    type('Event time', '21:00');
    expect(create.disabled).toBe(false);
    await act(async () => { fireEvent.click(create); });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: 'Live jazz', date: dayFromNow(4), time: '9 PM' });
  });

  test('a date typed before today or past a year is refused with the reason, and Create stays off', () => {
    mount();
    type('Event title', 'Live jazz');
    pick(dayFromNow(-1));
    expect(screen.getByRole('alert').textContent).toBe('Pick today or a later date.');
    expect(screen.getByRole('button', { name: 'Create' }).disabled).toBe(true);
    pick(dayFromNow(400));
    expect(screen.getByRole('alert').textContent).toBe('Pick a date within the next year.');
    pick(dayFromNow(2));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Create' }).disabled).toBe(false);
  });
});

describe('an older event, typed as words', () => {
  const OLD = { id: 4, title: 'Quiz', date: 'this Friday', time: 'doors 9', capacity: 40 };

  test('shows its words, and a retitle does not erase them', async () => {
    const { onSave } = mount({ editing: OLD });
    expect(dateInput().value).toBe('');
    expect(screen.getByText('You wrote “this Friday”. Pick the date on the calendar so people can see this event.')).toBeTruthy();
    type('Event title', 'Quiz night');
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save.disabled).toBe(false);
    await act(async () => { fireEvent.click(save); });
    const sent = onSave.mock.calls[0][0];
    expect(sent.title).toBe('Quiz night');
    // undefined: the request leaves the date out and the server keeps it.
    expect(sent.date).toBeUndefined();
    expect(JSON.stringify({ eventDate: sent.date })).toBe('{}');
  });

  test('a picked date replaces the words and puts the event on the card', async () => {
    const { onSave } = mount({ editing: OLD });
    pick(dayFromNow(3));
    expect(screen.queryByText(/You wrote “this Friday”/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
    expect(onSave.mock.calls[0][0].date).toBe(dayFromNow(3));
  });
});

describe('the time is a time', () => {
  const day = () => dayFromNow(3);
  const at = () => screen.getByLabelText('Event time');
  const saved = async (onSave) => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
    return onSave.mock.calls[0][0].time;
  };

  test('picked off the clock, and kept the way the card and older phones say it', async () => {
    const { onSave } = mount({ editing: { id: 9, title: 'Quiz', date: day(), time: '7:30 PM' } });
    expect([at().getAttribute('type'), at().value]).toEqual(['time', '19:30']);
    type('Event time', '18:00');
    expect(at().value).toBe('18:00');
    expect(await saved(onSave)).toBe('6 PM');
  });

  test('one kept as a clock time opens on it', () => {
    mount({ editing: { id: 9, title: 'Quiz', date: day(), time: '20:00' } });
    expect(at().value).toBe('20:00');
  });

  test('words typed before stay until a time is picked', async () => {
    const { onSave } = mount({ editing: { id: 9, title: 'Quiz', date: day(), time: 'doors at 9' } });
    expect(at().value).toBe('');
    expect(screen.getByText('You wrote “doors at 9”. Pick when it starts so friends can make a plan for it.')).toBeTruthy();
    expect(await saved(onSave)).toBe('doors at 9');
  });

  test('and picking one, or clearing it, replaces them', async () => {
    const { onSave } = mount({ editing: { id: 9, title: 'Quiz', date: day(), time: 'doors at 9' } });
    type('Event time', '21:00');
    expect(screen.queryByText(/You wrote/)).toBeNull();
    type('Event time', '');
    expect(screen.queryByText(/You wrote/)).toBeNull();
    expect(await saved(onSave)).toBe('');
  });
});

describe('an event with a calendar date', () => {
  test('retitling one whose date has passed still saves, with its own date', async () => {
    const past = dayFromNow(-20);
    const { onSave } = mount({ editing: { id: 5, title: 'Wine night', date: past, time: '7 PM' } });
    expect(dateInput().value).toBe(past);
    expect(screen.queryByRole('alert')).toBeNull();
    type('Event title', 'Wine and cheese night');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: 'Wine and cheese night', date: past });
  });

  test('its date cannot be cleared, which would take it off the card', () => {
    mount({ editing: { id: 6, title: 'Salsa', date: dayFromNow(5), time: '8 PM' } });
    pick('');
    expect(screen.getByRole('button', { name: 'Save Changes' }).disabled).toBe(true);
  });
});

describe('an event that repeats every week', () => {
  const weekly = () => screen.getByRole('switch', { name: 'Every week' });

  test('is off for a new event, and turning it on asks for the first date', async () => {
    const { onSave } = mount();
    expect(weekly().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Date')).toBeTruthy();
    fireEvent.click(weekly());
    expect(weekly().getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('First date')).toBeTruthy();
    type('Event title', 'Quiz night');
    expect(screen.getByRole('button', { name: 'Create' }).disabled).toBe(true);
    pick(dayFromNow(6));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: 'Quiz night', date: dayFromNow(6), weekly: true });
  });

  test('one that began months ago opens on, and saves without its first date being touched', async () => {
    const first = dayFromNow(-70);
    const { onSave } = mount({ editing: { id: 7, title: 'Quiz', date: first, time: '7 PM', weekly: true } });
    expect(weekly().getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
    type('Event title', 'Pub quiz');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: 'Pub quiz', date: first, weekly: true });
  });

  test('an old event typed as words needs its date before it can repeat', () => {
    mount({ editing: { id: 8, title: 'Quiz', date: 'this Friday', time: 'doors 9' } });
    expect(screen.getByRole('button', { name: 'Save Changes' }).disabled).toBe(false);
    fireEvent.click(weekly());
    expect(screen.getByRole('button', { name: 'Save Changes' }).disabled).toBe(true);
    pick(dayFromNow(1));
    expect(screen.getByRole('button', { name: 'Save Changes' }).disabled).toBe(false);
  });

  test('the switch is sent with every save, and kept on the owner\'s row', () => {
    expect(DASH.match(/repeatsWeekly: form\.weekly \}\);/g)).toHaveLength(2);
    expect(DASH).toContain('weekly: saved.repeats_weekly === true });');
    expect(APP).toContain('weekly: e.repeats_weekly === true,');
  });
});

describe('the dashboard around the form', () => {
  test('the form carries no line about who will see the event', () => {
    expect(APP).not.toContain('eventAudienceLine');
    expect(APP).not.toContain('Until then only you can see it.');
  });

  test('keeps the server\'s answer on every saved row', () => {
    expect(DASH).toContain('public_status: saved.public_status || null');
    expect(DASH).toContain('toRow(updated)');
    expect(DASH).toContain('[toRow(created), ...prev]');
    expect(APP).toContain('public_status: e.public_status || null,');
  });

  test('says under each event whether people can see it, and dates read as days', () => {
    expect(DASH).toContain("import { eventWhenLine, weeklyWhenLine, EVENT_STATUS_LINE } from '../lib/venueEvents';");
    expect(DASH).toContain('const statusLine = hidden ? null : (EVENT_STATUS_LINE[event.public_status] || null);');
    expect(DASH).toContain('const when = event.weekly ? weeklyWhenLine(event.date, event.time) : eventWhenLine(event.date, event.time, undefined, words);');
    expect(DASH).not.toContain("[event.date, event.time].filter(Boolean).join(' at ')");
  });

  test('the header is the venue\'s name alone, and the scripts wait on its test id, not its words', () => {
    expect(DASH).not.toContain('Welcome, {venueData.name}');
    expect(DASH).toContain("{venueData.name || 'Your venue'}</h1>");
    expect(DASH).toContain('<h1 data-testid="venue-dashboard-title"');
    // The screenshot rig and the film recorder used to wait for "Welcome,",
    // which this header no longer says, so every owner capture timed out.
    const scripts = path.join(SRC, '..', 'scripts');
    for (const name of fs.readdirSync(scripts).filter((f) => /\.(mjs|js)$/.test(f))) {
      const text = fs.readFileSync(path.join(scripts, name), 'utf8');
      expect(`${name}: ${/getByText\('Welcome,'\)/.test(text)}`).toBe(`${name}: false`);
    }
    const rig = fs.readFileSync(path.join(scripts, 'capture-screenshots.mjs'), 'utf8');
    expect((rig.match(/getByTestId\('venue-dashboard-title'\)/g) || []).length).toBeGreaterThanOrEqual(4);
  });
});
