/**
 * PAST FLOCKS + PERSON BIO — the 2026-08 history/rerun/bio drop, locked shut.
 *
 * What shipped, each item a thing a later edit can silently unwind:
 *
 *   1. BIO ON THE OWN-PROFILE EDIT SCREEN. A textarea capped at 200 with a
 *      live counter, saved through the existing profile save, optimistic with
 *      rollback on error. The hardcoded fake bio ("Love exploring new
 *      places!") that no server ever saw is gone for good.
 *
 *   2. BIO ON THE PERSON CARD. Opening someone's sheet lazily fetches
 *      GET /api/users/:id/card; loading draws one quiet skeleton line; a
 *      missing bio (404 = blocked either way, or a backend without the route)
 *      renders NOTHING extra — never an error, never a toast.
 *
 *   3. PAST FLOCKS + "DO IT AGAIN". A Past screen lists completed/cancelled
 *      flocks from GET /api/flocks/history with skeleton loading, an inline
 *      retry on failure (a failed load must never read as "nothing here
 *      yet"), and a rerun that lands in the new flock's chat exactly the way
 *      flock creation does.
 *
 * Source-scanning, not rendering, for the same reason as every other App.js
 * suite here: each fact under test is a call-site choice in a 16,500-line
 * monolith.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false
 */

const fs = require('fs');
const path = require('path');

// The Edit Profile form is mounted by the profile and settings screen (the You
// tab), which left App.js on 2026-08-27 for screens/ProfileSettings.js. The bio
// state it seeds from (profileBio) stayed in App.js, so both files are read: the
// state resolves in the first, the mount in the second.
// The past flocks screen left App.js for screens/PastFlocksScreen.js on
// 2026-09-13, fetched on demand because nothing can land on it at first
// paint. The state, the loader and the rerun handler behind it stayed in
// App.js, so both files are read here as well: the state and the switch arm
// resolve in the first, the screen in the second.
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

/** THE SCREEN ITSELF. It used to be sliced out of App.js between its own
 *  declaration and the next screen's banner, and that end marker rotted
 *  once already when the create screen moved out from underneath it. The
 *  screen is its own file now, screens/PastFlocksScreen.js, which holds
 *  nothing but this screen, so the region is that file from its export
 *  declaration down. Same shape as flockDetailRebuild.test.js. */
function screenRegion() {
  const start = PAST_FLOCKS.indexOf('export default function PastFlocksScreen(');
  expect(start).toBeGreaterThan(-1);
  return PAST_FLOCKS.slice(start);
}

// ═══════════════════════════════════════════════════════════════════════════
// The service wrappers — thin, and shaped exactly like the backend contract
// ═══════════════════════════════════════════════════════════════════════════

describe('api.js wrappers', () => {
  it('getUserCard hits GET /api/users/:id/card', () => {
    expect(API).toContain('export async function getUserCard(id)');
    expect(API).toContain('`/api/users/${id}/card`');
  });

  it('getFlockHistory hits GET /api/flocks/history', () => {
    expect(API).toContain('export async function getFlockHistory()');
    expect(API).toContain("request('/api/flocks/history')");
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

// ═══════════════════════════════════════════════════════════════════════════
// 1. Own bio on the edit-profile screen
// ═══════════════════════════════════════════════════════════════════════════

describe('own bio editing', () => {
  // The form left App.js on 2026-08-26. It was declared inside ProfileScreen,
  // which is declared inside FlockAppInner, and mounted as an element, so
  // React rebuilt its component type on every render of the shell and threw
  // away the DOM holding whatever had been typed, this textarea included. It
  // is components/EditProfileForm.js now, so the whole file is the region.
  // ProfileScreen itself left App.js on 2026-08-27 for screens/ProfileSettings.js,
  // so the Edit Profile mount is now in that screen file, which APP reads.
  const form = fs.readFileSync(
    path.join(__dirname, '..', 'components', 'EditProfileForm.js'),
    'utf8'
  );
  const formCode = codeOnly(form);

  it('the form is still mounted from the profile screen, so this file is not scanning dead code', () => {
    expect(APP).toContain('<EditProfileForm {...editProfileFormProps} />');
  });

  it('the fabricated placeholder bio is gone from the whole app', () => {
    expect(APP).not.toContain('Love exploring new places!');
  });

  it('profileBio is real state seeded from the account, with a setter', () => {
    expect(APP).toContain("const [profileBio, setProfileBio] = useState(authUser?.bio || '')");
  });

  it('the form has a bio textarea capped at 200 with a live counter', () => {
    expect(formCode).toContain('<textarea');
    expect(formCode).toContain('maxLength={200}');
    expect(formCode).toContain('{editBio.length}/200');
    // Belt and braces past maxLength: paste is sliced too.
    expect(formCode).toContain('.slice(0, 200)');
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

// ═══════════════════════════════════════════════════════════════════════════
// 2. Bio on the person card
// ═══════════════════════════════════════════════════════════════════════════

describe('person card bio', () => {
  const open = region('const openUserProfile = useCallback', 'const closeUserProfile');
  const openCode = codeOnly(open);
  const sheet = region('{/* Person card', '{/* Flock Pro paywall');

  it('opening the card lazily fetches the user card', () => {
    expect(openCode).toContain('getUserCard(person.id)');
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

  it('the sheet draws a skeleton line while loading and clamps the bio to 4 lines', () => {
    expect(sheet).toContain("userProfileCard.status === 'loading'");
    expect(sheet).toContain('className="skeleton"');
    expect(sheet).toContain('WebkitLineClamp: 4');
    // Muted, wrapping copy under the name — not a heading.
    expect(sheet).toContain("color: 'var(--text-secondary)'");
  });

  it('the bio renders only when it is for the person on screen', () => {
    const clamped = sheet.slice(0, sheet.indexOf('WebkitLineClamp'));
    expect(clamped).toContain('String(userProfileCard.forId) === String(userProfileTarget.id)');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. Past flocks + Do it again
// ═══════════════════════════════════════════════════════════════════════════

describe('past flocks screen', () => {
  const screen = screenRegion();
  const screenCode = codeOnly(screen);
  const loader = region('const [pastFlocks, setPastFlocks] = useState(null)', 'const handleRerunFlock');
  const rerun = region('const handleRerunFlock = useCallback', '// Load trusted contacts on mount');
  const rerunCode = codeOnly(rerun);

  it('the screen is wired into the boundaried switch', () => {
    // MOUNTED, not called. The screen is a lazy chunk now, so the arm names
    // every value it reads in one prop bag and renders it as an element
    // inside a Suspense boundary. Calling it would bundle it back into the
    // boot chunk and would put its body inside FlockAppInner's own render.
    const arm = region("if (currentScreen === 'pastFlocks') {", "if (currentScreen === 'detail') {");
    expect(arm).toContain('const pastFlocksProps = {');
    expect(arm).toContain('<React.Suspense fallback={<ScreenChunkFallback />}>');
    expect(arm).toContain('<PastFlocksScreen {...pastFlocksProps} />');
    expect(APP).not.toContain('return PastFlocksScreen();');
  });

  it('the chunk is re-armable, so one failed fetch is not permanent', () => {
    // React.lazy remembers a rejected import for ever, so a `const` binding
    // would leave Past flocks dead for the life of the page after one bad
    // fetch. The binding is a `let` and the crash fallback's re-arm rebuilds
    // it.
    expect(APP).toContain("let PastFlocksScreen = React.lazy(() => import('./screens/PastFlocksScreen'));");
    expect(APP).toContain("  PastFlocksScreen = React.lazy(() => import('./screens/PastFlocksScreen'));");
  });

  it('Home links to it from the list header and from the empty state', () => {
    const links = APP.match(/setCurrentScreen\('pastFlocks'\)/g) || [];
    expect(links.length).toBeGreaterThanOrEqual(2);
  });

  it('loading is a skeleton, not a spinner and not the empty state', () => {
    // The row's own shape (FlockCardSkeleton's past form), not ListSkeleton's
    // thumbnail row: a past flock row has no thumbnail.
    expect(screenCode).toContain('{pastFlocksLoading && !pastFlocks && <FlockListSkeleton past label="Loading past flocks" />}');
    expect(screenCode).not.toContain('<ListSkeleton');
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

  it('the real empty state names itself, and carries a bird', () => {
    // This used to read "one quiet sentence, no illustration" and pinned the
    // absence of any mark. From TestFlight build 26: "Birds on empty and
    // error states. Yes. It should be everywhere." So the sentence became a
    // BirdNote. What is still pinned is the part that mattered: this state
    // says plainly that there is nothing here, rather than looking like a
    // load that has not finished.
    // The title alone since its explainer line went with the fine print
    // (2026-11-28).
    expect(screen).toContain('title="Nothing here yet"');
    expect(screen).not.toContain('A flock lands here once its night has been and gone.');
    // Still not the full-bleed EmptyMark flock, which belongs to the Nest and
    // the inbox. A history with nothing in it is a smaller moment than those.
    expect(screenCode).not.toContain('<EmptyMark');
    const around = screenCode.slice(0, screenCode.indexOf('Nothing here yet') + 400);
    expect(around).toContain('<BirdNote');
  });

  it('a failed refresh does not delete the list already on screen', () => {
    // The list render is gated on data only, never on the error flag.
    expect(screenCode).toContain('{pastFlocks && pastFlocks.length > 0 && (');
  });

  it('rows reuse the overlapping avatar-stack pattern and the shared date format', () => {
    expect(screenCode).toContain(".slice(0, 4)");
    expect(screenCode).toContain("marginLeft: j > 0 ? '-6px' : 0");
    expect(screenCode).toContain("{ month: 'short', day: 'numeric' }");
  });

  it('Do it again shows a pending state and blocks double-taps', () => {
    expect(screenCode).toContain("busy ? 'Starting…' : 'Do it again'");
    expect(screenCode).toContain('disabled={busy}');
    expect(rerunCode).toContain('if (rerunningFlockId) return');
  });

  it('a rerun the server reports closed is not opened as tonight\'s plan', () => {
    // The server answers 201 with closed:true when the plan it just made
    // ended before its invites landed. Opening that as voting would show a
    // finished plan as open.
    expect(rerunCode).toContain('if (data.closed) {');
    expect(rerunCode.indexOf('if (data.closed) {')).toBeLessThan(rerunCode.indexOf('newlyCreatedFlockRef.current = f.id'));
  });

  it('a rerun lands in the new chat exactly the way flock creation does', () => {
    expect(rerunCode).toContain('newlyCreatedFlockRef.current = f.id');
    expect(rerunCode).toContain('setFlocks(prev => [...prev, newFlock])');
    expect(rerunCode).toContain('setSelectedFlockId(f.id)');
    expect(rerunCode).toContain("setCurrentScreen('chatDetail')");
  });

  it('the rerun never asks for a time that has already happened', () => {
    // The old event_time rolls forward a week at a time until it is ahead.
    expect(rerunCode).toContain('next.setDate(next.getDate() + 7)');
  });

  // Lifted out of App.js and executed. The server answers 201 with
  // invitesFailed when the plan was made and its invites could not be sent;
  // it used to answer 500, and the tap again made a second copy.
  const OPEN = 'const handleRerunFlock = useCallback(async (pf) => {';
  const CLOSE = '\n  }, [rerunningFlockId, authUser, needsEmailVerification, showToast]);';
  const RERUN_BODY = APP.slice(APP.indexOf(OPEN) + OPEN.length, APP.indexOf(CLOSE, APP.indexOf(OPEN)));
  const runRerun = async (answer) => {
    const scope = {
      rerunningFlockId: null,
      setRerunningFlockId: jest.fn(),
      rerunFlock: jest.fn().mockResolvedValue(answer),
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
    // eslint-disable-next-line no-new-func
    const run = new Function(...names, 'pf', `return (async () => {${RERUN_BODY}})();`);
    await run(...names.map((n) => scope[n]), { id: 10, name: 'Friday', event_time: null });
    return scope;
  };
  const MADE = { id: 44, name: 'Friday', status: 'planning', creator_id: 2 };

  it('the lift found the real handler', () => {
    expect(RERUN_BODY).toContain('await rerunFlock(pf.id, { event_time: eventTime })');
  });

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

  it('no em dashes in any of the new user-visible copy', () => {
    for (const src of [screenCode, rerunCode]) {
      const strings = src.match(/'[^'\n]*'|"[^"\n]*"/g) || [];
      for (const s of strings) expect(s).not.toContain('—');
    }
  });
});
