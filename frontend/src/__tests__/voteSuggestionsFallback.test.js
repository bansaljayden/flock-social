/** The vote panel looks where the map looks, and says so. */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(SRC, 'App.js'), 'utf8');
const CHAT = fs.readFileSync(path.join(SRC, 'screens', 'ChatDetail.js'), 'utf8');
const DM = fs.readFileSync(path.join(SRC, 'screens', 'DmDetail.js'), 'utf8');

const region = (text, from, to) => {
  const a = text.indexOf(from);
  expect(a).toBeGreaterThan(-1);
  const b = text.indexOf(to, a);
  expect(b).toBeGreaterThan(a);
  return text.slice(a, b);
};

describe('venue suggestions with no location', () => {
  const loader = () => region(
    APP,
    'const loadPopularVenues = useCallback',
    '}, [userLocation, venuesToMapPins]);',
  );

  test('the loader falls back instead of returning empty-handed', () => {
    const fn = loader();
    expect(fn).toMatch(/userLocation \|\| NO_LOCATION_VIEW/);
    // The early return is the bug itself. Nothing else in this function may
    // reintroduce it.
    expect(fn).not.toMatch(/if \(!userLocation\) return/);
  });

  test('the fallback is a place to look, never a claim about the user', () => {
    const fn = loader();
    expect(fn).not.toMatch(/setUserLocation/);
    expect(fn).not.toMatch(/localStorage\.setItem/);
  });
});

describe.each([['ChatDetail', CHAT], ['DmDetail', DM]])(
  '%s says where the list came from',
  (_name, text) => {
    test('"nearby" is used only when the coordinate was real', () => {
      // The heading is conditional, and the fallback branch names a city rather
      // than asserting proximity.
      expect(text).toMatch(
        /venuesFromLabel \? `Popular in \$\{venuesFromLabel\}` : 'Popular nearby'/,
      );
    });

    test('the screen takes the label as a prop', () => {
      expect(text).toMatch(/^\s{2}venuesFromLabel,$/m);
    });
  },
);
