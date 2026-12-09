/**
 * Things that showed in the wrong place, or under something else.
 *
 *   1. A venue pick (Change place in a plan or a DM, Pick a venue while making
 *      a plan) was ended only by Cancel or a Select button. Left by the tab
 *      bar or a push, it stayed armed: the next venue opened anywhere offered
 *      to add itself to the plan the pick was started in, and a DM pick pinned
 *      the place in whichever thread was open by then. Leaving Discover ends
 *      the pick.
 *   2. The toast was drawn under the venue sheet, the payment sheets and the
 *      photo viewer, so a refused review said nothing until the sheet was
 *      closed. The report sheet opened under the venue sheet. Both are above
 *      it now, and the toast stays under the safety alert.
 *   3. A search answered from the cache left an earlier search's failure line
 *      above the good rows.
 *   4. Edit profile drew a save's answer above the first field, out of view
 *      from the Save button, and the button flashed a check on every tap,
 *      refused or not. The answer is scrolled into view and the check is gone.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false --testPathPattern=sheetsAndPicksStayPut
 */
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');

describe('a venue pick ends when Discover is left', () => {
  const effect = (() => {
    const start = APP.indexOf("  useEffect(() => {\n    if (currentTab === 'explore') return;");
    if (start === -1) throw new Error('the pick-ending effect moved');
    return APP.slice(start, APP.indexOf('}, [currentTab]);', start));
  })();

  function leave(tab) {
    const calls = [];
    const body = effect.slice(effect.indexOf('{') + 1);
    new Function('currentTab', 'setPickingVenueForCreate', 'setPickingVenueForFlockId', 'setPickingVenueForDm', body)(
      tab, (v) => calls.push(['create', v]), (v) => calls.push(['flock', v]), (v) => calls.push(['dm', v]),
    );
    return calls;
  }

  test('on Discover nothing is touched, so a pick on its way in survives', () => {
    expect(leave('explore')).toEqual([]);
  });

  test('on any other tab all three are put down', () => {
    for (const tab of ['home', 'chat', 'profile']) {
      expect(leave(tab)).toEqual([['create', false], ['flock', null], ['dm', false]]);
    }
  });

  test('every place that starts a pick moves to Discover in the same tap', () => {
    const sources = [read('screens', 'ChatDetail.js'), read('screens', 'DmDetail.js'), read('screens', 'FlockDetail.js'), read('screens', 'CreateScreen.js')];
    let starts = 0;
    sources.forEach((src) => {
      const re = /setPickingVenueForCreate\(true\);/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        starts += 1;
        // The same handler, within a few statements either side.
        const near = src.slice(Math.max(0, m.index - 200), m.index + 260);
        expect(near).toMatch(/setCurrentTab\('explore'\)/);
      }
    });
    expect(starts).toBeGreaterThanOrEqual(6);
  });
});

describe('what is drawn over the venue sheet', () => {
  const zOf = (src, anchor) => {
    const at = src.indexOf(anchor);
    if (at === -1) throw new Error(`anchor moved: ${anchor}`);
    return Number((src.slice(at, at + 400).match(/zIndex: (\d+)/) || [])[1]);
  };
  const venueSheet = zOf(read('components', 'overlays', 'VenueDetailSheet.js'), "position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.85)'");

  test('the toast is above every sheet and under the safety alert', () => {
    const toast = zOf(APP, "top: 'max(50px, calc(var(--notice-h, 0px) + 8px))'");
    expect(toast).toBeGreaterThan(venueSheet);
    expect(toast).toBeGreaterThan(9999);
    expect(toast).toBeGreaterThan(zOf(read('components', 'ui', 'MapsChooser.js'), 'zIndex'));
    expect(toast).toBeLessThan(zOf(APP, '{safetyAlert && ('));
  });

  test('the report sheet opens above the venue sheet, and under the toast', () => {
    const report = zOf(read('components', 'ModerationSheet.js'), "style={{ position: 'absolute', inset: 0, zIndex:");
    expect(report).toBeGreaterThan(venueSheet);
    expect(report).toBeLessThan(zOf(APP, "top: 'max(50px, calc(var(--notice-h, 0px) + 8px))'"));
  });
});

test('a search answered from the cache clears an earlier failure line', () => {
  const hit = APP.slice(APP.indexOf('const cached = searchCacheRef.current[cacheKey];'), APP.indexOf('setVenueSearching(true);\n    setShowSearchDropdown(true);'));
  expect(hit).toMatch(/setVenueResultsFor\(q\.trim\(\)\);\s*(\/\/[^\n]*\s*)*setVenueLoadError\(''\);/);
});

describe('Edit profile shows what a save came back with', () => {
  const FORM = read('components', 'EditProfileForm.js');

  test('the answer is scrolled into view when it is set', () => {
    expect(FORM).toMatch(/if \(editError \|\| editSuccess\) resultRef\.current\?\.scrollIntoView\?\.\(\{ block: 'nearest', behavior: 'smooth' \}\);\s*\}, \[editError, editSuccess\]\);/);
    expect(FORM).toMatch(/<div ref=\{resultRef\} \/>\s*\{editError && \(/);
  });

  test('Save no longer flashes a check before the server has answered', () => {
    expect(FORM).not.toMatch(/confirmClick/);
    expect(FORM).toMatch(/onClick=\{\(\) => handleSaveProfile\(\)\}/);
  });
});
