/**
 * What the ninth flow trace found: coming back to a plan screen or a DM after
 * the connection dropped, the going count beside a blocked member, a vote that
 * saved after its read failed, and the profile photo cropper.
 *
 *   1. The plan screen kept the Going row and the tally from before the phone
 *      was pocketed while the home card moved on: the catch-up after a
 *      reconnect read the two conversations and nothing else.
 *   2. An open DM re-read its messages and not its venue votes or pinned place.
 *   3. The list read put a blocked member back into the going count the
 *      plan's own read had taken them out of.
 *   4. A vote that saved after the tally read had failed left "Needs your
 *      vote" on the home screen.
 *   5. A wide photo was saved cropped tighter than the cropper showed.
 *   6. "Edit photo" on a generated avatar opened a cropper whose Confirm could
 *      only answer that the photo could not be read.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false --testPathPattern=ninthTraceFixes
 */
import { canRecrop } from '../lib/avatarImage';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');

// One `const name = useCallback(...)` statement out of App.js, run against
// stand-ins. The statement ends at the first line that is exactly `  }, [...]);`.
const lift = (name) => {
  const start = APP.indexOf(`  const ${name} = useCallback(`);
  expect(start).toBeGreaterThan(-1);
  const end = APP.slice(start).search(/\n {2}\}, \[[^\]]*\]\);[^\n]*\n/);
  expect(end).toBeGreaterThan(-1);
  const stop = start + end + APP.slice(start + end).indexOf('\n', 1) + 1;
  return APP.slice(start, stop);
};
const run = (source, scope) => {
  const names = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  return new Function(...names, `${source}\nreturn runCatchUp;`)(...names.map((n) => scope[n]));
};

const catchUp = (target) => {
  const calls = [];
  const state = { rosterAttempt: 0 };
  const scope = {
    useCallback: (fn) => fn,
    document: { visibilityState: 'visible' },
    catchUpPendingRef: { current: false },
    catchUpTargetRef: { current: target },
    catchUpOwedRef: { current: true },
    catchUpTimerRef: { current: null },
    runCatchUpRef: { current: null },
    historyReadAtRef: { current: {} },
    heldWhileUpRef: { current: null },
    heldBeforeDrop: () => new Set(),
    CATCHUP_MIN_GAP_MS: 12000,
    setTimeout: (fn, ms) => { calls.push(['timer', ms]); return 1; },
    clearTimeout: () => {},
    loadFlockMessages: (id) => calls.push(['flockMessages', id]),
    loadMoneyState: (id) => calls.push(['money', id]),
    loadFlockVotes: (id) => calls.push(['votes', id]),
    refreshFlockRoster: (id) => calls.push(['roster', id]),
    loadDmMessages: (id) => calls.push(['dmMessages', id]),
    readDmVenueSlotsRef: { current: (id) => calls.push(['dmSlots', id]) },
    setRosterAttempt: (next) => { state.rosterAttempt = next(state.rosterAttempt); calls.push(['planRead', state.rosterAttempt]); },
  };
  const runCatchUp = run(lift('runCatchUp'), scope);
  return { runCatchUp, calls, scope, state };
};

describe('back on the plan screen after the connection dropped', () => {
  test('the screen reads itself again, through the same read that opening it runs', () => {
    const c = catchUp({ screen: 'detail', flockId: 7, dmId: null });
    c.runCatchUp();
    expect(c.calls).toEqual([['planRead', 1]]);
    expect(c.scope.catchUpOwedRef.current).toBe(false);
    // That read is the screen-entry effect, which has the attempt in its deps.
    expect(APP).toMatch(/\}, \[currentScreen, selectedFlockId, loadFlockVotes, rosterAttempt, noteRowlessRead\]\);/);
  });

  test('a flapping connection gets one read in the window, and the rest wait for its end', () => {
    const c = catchUp({ screen: 'detail', flockId: 7, dmId: null });
    c.runCatchUp();
    c.runCatchUp();
    expect(c.calls.filter(([what]) => what === 'planRead')).toHaveLength(1);
    expect(c.calls.filter(([what]) => what === 'timer')).toHaveLength(1);
  });

  test('the return with the socket gone does not wait', () => {
    const c = catchUp({ screen: 'detail', flockId: 7, dmId: null });
    c.runCatchUp();
    c.runCatchUp({ force: true });
    expect(c.calls.filter(([what]) => what === 'planRead')).toHaveLength(2);
  });

  test('a screen with nothing to catch up still reads nothing', () => {
    const c = catchUp({ screen: 'main', flockId: 7, dmId: 5 });
    c.runCatchUp();
    expect(c.calls).toEqual([]);
    expect(c.scope.catchUpOwedRef.current).toBe(false);
  });
});

describe('back in a DM after the connection dropped', () => {
  test('its venue votes and pinned place are read with its messages', () => {
    const c = catchUp({ screen: 'dmDetail', flockId: null, dmId: 5 });
    c.runCatchUp();
    expect(c.calls).toEqual([['dmMessages', 5], ['dmSlots', 5]]);
  });

  test('the reader is the one the thread opens with', () => {
    expect(APP).toMatch(/\}, \[loadDmVenueVotes\]\);\n {2}readDmVenueSlotsRef\.current = readDmVenueSlots;/);
  });

  test('and the plan chat reads what it read before', () => {
    const c = catchUp({ screen: 'chatDetail', flockId: 7, dmId: null });
    c.runCatchUp();
    expect(c.calls.map(([what]) => what)).toEqual(['flockMessages', 'money', 'votes', 'roster']);
  });
});

describe('the going count beside a blocked member', () => {
  test('the list read keeps the count the plan\'s own read settled on', () => {
    expect(APP).toContain('memberCount: old.hiddenAccepted ? Math.max(0, (f.memberCount || 0) - old.hiddenAccepted) : f.memberCount,');
    // The same subtraction the plan's own two readers and the live guest count make.
    expect(APP).toContain('memberCount: Math.max(0, Number(data.going) - (f.hiddenAccepted || 0))');
  });
});

describe('a vote saved after the tally read failed', () => {
  test('counts as a loaded tally, so the home screen goes by it', () => {
    expect(APP).toMatch(/if \(data\?\.tallyUnavailable\) loadFlockVotes\(flockId\);\n(\s*\/\/[^\n]*\n)+\s*else if \(Array\.isArray\(data\?\.votes\)\) votesLoadedRef\.current\.add\(flockId\);/);
    expect(APP).toMatch(/const needsMyVote = \(f\) => \(votesLoadedRef\.current\.has\(f\.id\)/);
  });
});

describe('the photo cropper', () => {
  test('shows a wide photo by its height, which is how the save cuts it', () => {
    // The save: height-fit when wide, width-fit otherwise.
    expect(APP).toMatch(/if \(imgAspect > 1\) \{\s*drawH = containerSize \* cropZoom;\s*drawW = drawH \* imgAspect;\s*\} else \{\s*drawW = containerSize \* cropZoom;\s*drawH = drawW \/ imgAspect;\s*\}/);
    // The preview: the same two fits, chosen once the picture has loaded.
    expect(APP).toContain('onLoad={(e) => setCropWide(e.currentTarget.naturalWidth > e.currentTarget.naturalHeight)}');
    expect(APP).toContain("width: cropWide ? 'auto' : '100%', height: cropWide ? '100%' : 'auto',");
  });

  test('opens on a picture already set only when it can redraw it', () => {
    expect(canRecrop('data:image/jpeg;base64,AAAA')).toBe(true);
    expect(canRecrop('https://api.example.com/api/avatars/bottts/svg?seed=3')).toBe(false);
    expect(canRecrop('/uploads/old.jpg')).toBe(false);
    expect(canRecrop('')).toBe(false);
    expect(canRecrop(null)).toBe(false);
    for (const file of [['components', 'EditProfileForm.js'], ['screens', 'ProfileSettings.js']]) {
      const src = read(...file);
      expect(src).toContain('if (canRecrop(profilePic)) { setCropImageSrc(profilePic); setCropZoom(1); setCropOffset({ x: 0, y: 0 }); } else { setShowPicModal(true); }');
      expect(src).not.toContain('if (profilePic) { setCropImageSrc(profilePic);');
    }
  });
});
