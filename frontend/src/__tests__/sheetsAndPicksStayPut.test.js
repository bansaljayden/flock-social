/** Things that showed in the wrong place, or under something else. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');
const EditProfileForm = require('../components/EditProfileForm').default;

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');

describe('a venue pick ends when Discover is left', () => {
  const effect = (() => {
    const start = APP.indexOf("  useEffect(() => {\n    if (currentTab === 'explore' && currentScreen !== 'create') return;");
    if (start === -1) throw new Error('the pick-ending effect moved');
    return APP.slice(start, APP.indexOf('}, [currentTab, currentScreen, setPickingVenueForFlockId]);', start));
  })();

  function leave(tab, screen = 'main') {
    const calls = [];
    const body = effect.slice(effect.indexOf('{') + 1);
    new Function('currentTab', 'currentScreen', 'setPickingVenueForCreate', 'setPickingVenueForFlockId', 'setPickingVenueForDm', body)(
      tab, screen, (v) => calls.push(['create', v]), (v) => calls.push(['flock', v]), (v) => calls.push(['dm', v]),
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

  test('the plan form puts them down too, though Discover is still the tab under it', () => {
    expect(leave('explore', 'create')).toEqual([['create', false], ['flock', null], ['dm', false]]);
  });

  test('a pick for a new plan hands back to the form over the Nest, picked or cancelled', () => {
    // Backing out of the new plan's chat showed Discover with the picker's search still up.
    const CARD = read('components', 'venue', 'ConsumerVenueCard.js');
    const EXPLORE = read('screens', 'ExploreScreen.js');
    expect(CARD).toMatch(/setSelectedVenueForCreate\(venueData\);\s+setActiveVenue\(null\);\s+setPickingVenueForCreate\(false\);\s+setCurrentTab\('home'\);\s+setCurrentScreen\('create'\);/);
    expect(EXPLORE).toContain("} else { setCurrentTab('home'); setCurrentScreen('create'); } }}");
    // The same from the place's own sheet, which a search row opens. Found on Discover
    // with no pick under way, the plan form stays over Discover.
    const SHEET = read('components', 'overlays', 'VenueDetailSheet.js');
    expect(SHEET).toMatch(/setVenueDetailModal\(null\);\s+\/\/ [^\n]+\n\s+if \(pickingVenueForCreate\) setCurrentTab\('home'\);\s+setCurrentScreen\('create'\);/);
    expect(APP).toMatch(/<VenueDetailSheet[\s\S]{0,2500}pickingVenueForCreate=\{pickingVenueForCreate\}/);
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
        expect(near).toMatch(/setCurrentTab\('explore'\);\s*setCurrentScreen\('main'\)/);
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
    const scrollIntoView = jest.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      render(React.createElement(EditProfileForm, { authUser: { email: 'sam@example.com' }, colors: {}, styles: {}, profileBio: '', profileName: '', profilePhone: '' }));
      expect(scrollIntoView).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Save changes'));
      expect(screen.getByRole('alert').textContent).toBe('Name is required');
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
      // The element scrolled to is the marker just above the answer.
      expect(scrollIntoView.mock.instances[0].nextSibling).toBe(screen.getByRole('alert'));
    } finally {
      delete window.HTMLElement.prototype.scrollIntoView;
    }
  });

  test('Save no longer flashes a check before the server has answered', () => {
    expect(FORM).not.toMatch(/confirmClick/);
    expect(FORM).toMatch(/onClick=\{\(\) => handleSaveProfile\(\)\}/);
  });
});
