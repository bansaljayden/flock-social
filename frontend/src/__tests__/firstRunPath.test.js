/** What a brand new account meets, and what it is told. */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const REPO = path.join(SRC, '..', '..');

const APP = fs.readFileSync(path.join(SRC, 'App.js'), 'utf8');
const MAP = fs.readFileSync(path.join(SRC, 'components', 'map', 'MapLibreMapView.js'), 'utf8');
// The loaders and their error flags are still App.js's, so only the last block below,
// which asserts on what the LIST renders from them, reads this instead.
const CHAT_LIST = fs.readFileSync(path.join(SRC, 'screens', 'ChatListScreen.js'), 'utf8');
const AUTH_ROUTES = fs.readFileSync(path.join(REPO, 'backend', 'routes', 'auth.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(SRC, 'index.js'), 'utf8');

// Comments are prose, not behaviour.
function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

// The source between two anchors, with the anchors included, so a slice cannot
// silently become empty and pass every `not.toMatch` in the file.
function region(source, startAnchor, endAnchor) {
  const start = source.indexOf(startAnchor);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end + endAnchor.length);
}

describe('the location prompt waits for a map to be on screen', () => {
  it('the persistent map layer is mounted by a latch, not at boot', () => {
    const shell = codeOnly(region(
      APP,
      'const isExploreVisible =',
      '<ExploreScreenView {...exploreScreenProps} />'
    ));

    // The latch itself: set the first time Discover is visible, never cleared.
    expect(shell).toMatch(/const exploreEverVisibleRef = useRef\(false\)/);
    expect(shell).toMatch(/if \(isExploreVisible\) exploreEverVisibleRef\.current = true/);
    expect(shell).toMatch(/const exploreMounted = exploreEverVisibleRef\.current/);

    // And the render actually reads it.
    expect(shell).toMatch(/\{exploreMounted && \(/);
  });

  it('the map still locates itself once it is mounted', () => {
    // The fix is about WHEN the component mounts.
    const init = codeOnly(region(
      MAP,
      'const MapLibreMapView = React.memo(',
      'const rehydrateAfterStyleSwap'
    ));
    // Asserted as a property rather than as one spelling.
    expect(init).toMatch(/await getUserLocation\(\)/);
    expect(init).toMatch(/initialCenter/);
    // The two legitimate reasons not to ask, and only those two: the caller
    // already knows where to open, or the person turned the switch off.
    expect(init).toMatch(/locationAllowed/);
  });

  it('the venue load on mount still refuses to ask on an unanswered device', () => {
    // The sibling gate. Both boot paths into the OS dialog have to stay shut;
    // closing one and reopening the other is the whole history here.
    const effect = codeOnly(region(
      APP,
      'if (venueLoadAttemptedRef.current) return;',
      '}, [requestUserLocation]);'
    ));
    expect(effect).toMatch(/localStorage\.getItem\('flock_location_enabled'\) === 'false'\) return/);
    expect(effect).toMatch(/if \(alreadyAnswered\) requestUserLocation\(\)/);
    // An unconditional call is the regression. The only requestUserLocation()
    // in this effect must be the guarded one.
    expect(effect.match(/requestUserLocation\(\)/g)).toHaveLength(1);
  });
});

describe('the confirmation link says what happened', () => {
  // Every outcome that can arrive in ?email_verified=, read off the two places that send
  // one rather than copied from them.
  const VERIFY_PAGE = fs.readFileSync(path.join(__dirname, '..', 'components', 'auth', 'VerifyEmailPage.js'), 'utf8');
  const page = codeOnly(VERIFY_PAGE);
  const verifyHandler = codeOnly(region(
    AUTH_ROUTES,
    "router.get('/verify-email'",
    "router.post('/resend-verification'"
  ));
  const backendOutcomes = [...page.matchAll(/land(?:On|AfterAnswer)\('([^']+)', forVenue\)/g)].map((m) => m[1])
    .concat([...page.matchAll(/land(?:On|AfterAnswer)\([^;]*?\? '([^']+)' : '([^']+)', forVenue\)/g)].flatMap((m) => [m[1], m[2]]))
    .concat([...verifyHandler.matchAll(/email_verified=([A-Za-z0-9_]+)/g)].map((m) => m[1]));

  const copyBlock = codeOnly(region(APP, 'const EMAIL_VERIFIED_COPY = {', '};'));
  const frontendOutcomes = [...copyBlock.matchAll(/^\s*([A-Za-z0-9_]+):\s*'/gm)].map((m) => m[1]);

  it('the backend really does redirect with a set of outcomes', () => {
    expect(backendOutcomes.length).toBeGreaterThanOrEqual(4);
    expect(backendOutcomes).toContain('1');
    expect(backendOutcomes).toContain('expired');
    expect(backendOutcomes).toContain('invalid');
  });

  it('the app has a sentence for every outcome the backend can send', () => {
    for (const outcome of backendOutcomes) {
      expect(frontendOutcomes).toContain(outcome);
    }
  });

  it('every sentence is a sentence, and none of them contains an em dash', () => {
    const sentences = [...copyBlock.matchAll(/:\s*'([^']+)'/g)].map((m) => m[1]);
    expect(sentences).toHaveLength(frontendOutcomes.length);
    for (const sentence of sentences) {
      expect(sentence.length).toBeGreaterThan(15);
      expect(sentence).not.toContain('—');
    }
  });

  it('the parameter is read once, at module scope, and taken off the URL', () => {
    const reader = codeOnly(region(APP, 'function readEmailVerifiedOutcome()', 'const EMAIL_VERIFIED_OUTCOME ='));
    expect(reader).toMatch(/params\.get\('email_verified'\)/);
    // Stripped, so a refresh cannot replay a message about a token that was
    // spent the first time.
    expect(reader).toMatch(/params\.delete\('email_verified'\)/);
    expect(reader).toMatch(/replaceState/);
    // An outcome this build does not know is still a failed confirmation.
    expect(reader).toMatch(/: 'error'/);
  });

  it('the notice is rendered whether or not this device holds a session', () => {
    const app = codeOnly(APP);
    expect(app).toMatch(/const noticeText = linkText \|\| sessionNote/);
    // linkText is linkNote, except that a good link opened where nobody is
    // signed in sends the person back to the app they signed up in.
    expect(app).toMatch(/const linkText = \(linkNote === EMAIL_VERIFIED_COPY\[1\] && !authUser && !isNativeShell\(\)\)\s*\? EMAIL_VERIFIED_SIGNED_OUT_COPY\s*: linkNote;/);
    expect(APP).toMatch(/const EMAIL_VERIFIED_SIGNED_OUT_COPY = 'Your email is confirmed\. Go back to the Flock app, or sign in here\.';/);
    // The link can be opened in a browser that is already signed in.
    expect(app.match(/\{notice\}/g).length).toBeGreaterThanOrEqual(2);
    expect(app).toMatch(/\{notice\}\s*<FlockAppInner/);
  });

  it('a dead link asks for a live one itself, once, for an unconfirmed session only', () => {
    const app = codeOnly(APP);
    const effect = region(app, 'const deadLinkResentRef = useRef(false);', '}, [authUser, venueLoginFlag]);');
    // Only the two outcomes that mean "this link is no good".
    expect(effect).toMatch(/EMAIL_VERIFIED_OUTCOME !== 'expired' && EMAIL_VERIFIED_OUTCOME !== 'invalid'/);
    // Only for a session that is still unconfirmed, and only once a page load.
    expect(effect).toMatch(/authUser\.email_verified !== false/);
    expect(effect).toMatch(/deadLinkResentRef\.current = true/);
    // A venue link for a load that came to run a venue (venueLinkResend.test.js runs it).
    expect(effect).toMatch(/resendVerificationEmail\(\{ venue: venueLoginFlag \|\| hasVenueIntent\(\) \}\)/);
    // A refused or unsent mail never claims a link is on its way.
    expect(effect).toMatch(/mailRefused \|\| data\?\.verificationSent === false\) return/);
    // And the signed-out sentence says what to do rather than "ask Flock".
    expect(copyBlock).not.toMatch(/Ask Flock/);
  });

  it('index.js still boots the app for that URL rather than the marketing page', () => {
    // The whole redirect lands on "/", which is the marketing site on the web.
    expect(codeOnly(INDEX)).toMatch(/APP_INTENT_PARAMS = \[[^\]]*'email_verified'/);
  });
});

describe('a failed list read is not an empty account', () => {
  it('the flock fetch records the failure instead of emptying the list', () => {
    const loader = codeOnly(region(APP, 'const loadFlocks = useCallback(', 'useEffect(() => { loadFlocks(); }'));
    expect(loader).toMatch(/setFlocksError\(/);
    // setFlocks([]) in the catch is the defect verbatim: it is indistinguishable
    // from an account with no plans in it.
    const catchBlock = loader.slice(loader.indexOf('.catch('));
    expect(catchBlock).not.toMatch(/setFlocks\(\[\]\)/);
  });

  it('the Nest empty state waits for an answer that was not a failure', () => {
    // The loading shape, the failure and the empty state all stand in the
    // hero slot since 2026-11-06, in that order.
    const nest = codeOnly(region(APP, "<NestHeroSkeleton label=\"Loading your flocks\" />", "'No flocks yet'}</h2>"));
    expect(nest).toMatch(/!flocksLoading && flocksError &&/);
    // liveFlocks: the same array the list draws, finished plans excluded.
    expect(nest).toMatch(/!flocksLoading && !flocksError && liveFlocks\.length === 0/);
    // The retry has to run the same read the screen ran.
    expect(nest).toMatch(/onClick=\{loadFlocks\}/);
  });

  it('the DM fetch records its failure too', () => {
    const loader = codeOnly(region(APP, 'const loadDmConversations = useCallback(', 'useEffect(() => { loadDmConversations(); }'));
    expect(loader).toMatch(/setDmsError\(/);
    // A bare `.catch(() => {})` is how this one hid for as long as it did.
    expect(loader).not.toMatch(/\.catch\(\(\) => \{\}\)/);
  });

  it('the Messages empty state is gated on both reads', () => {
    const list = codeOnly(region(CHAT_LIST, 'const conversationsError =', "'No conversations yet'"));
    expect(list).toMatch(/const conversationsError = flocksError \|\| dmsError/);
    expect(list).toMatch(/!conversationsLoading && conversationsError &&/);
    expect(list).toMatch(/!conversationsLoading && !conversationsError && filteredDms\.length === 0/);
    expect(list).toMatch(/onClick=\{retryConversations\}/);
  });
});
