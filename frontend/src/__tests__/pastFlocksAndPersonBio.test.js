/**
 * A textarea capped at 200 with a live counter, saved through the existing profile save,
 * optimistic with rollback on error.
 */

const fs = require('fs');
const path = require('path');

// The bio state it seeds from (profileBio) stayed in App.js, so both files are read: the
// state resolves in the first, the mount in the second.
const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'PastFlocksScreen.js'), 'utf8');
/** Comments dropped, so prose naming a pattern cannot pass a test the code
 *  did not earn. */
function codeOnly(src) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

function region(startMarker, endMarker) {
  const start = APP.indexOf(startMarker);
  const end = APP.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return APP.slice(start, end);
}

describe('person card bio', () => {
  const open = region('const openUserProfile = useCallback', 'const closeUserProfile');
  const openCode = codeOnly(open);
  it('a slow answer for the last person cannot land on the next one', () => {
    // Both settle paths check the reply is still for the open sheet.
    const guards = openCode.match(/String\(prev\.forId\) !== String\(person\.id\)/g) || [];
    expect(guards.length).toBe(2);
  });
});


describe('past flocks screen', () => {
  // Lifted out of App.js and executed.
  const OPEN = 'const handleRerunFlock = useCallback(async (pf) => {';
  const CLOSE = '\n  }, [rerunningFlockId, authUser, needsEmailVerification, showToast]);';
  const RERUN_BODY = APP.slice(APP.indexOf(OPEN) + OPEN.length, APP.indexOf(CLOSE, APP.indexOf(OPEN)));
  const runRerun = async (answer, movedTo = 'past') => {
    const hereRef = { current: 'past' };
    const scope = {
      rerunningFlockId: null,
      setRerunningFlockId: jest.fn(),
      hereRef,
      rerunFlock: jest.fn(async () => { hereRef.current = movedTo; return answer; }),
      showToast: jest.fn(),
      authUser: { id: 2, name: 'Bob' },
      formatEventTime: () => 'Fri 7:00 PM',
      resolveVenuePhoto: () => null,
      hapticSuccess: jest.fn(),
      newlyCreatedFlockRef: { current: null },
      setFlocks: jest.fn(),
      setSelectedFlockId: jest.fn(),
      setCurrentScreen: jest.fn(),
      needsEmailVerification: () => false,
    };
    const names = Object.keys(scope);
    const run = new Function(...names, 'pf', `return (async () => {${RERUN_BODY}})();`);
    await run(...names.map((n) => scope[n]), { id: 10, name: 'Friday', event_time: null });
    return scope;
  };
  const MADE = { id: 44, name: 'Friday', status: 'planning', creator_id: 2 };

  it('a plan made without its invites is opened, and says the invites did not go out', async () => {
    const s = await runRerun({ flock: MADE, invited_user_ids: [], invitesFailed: true });
    expect(s.setSelectedFlockId).toHaveBeenCalledWith(44);
    expect(s.setCurrentScreen).toHaveBeenCalledWith('chatDetail');
    expect(s.showToast).toHaveBeenCalledWith('Your new plan is ready, but the invites did not go out. Invite people from the plan.', 'warning');
  });

  it('a rerun whose invites landed opens the plan and says nothing more', async () => {
    const s = await runRerun({ flock: MADE, invited_user_ids: [1, 6] });
    expect(s.setCurrentScreen).toHaveBeenCalledWith('chatDetail');
    expect(s.showToast).not.toHaveBeenCalled();
  });

  it('a rerun that lands after they have moved on says where the plan is and opens nothing', async () => {
    const s = await runRerun({ flock: MADE, invited_user_ids: [1, 6] }, 'dm:7');
    expect(s.setFlocks).toHaveBeenCalledTimes(1);
    expect(s.setSelectedFlockId).not.toHaveBeenCalled();
    expect(s.setCurrentScreen).not.toHaveBeenCalled();
    expect(s.showToast).toHaveBeenCalledWith('Friday is in your plans.');
  });
});
