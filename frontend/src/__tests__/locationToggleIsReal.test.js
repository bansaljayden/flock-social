/** Settings has a "Location services" row. */

const fs = require('fs');
const path = require('path');

const RAW = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').split('\r').join('');
// Door 1 and the prop that carries the switch to the map are still App.js's.
const MAP_RAW = fs.readFileSync(
  path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'),
  'utf8',
).split('\r').join('');
// The switch, the toggle and the boot effect are still App.js's.
const EXPLORE_RAW = fs.readFileSync(
  path.join(__dirname, '..', 'screens', 'ExploreScreen.js'),
  'utf8',
).split('\r').join('');

/** Line comments removed, string literals kept. */
const stripLineComments = (src) => src
  .split('\n')
  .map((line) => line.replace(/(^|[^:])\/\/[^\n]*$/, '$1'))
  .join('\n');

const APP = stripLineComments(RAW);
const MAP = stripLineComments(MAP_RAW);
const EXPLORE = stripLineComments(EXPLORE_RAW);

function sliceIn(source, from, to, min = 80, max = 4000) {
  const a = source.indexOf(from);
  expect(a).toBeGreaterThan(-1);
  const b = source.indexOf(to, a);
  expect(b).toBeGreaterThan(a);
  const src = source.slice(a, b);
  expect(src.length).toBeGreaterThan(min);
  expect(src.length).toBeLessThan(max);
  return src;
}

const slice = (from, to, min, max) => sliceIn(APP, from, to, min, max);
const sliceMap = (from, to, min, max) => sliceIn(MAP, from, to, min, max);
const sliceExplore = (from, to, min, max) => sliceIn(EXPLORE, from, to, min, max);

describe('the stripper is doing its job', () => {
  it('removes a line comment and keeps the code beside it', () => {
    const out = ['const a = 1; // locationEnabled mentioned in prose', 'const b = 2;']
      .join('\n')
      .split('\n')
      .map((line) => line.replace(/(^|[^:])\/\/[^\n]*$/, '$1'))
      .join('\n');
    expect(out).toContain('const a = 1;');
    expect(out).toContain('const b = 2;');
    expect(out).not.toContain('prose');
  });

  it('does not eat a URL', () => {
    const out = "const u = 'https://x.test/a';"
      .replace(/(^|[^:])\/\/[^\n]*$/, '$1');
    expect(out).toContain('https://x.test/a');
  });
});

describe('every door that can raise the OS location prompt checks the switch', () => {
  it('the Discover tab does not ask when the switch is off', () => {
    const tab = slice("if (tabId === 'explore'", 'requestUserLocation();');
    expect(tab).toContain('locationEnabled');
  });

  it('the map skips its own geolocation call when the switch is off', () => {
    // The map is the second door and the one that survives a tab switch,
    // because it stays mounted once Discover has been opened.
    const init = sliceMap('const located = ', 'const userLoc =');
    expect(init).toContain('locationAllowed');
  });

  it('live position tracking does not start a watch when the switch is off', () => {
    // The third door, and the one the first fix missed.
    const watch = sliceMap(
      'watchIdRef.current = watchPosition(',
      'const src = map.getSource',
      200,
      1200,
    );
    expect(watch.length).toBeGreaterThan(200);
    // The guard sits above the call, in the same effect.
    const guard = sliceMap(
      'if (!mapVisible || !mapReady || !followUser',
      'watchIdRef.current = watchPosition(',
      20,
      600,
    );
    expect(guard).toContain('!locationAllowed');
  });

  it('the watch is torn down and rebuilt when the switch is flipped', () => {
    // A gate the effect reads but does not depend on is a gate that only applies on the
    // next unrelated re-run.
    const deps = sliceMap(
      'watchIdRef.current = watchPosition(',
      'venuesRef.current = venues;',
      200,
      1600,
    );
    // mapVisible leads the list now.
    expect(deps).toContain('}, [mapVisible, mapReady, followUser, locationAllowed]);');
  });

  it('the switch is actually handed to the map, not just accepted by it', () => {
    // A defaulted prop nobody passes is a gate that is always open.
    const render = sliceExplore('<MapLibreMapView', '/>');
    expect(render).toContain('locationAllowed={locationEnabled}');
  });

  it('the boot effect still checks it, which it always did', () => {
    const boot = slice('if (venueLoadAttemptedRef.current) return;', '}, [requestUserLocation]);');
    expect(boot).toContain("flock_location_enabled") ;
  });
});

describe('the state is visible on the screen the setting governs', () => {
  it('Discover says location is off rather than just showing a generic map', () => {
    // Without this the map opens somewhere generic with no user pin and nothing
    // explaining why, which reads as a broken map rather than a chosen setting.
    expect(EXPLORE).toMatch(/Location services are off/);
  });

  it('and offers a way back on, without a trip to Settings', () => {
    const band = sliceExplore('Location services are off', '</div>', 80, 3000);
    expect(band).toContain('toggleLocation(true)');
  });

  it('the off banner and the error banner cannot both claim the screen', () => {
    // The error banner is about a location attempt that failed.
    expect(EXPLORE).toContain('!locationLoading && locationEnabled && (locationError || venueLoadError)');
  });
});
