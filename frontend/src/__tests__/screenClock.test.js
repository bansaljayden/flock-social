/**
 * The app renders on the minute while it is visible, for what it reads off the clock: "Today",
 * a plan an hour after it, Live Events, "set 3 min ago".
 */
const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

describe('the minute the screens are drawn against', () => {
  const start = app.indexOf('const [, setClockMinute] = useState(0);');
  const effect = start === -1 ? '' : app.slice(start, start + 600);

  test('it exists, and it is the app that keeps it', () => {
    expect(start).toBeGreaterThan(-1);
    expect(effect).toMatch(/setClockMinute\(Math\.floor\(Date\.now\(\) \/ 60000\)\);/);
  });

  test('it ticks on the minute, not a minute after whenever it started', () => {
    expect(effect).toMatch(/60000 - \(Date\.now\(\) % 60000\) \+ 50/);
  });

  test('it does not run while nobody can see the app', () => {
    expect(effect).toMatch(/if \(!docVisible\) return undefined;/);
    expect(effect).toMatch(/return \(\) => clearTimeout\(timer\);\s*\}, \[docVisible\]\);/);
  });
});
