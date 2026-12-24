import { normalizeVenueTime, readHoursRows, venueClosingAsks, venueTimesReadable, withReadableTimes } from '../lib/venueTime';

describe('normalizeVenueTime', () => {
  test.each([
    ['21:00', '21:00'],
    ['09:30', '09:30'],
    ['9:30', '09:30'],
    ['21:00:00', '21:00'],
    ['2100', '21:00'],
    ['9pm', '21:00'],
    ['9 PM', '21:00'],
    ['9:30 p.m.', '21:30'],
    ['12am', '00:00'],
    ['12pm', '12:00'],
    ['11:45a', '11:45'],
    ['Midnight', '00:00'],
    ['noon', '12:00'],
  ])('%s reads as %s', (typed, want) => {
    expect(normalizeVenueTime(typed)).toBe(want);
  });

  test.each(['', '   ', null, undefined])('empty (%p) stays empty', (typed) => {
    expect(normalizeVenueTime(typed)).toBe('');
  });

  test.each(['9', '13pm', '0am', '25:00', '21:75', '9:5pm', 'late', 'after 10', '930pm'])('%s is not guessed', (typed) => {
    expect(normalizeVenueTime(typed)).toBeNull();
  });
});

describe('venueClosingAsks', () => {
  test('a bar is asked about the kitchen and last call', () => {
    expect(venueClosingAsks({ category: 'Bar / Nightclub' })).toMatchObject({ kitchen: true, lastCall: true, heading: 'When do the kitchen and bar close?' });
  });

  test('a cafe is asked about the kitchen only', () => {
    expect(venueClosingAsks({ category: 'Cafe / Coffee' })).toMatchObject({ kitchen: true, lastCall: false, heading: 'When does the kitchen close?' });
  });

  test('an event space, or anything else, is asked neither', () => {
    for (const category of ['Event Space', 'Other', '']) {
      expect(venueClosingAsks({ category })).toMatchObject({ kitchen: false, lastCall: false, heading: 'Who can come in?' });
    }
  });

  test('a box that already holds an answer stays on screen', () => {
    expect(venueClosingAsks({ category: 'Other', lastCall: '23:00' })).toMatchObject({ kitchen: false, lastCall: true, heading: 'When is last call?' });
  });

  test('the age time is asked only under an age limit', () => {
    expect(venueClosingAsks({ category: 'Other', agePolicy: 'all_ages' }).ageTime).toBe(false);
    expect(venueClosingAsks({ category: 'Other', agePolicy: 'twenty_one_plus' }).ageTime).toBe(true);
  });
});

describe('venueTimesReadable', () => {
  test('an unreadable time on screen holds the step', () => {
    expect(venueTimesReadable({ category: 'Restaurant', lastCall: 'late' })).toBe(false);
    expect(venueTimesReadable({ category: 'Restaurant', lastCall: '9pm' })).toBe(true);
    expect(venueTimesReadable({ category: 'Restaurant', lastCall: '' })).toBe(true);
  });

  test('a box that is not on screen cannot hold it', () => {
    expect(venueTimesReadable({ category: 'Other', agePolicy: 'all_ages', ageRestrictedAfter: 'late' })).toBe(true);
  });
});

describe('readHoursRows', () => {
  const read = (rows, known) => readHoursRows(rows, known);
  const row = (days, open, close) => ({ days, open, close });

  test('writes every time the way Google does', () => {
    expect(read([row('Mon-Fri', '4pm', '11 pm'), row(' Sat ', '12:30PM', '2 a.m.')])).toEqual({
      rows: [row('Mon-Fri', '4:00 PM', '11:00 PM'), row('Sat', '12:30 PM', '2:00 AM')], wrong: null,
    });
    expect(read([row('Daily', '16:00', '23:30')]).rows).toEqual([row('Daily', '4:00 PM', '11:30 PM')]);
  });

  test('says which box it could not read, the first one from the top', () => {
    expect(read([row('Mon', '9 AM', '5 PM'), row('Tue', 'late', 'later')]).wrong).toEqual({ index: 1, field: 'open' });
    expect(read([row('Mon', '9 AM', '')]).wrong).toEqual({ index: 0, field: 'close' });
    expect(read([row('', '9 AM', '5 PM')]).wrong).toEqual({ index: 0, field: 'days' });
  });

  test('a bare time could be morning or evening, unless the row is on the 24-hour clock', () => {
    expect(read([row('Mon', '5:00', '10:00 PM')]).wrong).toEqual({ index: 0, field: 'open' });
    expect(read([row('Mon', '9:00', '17:00')])).toEqual({ rows: [row('Mon', '9:00 AM', '5:00 PM')], wrong: null });
  });

  test('what the boxes held when they opened stays as it was', () => {
    const google = [row('Monday', '11:00 AM', '2:00 PM, 5:00'), row('Friday', '5:00', '10:00 PM')];
    expect(read(google, google)).toEqual({ rows: google, wrong: null });
    expect(read([google[0], row('Friday', '6:00', '10:00 PM')], google).wrong).toEqual({ index: 1, field: 'open' });
  });

  test('a closed day and a day open round the clock have no closing time', () => {
    expect(read([row('Sunday', 'closed', ''), row('Monday', '24 hours', '')])).toEqual({
      rows: [row('Sunday', 'Closed', ''), row('Monday', 'Open 24 hours', '')], wrong: null,
    });
  });

  test('a row added and left empty is dropped, and the box after it keeps its place on screen', () => {
    expect(read([row('', '', ''), row('Mon', '9 AM', 'x')])).toEqual({ rows: [row('Mon', '9:00 AM', 'x')], wrong: { index: 1, field: 'close' } });
    expect(read([])).toEqual({ rows: [], wrong: null });
  });
});

describe('withReadableTimes', () => {
  test('times go as HH:MM, and one that cannot be read goes blank', () => {
    expect(withReadableTimes({ name: 'x', kitchenLastOrder: '9pm', lastCall: 'late', ageRestrictedAfter: '21:00:00' }))
      .toEqual({ name: 'x', kitchenLastOrder: '21:00', lastCall: '', ageRestrictedAfter: '21:00' });
  });

  test('a field that was not there stays out', () => {
    expect(withReadableTimes({ name: 'x' })).toEqual({ name: 'x' });
  });
});
