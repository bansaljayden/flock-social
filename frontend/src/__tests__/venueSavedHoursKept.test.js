const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

test("a listing's phone and hours fill only what the owner's profile is missing", () => {
  const from = app.indexOf('const applyVenue = (venue, placeId, savePlaceId) => {');
  expect(from).toBeGreaterThan(-1);
  const body = app.slice(from, app.indexOf('return got;', from));
  expect(body).toContain('if (needsPhone && venue.formatted_phone_number && !venueEditingRef.current.info) {');
  expect(body).toContain('if (!hoursValid && venue.opening_hours?.weekdayDescriptions && !venueEditingRef.current.hours) {');
});
