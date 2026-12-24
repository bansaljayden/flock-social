/** FRONTEND test (jest via react-scripts). */
const fs = require('fs');
const path = require('path');

const DASH = fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8');

test('the dashboard imports the clear and calls it after each settings save that changes what a card reads', () => {
  expect(DASH).toContain("import VenueInsightCards, { clearAdvisorCards } from '../components/VenueInsightCards';");
  expect((DASH.match(/clearAdvisorCards\(\);/g) || []).length).toBe(4);
  expect(DASH).toMatch(/updateVenueProfile\(venueIntakeDraft\);\s*setVenueProfile\(\(prev\) => mergeSavedProfile\(prev, saved\)\);\s*clearAdvisorCards\(\);/);
  expect(DASH).toMatch(/await updateVenueProfile\(\{ operatingHours: own \? filled : \[\] \}\);\s*clearAdvisorCards\(\);/);
});
