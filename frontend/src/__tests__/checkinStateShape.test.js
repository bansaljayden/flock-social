/** checkinDoneAt is a per-place map, and nothing may write any other shape into it. */
const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

describe('checkinDoneAt', () => {
  test('is initialised as a map', () => {
    expect(APP).toMatch(/const \[checkinDoneAt, setCheckinDoneAt\] = useState\(\{\}\);/);
  });

  test('every writer keeps it a map: functional updates that spread the previous value only', () => {
    const calls = (APP.match(/setCheckinDoneAt\(/g) || []).length;
    const spreads = (APP.match(/setCheckinDoneAt\(\(prev\) => \(\{ \.\.\.prev,/g) || []).length;
    expect(calls).toBeGreaterThan(0);
    // Every call site is the spreading functional update; none passes null,
    // a number, or anything else that is not the map.
    expect(spreads).toBe(calls);
  });

  test('the reader tolerates a non-object, so a stale writer cannot take the map screen down', () => {
    expect(APP).toMatch(/if \(checkinDoneAt && typeof checkinDoneAt === 'object' && checkinDoneAt\[placeId\]\) return checkinDoneAt\[placeId\];/);
  });
});
