// App.js stays FIRST because the slices below walk forward from a marker, and a file
// ahead of it would cut them short.
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, within } = require('@testing-library/react');
const { default: VenueDetailSheet } = require('../components/overlays/VenueDetailSheet');

const sheetProps = (over) => ({
  DialogBehavior: () => null, SearchInputLocal: () => null, httpUrl: () => null, colors: {}, crowdColorFor: () => null, crowdInkFor: () => null,
  venueDetailModal: { place_id: 'p_finch', name: 'The Copper Finch' }, venueDetailPlaceId: 'p_finch', venueDetailPhotoIdx: 0,
  venueDetailPromos: [], venueDetailEvents: [], venueDetailReviews: [], venueDetailReviewsError: null, flocks: [], showReviewForm: false, ...over,
});

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'overlays', 'VenueDetailSheet.js'), 'utf8')
  // Appended, for the same reason App.js stays first.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'birdie', 'BirdiePanel.js'), 'utf8')
  // Appended, for the same reason App.js stays first.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'venue', 'ConsumerVenueCard.js'), 'utf8');

test('a free venue does not read as "$"', () => {
  expect(app).toMatch(/\{venueDetailModal\.price_level > 0 && \(/);
  expect(app).toMatch(/\{'\$'\.repeat\(venueDetailModal\.price_level\)\}/);
  expect(app).toMatch(/\{v\.price_level > 0 && <span/);
  expect(app).not.toMatch(/'\$'\.repeat\([^)]*\|\| 1\)/);
});

// Google's "free" level is 0 (routes/venueSearch.js priceLevelToNum), and a JSX guard
// written `price_level && <span>` hands React that 0, which it prints.
test('no price guard anywhere hands React a 0 to print', () => {
  const SRC = path.join(__dirname, '..');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.jsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(SRC);
  expect(files.length).toBeGreaterThan(50);
  const offenders = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/\b(price_level|priceLevel)\s*&&\s*[<(]/.test(line)) offenders.push(`${path.relative(SRC, file)}:${i + 1}`);
    });
  }
  expect(offenders).toEqual([]);
  const explore = fs.readFileSync(path.join(SRC, 'screens', 'ExploreScreen.js'), 'utf8');
  expect(explore).toMatch(/\{venue\.price_level > 0 && <span/);
  const create = fs.readFileSync(path.join(SRC, 'screens', 'CreateScreen.js'), 'utf8');
  expect(create).toMatch(/\{v\.price_level > 0 && <span/);
});

test('the review count is the server total', () => {
  expect(app).toMatch(/const \[venueDetailReviewTotal, setVenueDetailReviewTotal\] = useState\(null\);/);
  expect(app).toMatch(/setVenueDetailReviewTotal\(Number\.isFinite\(d\.total\) \? d\.total : null\)/);
  expect(app).toMatch(/Flock reviews\{venueDetailReviews \? ` \(\$\{venueDetailReviewTotal \?\? venueDetailReviews\.length\}\)` : ''\}/);
});

test('the reality check thanks by what the report will do, and says when it did not send', () => {
  const rc = app.slice(app.indexOf('const CrowdRealityCheck = React.memo('), app.indexOf('const CrowdRealityCheck = React.memo(') + 5000);
  expect(rc).toMatch(/setSent\(saved && saved\.verified \? 'verified' : 'unverified'\);/);
  expect(rc).toMatch(/this one is noted\./);
  expect(rc).toMatch(/That did not send\. Try again\./);
});

test('the review gate is said before the form, not after it', () => {
  const gate = /You can review a venue after you have been there with a flock\./;
  const { rerender } = render(<VenueDetailSheet {...sheetProps({ showReviewForm: 'p_finch' })} />);
  const reviews = screen.getByText(/Flock reviews/).parentElement.parentElement;
  const said = within(reviews).getByText(gate);
  expect(said.compareDocumentPosition(within(reviews).getByText('Your Rating')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // Not to somebody whose flock of two went there, and not before the form is asked for.
  rerender(<VenueDetailSheet {...sheetProps({ showReviewForm: 'p_finch', flocks: [{ id: 1, venueId: 'p_finch', memberCount: 2 }] })} />);
  expect(screen.queryByText(gate)).toBeNull();
  rerender(<VenueDetailSheet {...sheetProps()} />);
  expect(screen.queryByText(gate)).toBeNull();
});

test("Birdie's meter is seeded from entitlements, not from the first reply", () => {
  // The reset time is seeded beside it (birdieWindowAndDemoLock.test.js).
  expect(app).toMatch(/if \(typeof data\?\.birdie\?\.remaining === 'number'\) \{\s*setAiRemaining\(data\.birdie\.remaining\);/);
});

// The sheet's buttons have to be ON the sheet.
describe('the venue sheet fits its own buttons', () => {
  const drawn = () => {
    render(<VenueDetailSheet {...sheetProps({ venueDetailPromos: [{ id: 1, title: 'Half-price wings', time_slot: 'All Day' }] })} />);
    const footer = screen.getByRole('button', { name: /Add to Flock/ }).parentElement;
    return { footer, scroller: footer.previousElementSibling };
  };

  test('one scroll region wraps the details, the promotions and the reviews', () => {
    const { footer, scroller } = drawn();
    expect(scroller.style.overflowY).toBe('auto');
    expect(scroller).toContainElement(screen.getByText(/Deals and promotions/));
    expect(scroller).toContainElement(screen.getByText(/Flock reviews/));
    expect(scroller).not.toContainElement(footer);
  });

  test('the scroll region can actually shrink', () => {
    // Without minHeight 0 a column flex item refuses to go below its content,
    // so the region would hold full height and push the footer back out.
    const { scroller } = drawn();
    expect([scroller.style.flexGrow, scroller.style.minHeight]).toEqual(['1', '0']);
  });

  test('the footer still refuses to shrink, so it keeps its full height', () => {
    expect(drawn().footer.style.flexShrink).toBe('0');
  });
});
