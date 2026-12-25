/**
 * A tally of nothing, directly above an empty state that already says there are no flocks
 * and offers Start a flock and Add friends at full size.
 */
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const HOME = (() => {
  const at = APP.indexOf('const HomeScreen = () => {');
  expect(at).toBeGreaterThan(-1);
  const end = APP.indexOf('const renderConsumerVenueCard = ', at);
  expect(end).toBeGreaterThan(at);
  return APP.slice(at, end);
})();
const LINES = HOME.split('\n');
// The JSX guard wrapping the element whose first line matches `opens`, where the
// element's content includes `marker`.
function guardAbove(marker, opens) {
  const markerLine = LINES.findIndex((l) => l.includes(marker));
  expect(markerLine).toBeGreaterThan(-1);
  let open = markerLine;
  while (open >= 0 && !opens.test(LINES[open])) open -= 1;
  expect(open).toBeGreaterThan(-1);
  const guard = LINES[open - 1].trim().match(/^\{(.+) && \((<>)?$/);
  expect(guard).not.toBeNull();
  return { expr: guard[1], line: open - 1 };
}

// Runs a lifted guard. Only the names the header reads are in scope, so a
// guard that grew a new dependency fails here instead of passing on undefined.
const run = (expr, scope) => new Function('liveFlocks', 'friendCount', 'myPulse', `return (${expr});`)(
  scope.liveFlocks, scope.friendCount, scope.myPulse
);

describe('the Tonight? pulse', () => {
  const { expr } = guardAbove('<NestPulse', /^\s*<NestPulse/);
  test('is not offered to an account with no friends to see the answer', () => {
    expect(run(expr, { liveFlocks: [], friendCount: 0, myPulse: null })).toBeFalsy();
  });

  test('stays while the friend count is still unknown, so a slow read does not hide it', () => {
    expect(run(expr, { liveFlocks: [], friendCount: null, myPulse: null })).toBeTruthy();
  });

  test('is offered once there is a friend', () => {
    expect(run(expr, { liveFlocks: [], friendCount: 1, myPulse: null })).toBeTruthy();
  });

  test('an answer already set keeps the control, so it can be changed or cleared', () => {
    expect(run(expr, { liveFlocks: [], friendCount: 0, myPulse: { status: 'down' } })).toBeTruthy();
  });
});

describe('the line over the greeting', () => {
  const DAYLINE = read('components', 'nest', 'NestDayLine.js');

  test('nothing in the header runs a timer, and the line comes from dayLine', () => {
    expect(HOME).toMatch(/<NestDayLine \/>/);
    expect(HOME).not.toMatch(/setInterval/);
    expect(DAYLINE).not.toMatch(/setInterval/);
    expect(DAYLINE).toMatch(/import \{ dayLine, useNow \} from '\.\.\/\.\.\/lib\/nestTime';/);
    expect(DAYLINE).toMatch(/const line = useNow\(60000, dayLine\);/);
    // The words are swapped when the part of the day changes, never animated.
    expect(DAYLINE).not.toMatch(/animation|transition/);
  });
});
