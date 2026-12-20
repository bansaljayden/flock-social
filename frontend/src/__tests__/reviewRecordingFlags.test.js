const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

const APP = read('frontend', 'src', 'App.js');
const EXPLORE = read('frontend', 'src', 'screens', 'ExploreScreen.js');
const THEME = read('frontend', 'src', 'context', 'ThemeContext.js');
const INDEX = read('frontend', 'src', 'index.js');
const CODEMAGIC = read('codemagic.yaml');
const ENV_EXAMPLE = read('frontend', '.env.example');

describe('the recording-only build flags', () => {
  test('the banner flag is read once, compared to the string true, and gates the banner render', () => {
    const reads = APP.match(/process\.env\.REACT_APP_REVIEW_HIDE_LOCATION_BANNER/g) || [];
    expect(reads).toHaveLength(1);
    expect(APP).toContain("const REVIEW_HIDE_LOCATION_BANNER = process.env.REACT_APP_REVIEW_HIDE_LOCATION_BANNER === 'true';");
    expect(EXPLORE).toMatch(/\(locationError \|\| venueLoadError\) &&[^\n]* !REVIEW_HIDE_LOCATION_BANNER && \(\r?\n/);
  });

  test('the light flag short-circuits the clock in both places the clock lives', () => {
    const line = "if (process.env.REACT_APP_REVIEW_FORCE_LIGHT === 'true') return false;";
    expect(THEME).toContain(line);
    expect(INDEX).toContain(line);
    // and only there
    const all = [APP, THEME, INDEX].join('\n').match(/REACT_APP_REVIEW_FORCE_LIGHT/g) || [];
    expect(all).toHaveLength(2);
  });

  test('only the review-recording workflow sets them, on its own build line', () => {
    const setters = CODEMAGIC.match(/REACT_APP_REVIEW_(HIDE_LOCATION_BANNER|FORCE_LIGHT)=true/g) || [];
    expect(setters).toEqual(['REACT_APP_REVIEW_HIDE_LOCATION_BANNER=true', 'REACT_APP_REVIEW_FORCE_LIGHT=true']);
    const recording = CODEMAGIC.slice(CODEMAGIC.indexOf('ios-review-recording:'));
    // REACT_APP_PURCHASES as on the App Store build (off until the developer
    // account belongs to the LLC): the take films the app the reviewer installs.
    expect(recording).toContain('script: REACT_APP_REVIEW_HIDE_LOCATION_BANNER=true REACT_APP_REVIEW_FORCE_LIGHT=true REACT_APP_PURCHASES=off npm run build');
    const appStore = CODEMAGIC.slice(CODEMAGIC.indexOf('ios-capacitor:'), CODEMAGIC.indexOf('ios-review-recording:'));
    expect(appStore).toContain('script: REACT_APP_PURCHASES=off npm run build');
    // the workflows before it build without them
    const before = CODEMAGIC.slice(0, CODEMAGIC.indexOf('ios-review-recording:'));
    expect(before).not.toContain('REACT_APP_REVIEW_');
  });

  test('the env example documents both as unset', () => {
    expect(ENV_EXAMPLE).toMatch(/^REACT_APP_REVIEW_HIDE_LOCATION_BANNER=$/m);
    expect(ENV_EXAMPLE).toMatch(/^REACT_APP_REVIEW_FORCE_LIGHT=$/m);
  });
});
