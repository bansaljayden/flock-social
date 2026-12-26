const fs = require('fs');
const path = require('path');
const { blockFrom } = require('./helpers/tools.cjs');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

test("a listing's phone and hours fill only what the owner's profile is missing", () => {
  const from = app.indexOf('const applyVenue = (venue, placeId, savePlaceId) => {');
  expect(from).toBeGreaterThan(-1);
  const body = app.slice(from, app.indexOf('return got;', from));
  expect(body).toContain('if (needsPhone && venue.formatted_phone_number && !venueEditingRef.current.info) {');
  expect(body).toContain('if (!hoursValid && venue.opening_hours?.weekdayDescriptions) {');
});

describe('Google hours that come while the hours editor is open', () => {
  const GOOGLE = [{ days: 'Mon to Sun', open: '4:00 PM', close: '11:00 PM' }];
  const applyVenue = blockFrom(app, app.indexOf('const applyVenue = (venue, placeId, savePlaceId) => {'));
  const arrive = (typed, editing = true) => {
    const kept = { rows: typed, google: null, before: { current: [] } };
    const scope = {
      venue: { opening_hours: { weekdayDescriptions: ['every day'] } },
      needsPhone: false,
      hoursValid: false,
      venueEditingRef: { current: { hours: editing } },
      hoursBeforeEditRef: kept.before,
      parseGoogleHours: () => GOOGLE,
      setOperatingHours: (next) => { kept.rows = typeof next === 'function' ? next(kept.rows) : next; },
      setGoogleHours: (next) => { kept.google = next; },
    };
    new Function(...Object.keys(scope), applyVenue)(...Object.values(scope));
    return { rows: kept.rows, google: kept.google, before: kept.before.current };
  };

  test('fill an empty editor, and are what Cancel goes back to', () => {
    expect(arrive([])).toEqual({ rows: GOOGLE, google: GOOGLE, before: GOOGLE });
  });

  test('leave the rows the owner has started', () => {
    const typed = [{ days: 'Fri', open: '', close: '' }];
    expect(arrive(typed)).toEqual({ rows: typed, google: GOOGLE, before: GOOGLE });
  });

  test('go straight on the card with no editor open', () => {
    expect(arrive([], false)).toEqual({ rows: GOOGLE, google: GOOGLE, before: [] });
  });
});
