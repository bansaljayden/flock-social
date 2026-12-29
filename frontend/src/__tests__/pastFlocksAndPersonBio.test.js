/**
 * A textarea capped at 200 with a live counter, saved through the existing profile save,
 * optimistic with rollback on error.
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');
const { liftCallback } = require('./helpers/liftSource.cjs');
const EditProfileForm = require('../components/EditProfileForm').default;

// The bio state it seeds from (profileBio) stayed in App.js, so both files are read: the
// state resolves in the first, the mount in the second.
const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'PastFlocksScreen.js'), 'utf8');
const PAST_FLOCKS = fs.readFileSync(
  path.join(__dirname, '..', 'screens', 'PastFlocksScreen.js'),
  'utf8'
);
const API = fs.readFileSync(
  path.join(__dirname, '..', 'services', 'api.js'),
  'utf8'
);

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

/**
 * The screen is its own file now, screens/PastFlocksScreen.js, which holds nothing but
 * this screen, so the region is that file from its export declaration down.
 */
function screenRegion() {
  const start = PAST_FLOCKS.indexOf('export default function PastFlocksScreen(');
  expect(start).toBeGreaterThan(-1);
  return PAST_FLOCKS.slice(start);
}


describe('api.js wrappers', () => {
  // The real client, against a fetch that only keeps what it was asked for.
  const askedFor = async (read) => {
    const blocked = global.fetch;
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}), text: async () => '{}' }));
    try {
      await read(jest.requireActual('../services/api'));
      return global.fetch.mock.calls.map(([url, init]) => `${(init && init.method) || 'GET'} ${String(url).replace(/^https?:\/\/[^/]+/, '')}`);
    } finally {
      global.fetch = blocked;
    }
  };

  it('getUserCard hits GET /api/users/:id/card', async () => {
    expect(await askedFor((api) => api.getUserCard(41))).toEqual(['GET /api/users/41/card']);
  });

  it('getFlockHistory hits GET /api/flocks/history', async () => {
    expect(await askedFor((api) => api.getFlockHistory())).toEqual(['GET /api/flocks/history']);
  });

  it('rerunFlock POSTs /api/flocks/:id/rerun with the same event_time field createFlock sends', () => {
    const at = API.indexOf('export async function rerunFlock');
    expect(at).toBeGreaterThan(-1);
    const fn = API.slice(at, API.indexOf('\n}', at));
    expect(fn).toContain('`/api/flocks/${id}/rerun`');
    expect(fn).toContain("method: 'POST'");
    expect(fn).toContain('event_time');
  });

  it('updateProfile carries the bio field on the existing PUT', () => {
    const at = API.indexOf('export async function updateProfile');
    const fn = API.slice(at, API.indexOf('\n}', at));
    expect(fn).toContain('bio');
    expect(fn).toContain("'/api/users/profile'");
  });
});


describe('own bio editing', () => {
  const form = fs.readFileSync(
    path.join(__dirname, '..', 'components', 'EditProfileForm.js'),
    'utf8'
  );
  it('profileBio is real state seeded from the account, with a setter', () => {
    expect(APP).toContain("const [profileBio, setProfileBio] = useState(authUser?.bio || '')");
  });

  it('the form has a bio textarea capped at 200 with a live counter', () => {
    render(React.createElement(EditProfileForm, { authUser: { email: 'sam@example.com' }, colors: {}, styles: {}, profileBio: 'Night owl', profileName: 'Sam', profilePhone: '' }));
    const bio = screen.getByLabelText('Bio');
    expect(bio.tagName).toBe('TEXTAREA');
    expect(bio.maxLength).toBe(200);
    expect(screen.getByText('9/200')).toBeTruthy();
    // A paste is cut too, whatever the attribute lets through.
    fireEvent.change(bio, { target: { value: 'a'.repeat(250) } });
    expect(bio.value).toHaveLength(200);
    expect(screen.getByText('200/200')).toBeTruthy();
  });

  it('the bio rides the existing save, optimistically, and rolls back on error', () => {
    const save = codeOnly(form.slice(form.indexOf('const handleSaveProfile')));
    // Optimistic write happens BEFORE the await...
    const optimisticAt = save.indexOf('setProfileBio(trimmedBio)');
    const awaitAt = save.indexOf('await updateProfile(payload)');
    expect(optimisticAt).toBeGreaterThan(-1);
    expect(awaitAt).toBeGreaterThan(optimisticAt);
    // ...the payload carries it...
    expect(save).toContain('bio: trimmedBio');
    // ...and the catch puts the old value back.
    expect(save).toContain('setProfileBio(prevBio)');
  });
});


describe('person card bio', () => {
  const open = region('const openUserProfile = useCallback', 'const closeUserProfile');
  const openCode = codeOnly(open);
  const sheet = region('{userProfileTarget && (', '{paywallTrigger && (');

  it('opening the card lazily fetches the user card', async () => {
    const state = { card: null };
    const scope = {
      useCallback: (fn) => fn,
      setProfileBlockStep: () => {},
      setProfileBlocking: () => {},
      setProfileRemoveStep: () => {},
      friendStatusesRef: { current: { 41: 'friends' } },
      settleFromServer: () => {},
      setUserProfileTarget: () => {},
      setUserProfileCard: (next) => { state.card = typeof next === 'function' ? next(state.card) : next; },
      getUserCard: jest.fn(async () => ({ bio: ' Night owl ' })),
    };
    const source = `${liftCallback(APP, 'openUserProfile')}\nreturn openUserProfile;`;
    new Function(...Object.keys(scope), source)(...Object.values(scope))({ id: 41, name: 'Ana' });
    expect(state.card).toEqual({ forId: 41, status: 'loading', bio: null });
    await new Promise((done) => setTimeout(done, 0));
    expect(scope.getUserCard).toHaveBeenCalledWith(41);
    expect(state.card).toEqual({ forId: 41, status: 'done', bio: 'Night owl' });
  });

  it('a failed or missing card renders nothing extra: no toast, no error state', () => {
    // The catch resolves to bio null and NOTHING else — a missing bio is not
    // something to apologize for, and a block must not announce itself.
    expect(openCode).not.toContain('showToast');
    expect(openCode).toContain('bio: null');
  });

  it('a slow answer for the last person cannot land on the next one', () => {
    // Both settle paths check the reply is still for the open sheet.
    const guards = openCode.match(/String\(prev\.forId\) !== String\(person\.id\)/g) || [];
    expect(guards.length).toBe(2);
  });

  it('the bio renders only when it is for the person on screen', () => {
    const clamped = sheet.slice(0, sheet.indexOf('WebkitLineClamp'));
    expect(clamped).toContain('String(userProfileCard.forId) === String(userProfileTarget.id)');
  });
});


describe('past flocks screen', () => {
  const screen = screenRegion();
  const screenCode = codeOnly(screen);
  const loader = region('const [pastFlocks, setPastFlocks] = useState(null)', 'const handleRerunFlock');
  const rerun = region('const handleRerunFlock = useCallback', '// Load trusted contacts on mount');
  const rerunCode = codeOnly(rerun);

  it('the screen is wired into the boundaried switch', () => {
    const arm = region("if (currentScreen === 'pastFlocks') {", "if (currentScreen === 'detail') {");
    expect(arm).toContain('const pastFlocksProps = {');
    expect(arm).toContain('<React.Suspense fallback={<ScreenChunkFallback />}>');
    expect(arm).toContain('<PastFlocksScreen {...pastFlocksProps} />');
  });

  it('the chunk is re-armable, so one failed fetch is not permanent', () => {
    // React.lazy remembers a rejected import for ever, so a `const` binding would leave
    // Past flocks dead for the life of the page after one bad fetch.
    expect(APP).toContain("let PastFlocksScreen = React.lazy(() => import('./screens/PastFlocksScreen'));");
    expect(APP).toContain("  PastFlocksScreen = React.lazy(() => import('./screens/PastFlocksScreen'));");
  });

  it('a failed load shows an inline retry, never the empty state', () => {
    // The retry button re-runs the loader...
    expect(screenCode).toContain('onClick={loadPastFlocks}');
    expect(screen).toContain('Try again');
    // ...and the empty sentence is triple-gated: no error, and a fetch that
    // actually landed (pastFlocks starts null until one does).
    const emptyGate = screenCode.slice(0, screenCode.indexOf('Nothing here yet'));
    expect(emptyGate).toContain('!pastFlocksError && pastFlocks && pastFlocks.length === 0');
    expect(codeOnly(loader)).toContain('useState(null)');
  });

  it('a failed refresh does not delete the list already on screen', () => {
    // The list render is gated on data only, never on the error flag.
    expect(screenCode).toContain('{pastFlocks && pastFlocks.length > 0 && (');
  });

  it('Do it again shows a pending state and blocks double-taps', () => {
    expect(screenCode).toContain("busy ? 'Starting…' : 'Do it again'");
    expect(screenCode).toContain('disabled={busy}');
    expect(rerunCode).toContain('if (rerunningFlockId) return');
  });

  it('a rerun the server reports closed is not opened as tonight\'s plan', () => {
    // Opening that as voting would show a finished plan as open.
    expect(rerunCode).toContain('if (data.closed) {');
    expect(rerunCode.indexOf('if (data.closed) {')).toBeLessThan(rerunCode.indexOf('newlyCreatedFlockRef.current = f.id'));
  });

  it('a rerun lands in the new chat exactly the way flock creation does', () => {
    expect(rerunCode).toContain('newlyCreatedFlockRef.current = f.id');
    expect(rerunCode).toContain('setFlocks(prev => [...prev.filter(p => p.id !== f.id), newFlock])');
    expect(rerunCode).toContain('setSelectedFlockId(f.id)');
    expect(rerunCode).toContain("setCurrentScreen('chatDetail')");
  });

  it('the rerun never asks for a time that has already happened', () => {
    // The old event_time rolls forward a week at a time until it is ahead.
    expect(rerunCode).toContain('next.setDate(next.getDate() + 7)');
  });

  // Lifted out of App.js and executed.
  const OPEN = 'const handleRerunFlock = useCallback(async (pf) => {';
  const CLOSE = '\n  }, [rerunningFlockId, authUser, needsEmailVerification, showToast]);';
  const RERUN_BODY = APP.slice(APP.indexOf(OPEN) + OPEN.length, APP.indexOf(CLOSE, APP.indexOf(OPEN)));
  const STARTED_PLAN = APP.slice(APP.indexOf('const startedPlan = '), APP.indexOf('\n});', APP.indexOf('const startedPlan = ')) + 4);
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
    const run = new Function(...names, 'pf', `${STARTED_PLAN}\nreturn (async () => {${RERUN_BODY}})();`);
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

  it('an answer naming a plan the list already holds does not list it twice', async () => {
    const s = await runRerun({ flock: MADE, invited_user_ids: [1, 6] });
    const listed = s.setFlocks.mock.calls[0][0]([{ id: 7 }, { id: 44, name: 'Friday' }]);
    expect(listed.map((p) => p.id)).toEqual([7, 44]);
    expect(listed[1].invitesOut).toBe(true);
  });

  it('a rerun that lands after they have moved on says where the plan is and opens nothing', async () => {
    const s = await runRerun({ flock: MADE, invited_user_ids: [1, 6] }, 'dm:7');
    expect(s.setFlocks).toHaveBeenCalledTimes(1);
    expect(s.setSelectedFlockId).not.toHaveBeenCalled();
    expect(s.setCurrentScreen).not.toHaveBeenCalled();
    expect(s.showToast).toHaveBeenCalledWith('Friday is in your plans.');
  });
});
