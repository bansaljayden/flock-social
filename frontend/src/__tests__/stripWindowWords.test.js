/** GET /api/venue-dashboard/strip compares a venue with its own kind of place. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen } = require('@testing-library/react');

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

const VenueDashboard = require('../screens/VenueDashboard').default;
const { dashboardProps } = require('./helpers/tools.cjs');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('frontend', 'src', 'screens', 'VenueDashboard.js');
const ROUTE = read('backend', 'routes', 'venueDashboard.js');

describe('the card reads the window the server ranked on', () => {
  test("only a 'day' answer is read as the whole day", () => {
    expect(DASH).toMatch(/const stripAllDay = venueStrip\?\.peakWindow === 'day';/);
  });

  test('the heading says today for a whole-day strip and tonight otherwise, and that the peaks are projected', () => {
    const heading = (peakWindow) => {
      const venueStrip = { available: true, peakWindow, you: { name: 'Hoppers', peakScore: 60 }, competitors: [] };
      const { unmount } = render(<VenueDashboard {...dashboardProps({ venueTab: 'analytics', venueStrip })} />);
      const text = screen.getByRole('heading', { name: /^Your Strip/ }).textContent;
      unmount();
      return text;
    };
    expect(heading('day')).toBe('Your Strip Today (projected peak)');
    expect(heading('evening')).toBe('Your Strip Tonight (projected evening peak)');
  });
});

describe('the server sends the window the card reads', () => {
  test("peakWindow is 'evening' or 'day', and the answer carries it", () => {
    const cut = (from, to) => {
      const start = ROUTE.indexOf(from);
      const end = ROUTE.indexOf(to, start);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      return ROUTE.slice(start, end);
    };
    const rule = cut('function stripPeakWindow(', '\n}\n');
    expect(rule).toMatch(/\? 'evening' : 'day';/);
    const route = cut("router.get('/strip'", '\n});\n');
    expect(route).toMatch(/const peakWindow = stripPeakWindow\(includedTypes\);/);
    expect(route).toMatch(/\n\s+peakWindow,\n/);
  });
});
