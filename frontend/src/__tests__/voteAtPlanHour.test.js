// The server has accepted a caller clock all along (POST /api/crowd/batch, top-level
// localHour/localDay); the client just never sent any hour but now's.

import fs from 'fs';
import path from 'path';

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const API = read('services', 'api.js');
const APP = read('App.js');
describe('getCrowdBatch carries a chosen clock', () => {
  const start = API.indexOf('export async function getCrowdBatch');
  const fn = API.slice(start, API.indexOf('}', API.indexOf('});', start)) + 1);

  test('the clock is optional and validated, with the device clock as the fallback', () => {
    expect(fn).toContain("Number.isInteger(clock?.localHour) ? clock.localHour : now.getHours()");
    expect(fn).toContain("Number.isInteger(clock?.localDay) ? clock.localDay : now.getDay()");
  });

  test('the body still sends exactly one localHour and one localDay', () => {
    expect(fn).toContain('JSON.stringify({ venues, localHour, localDay })');
  });
});

describe('App.js fetches the plan-hour scores into their own cache', () => {
  const start = APP.indexOf('const requestEventCrowdScores');
  expect(start).toBeGreaterThan(-1);
  const fn = APP.slice(start, APP.indexOf('}, []);', start));

  test('the clock sent is the flock event time, hour and day', () => {
    expect(fn).toContain('{ localHour: at.getHours(), localDay: at.getDay() }');
  });

  test('the event payload omits utcOffsetMinutes so the plan clock cannot be overridden per venue', () => {
    // requestCrowdScores (the map path) forwards it; this path must not.
    expect(fn).not.toContain('utcOffsetMinutes');
  });

  test('scores land in eventCrowdScores keyed by flock, never in crowdPredictions', () => {
    expect(fn).toContain('setEventCrowdScores');
    expect(fn).not.toContain('setCrowdPredictions');
  });
});
