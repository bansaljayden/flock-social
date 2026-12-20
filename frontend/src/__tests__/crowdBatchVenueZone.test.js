/**
 * /api/venues/search and /api/venues/details return each venue's IANA zone beside its UTC
 * offset, and POST /api/crowd/batch prefers the zone (backend/routes/crowd.js).
 */
const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

// The source from `start` up to the next `end`, failing loudly if either moved.
function between(start, end) {
  const from = APP.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  const to = APP.indexOf(end, from);
  expect(to).toBeGreaterThan(from);
  return APP.slice(from, to);
}

describe('the venue zone reaches the crowd batch', () => {
  test('the map payload forwards the zone beside the offset', () => {
    const payload = between('const batchPayload = unscored.slice(0, 20).map(v => ({', 'getCrowdBatch(batchPayload)');
    expect(payload).toContain('utcOffsetMinutes: v.utcOffsetMinutes != null ? v.utcOffsetMinutes : null,');
    expect(payload).toContain('timeZone: v.timeZone || null,');
  });

  test("the owner's own pin carries the zone from the details payload", () => {
    const owner = between('const ownerVenue = {', 'let nearby = [];');
    expect(owner).toContain('timeZone: v.timeZone || null,');
  });

  test("the plan-hour payload sends neither, so the plan's clock is the one scored", () => {
    const fn = between('const requestEventCrowdScores', '}, []);');
    expect(fn).not.toContain('timeZone');
    expect(fn).not.toContain('utcOffsetMinutes');
  });
});
