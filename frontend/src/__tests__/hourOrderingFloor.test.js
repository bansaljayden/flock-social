/** The server refuses to name a quiet hour, a standout or a direction below that gap. */

const fs = require('fs');
const path = require('path');

const APP_PATH = path.resolve(__dirname, '../App.js');
const CROWD_ENGINE_PATH = path.resolve(__dirname, '../../../backend/services/crowdEngine.js');

// Normalised to LF: these files are CRLF on disk (see birdieWindowAndDemoLock).
const readSource = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const appSource = readSource(APP_PATH);
const engineSource = readSource(CROWD_ENGINE_PATH);
const CARD_PATH = path.resolve(__dirname, '../components/venue/ConsumerVenueCard.js');
const cardSource = readSource(CARD_PATH);

const declaredGap = (src) => {
  const m = src.match(/const HOUR_ORDERING_MIN_GAP = (\d+);/);
  return m ? Number(m[1]) : null;
};

describe('the hour-ordering floor', () => {
  test('the server declares one, and it is the measured ten', () => {
    expect(declaredGap(engineSource)).toBe(10);
  });

  test('the client mirrors the server value exactly', () => {
    const client = declaredGap(appSource);
    expect(client).not.toBeNull();
    expect(client).toBe(declaredGap(engineSource));
    // And the card that draws the arrow declares none of its own: the value arrives as a
    // prop, so there is still exactly one client number to keep in step with the server.
    expect(declaredGap(cardSource)).toBeNull();
  });

  test('the trend arrow decides on the named constant, never on a literal', () => {
    // The block between the heading and the bar chart.
    const start = cardSource.indexOf('Expected crowd by hour');
    expect(start).toBeGreaterThan(-1);
    const block = cardSource.slice(start, start + 3000);
    const arrow = block.slice(0, block.indexOf("{arrow} {label}"));
    expect(arrow).toContain('diff >= HOUR_ORDERING_MIN_GAP');
    expect(arrow).toContain('diff <= -HOUR_ORDERING_MIN_GAP');
    expect(arrow).not.toMatch(/diff >= \d/);
    expect(arrow).not.toMatch(/diff <= -\d/);
  });

  test('the dead zone is never justified by the level error again', () => {
    const start = cardSource.indexOf('Expected crowd by hour');
    const block = cardSource.slice(start, start + 3000);
    const arrow = block.slice(0, block.indexOf("{arrow} {label}"));
    // The old comment read "model's MAE is ~5pts so use that as the dead-zone
    // threshold". An ordering claim may not cite a level statistic.
    expect(arrow).not.toMatch(/MAE is ~?\d+ ?pts? so use that/i);
    expect(arrow).toMatch(/HOUR-RANKING-EVAL/);
  });
});
