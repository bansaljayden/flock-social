/** A still bird is a COMPOSITE. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render } = require('@testing-library/react');
const {
  BirdieStill,
  BIRDIE,
  WARM_BIRD,
} = require('../components/ui/BirdieBird');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'AddFriends.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'RevenueScreen.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'FlockDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'CreateScreen.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'PastFlocksScreen.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'PaymentSheets.js'), 'utf8')
  // The count below is about those two mounts, so this file is read here.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'birdie', 'BirdiePanel.js'), 'utf8')
  // Two components that render their own empty and error states: the New
  // Message sheet and the Roost insight cards.
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'NewDmModal.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'VenueInsightCards.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'overlays', 'VenueDetailSheet.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');
// The crash nets live outside the app tree and are read on their own: a bird
// counted in APP would not prove the error page has one.
const ERROR_BOUNDARY_SRC = fs.readFileSync(path.join(__dirname, '..', 'components', 'ErrorBoundary.js'), 'utf8');
const INDEX_SRC = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const BIRD_SRC = fs.readFileSync(
  path.join(__dirname, '..', 'components', 'ui', 'BirdieBird.js'),
  'utf8'
);
const PUBLIC_BIRDIE = path.join(__dirname, '..', '..', 'public', 'birdie');

/** The stretch of APP starting at `anchor`, `span` characters long. */
function after(anchor, span = 700) {
  const i = APP.indexOf(anchor);
  expect(i).toBeGreaterThan(-1);
  return APP.slice(i, i + span);
}

/** The stretch of APP ending at `anchor`, `span` characters long. */
function before(anchor, span = 900) {
  const i = APP.indexOf(anchor);
  expect(i).toBeGreaterThan(-1);
  return APP.slice(Math.max(0, i - span), i);
}

describe('BirdieStill is a true composite (the blurry-face landmine)', () => {
  test('renders the head layer over the body, for both birds', () => {
    for (const bird of [BIRDIE, WARM_BIRD]) {
      const { container, unmount } = render(
        React.createElement(BirdieStill, { size: 84, bird })
      );
      const imgs = [...container.querySelectorAll('img')];
      const srcs = imgs.map((img) => img.getAttribute('src'));
      // Body AND head. The body alone is the known-bad state: its head is
      // deliberately soft so the sharp head can composite over it.
      expect(srcs).toContain(`${bird.body}-400.png`);
      expect(srcs).toContain(`${bird.head}-400.png`);
      // Head must paint over the body: later in document order, same box.
      expect(srcs.indexOf(`${bird.head}-400.png`)).toBeGreaterThan(
        srcs.indexOf(`${bird.body}-400.png`)
      );
      unmount();
    }
  });

  test('serves WebP through <picture> with the PNG kept as fallback', () => {
    const { container } = render(React.createElement(BirdieStill, {}));
    const sources = [...container.querySelectorAll('picture > source')];
    expect(sources.length).toBe(2);
    for (const source of sources) {
      expect(source.getAttribute('type')).toBe('image/webp');
      // 1x and 2x, same pairing as everything else that draws these photos.
      expect(source.getAttribute('srcset')).toMatch(/-400\.webp 1x, .*\.webp 2x/);
    }
    for (const img of container.querySelectorAll('picture > img')) {
      expect(img.getAttribute('srcset')).toMatch(/-400\.png 1x, .*\.png 2x/);
      // Decorative: the copy beside the bird carries the meaning.
      expect(img.getAttribute('alt')).toBe('');
    }
  });

  test('reserves its box before the photos arrive (no layout shift)', () => {
    const { container } = render(
      React.createElement(BirdieStill, { size: 84 })
    );
    const wrap = container.firstChild;
    expect(wrap.style.width).toBe('84px');
    expect(wrap.style.height).toBe('84px');
    expect(wrap.getAttribute('aria-hidden')).toBe('true');
  });

  test('every file the <picture> pairs can choose actually exists', () => {
    for (const bird of [BIRDIE, WARM_BIRD]) {
      for (const stem of [bird.body, bird.head]) {
        const base = path.basename(stem);
        for (const suffix of ['-400.png', '.png', '-400.webp', '.webp']) {
          const file = path.join(PUBLIC_BIRDIE, `${base}${suffix}`);
          expect(fs.existsSync(file)).toBe(true);
        }
      }
    }
  });
});

describe('BirdieStill costs nothing at rest', () => {
  test('mounts no listeners, observers, or animation frames', () => {
    const addWindow = jest.spyOn(window, 'addEventListener');
    const raf = jest.spyOn(window, 'requestAnimationFrame');
    const io = jest.fn();
    const origIO = global.IntersectionObserver;
    global.IntersectionObserver = io;
    try {
      const { unmount } = render(React.createElement(BirdieStill, {}));
      const listened = addWindow.mock.calls.map((c) => c[0]);
      expect(listened).not.toContain('pointermove');
      expect(listened).not.toContain('pointerdown');
      expect(listened).not.toContain('scroll');
      expect(raf).not.toHaveBeenCalled();
      expect(io).not.toHaveBeenCalled();
      unmount();
    } finally {
      global.IntersectionObserver = origIO;
      addWindow.mockRestore();
      raf.mockRestore();
    }
  });

  test('the animated BirdieBird stays confined to the Birdie chat surface', () => {
    // Two mounts: the empty-state Birdie and the behind-the-thread whisper, both inside
    // the AI panel.
    const mounts = APP.match(/<BirdieBird\b/g) || [];
    expect(mounts.length).toBe(2);
  });
});

describe('empty AND error states carry a bird', () => {
  test('promotions: bird rides the branch the error guard already suppresses', () => {
    const block = before('No promotions yet. Create your first one!', 1800);
    expect(block).toContain('venueListErrors.promotions ? null');
    expect(block).toContain('BirdieStill');
  });

  test('incoming flocks: same structure, cobalt bird', () => {
    const block = before('No flock has you in its vote yet</p>', 1400);
    expect(block).toContain('!venueListLoaded.incomingFlocks ? (');
    expect(block).toContain(
      'venueListErrors.incomingFlocks || venueListErrors.incomingFlocksLocked'
    );
    expect(block).toContain('BirdieStill');
  });

  test('reviews: the true-empty gets the bird', () => {
    expect(
      before('No reviews yet. Reviews from Flock users will appear here.</p>')
    ).toContain('BirdieStill');
  });

  // This is the assertion that replaced "the error banners stay bird-free".
  test('the four venue banners each render a bird', () => {
    for (const banner of [
      "We couldn't load your promotions",
      "We couldn't load the flocks with you in their vote",
      "We couldn't load your events",
      "We couldn't load your reviews",
    ]) {
      const i = APP.indexOf(banner);
      expect(i).toBeGreaterThan(-1);
      // The BirdNote opens above its own body copy.
      expect(APP.slice(Math.max(0, i - 500), i)).toContain('<BirdNote');
    }
  });

  test('every error state still says the read failed, and still offers a retry', () => {
    // The half of the retired rule that survives it. A bird beside a failure
    // is company; a bird INSTEAD of the sentence would be the lie.
    for (const banner of [
      "We couldn't load your promotions. Nothing has been deleted.",
      "We couldn't load the flocks with you in their vote.",
      "We couldn't load your events. Nothing has been deleted.",
      "We couldn't load your reviews. Nothing has been deleted.",
    ]) {
      const i = APP.indexOf(banner);
      expect(i).toBeGreaterThan(-1);
      const window = APP.slice(i, i + 700);
      expect(window).toContain('Try again');
    }
    // And the failed read must never borrow the empty state's words.
    const failedBranch = APP.slice(
      APP.indexOf('venueListErrors.reviews ? ('),
      APP.indexOf('Ratings unavailable right now.')
    );
    expect(failedBranch.length).toBeGreaterThan(0);
    expect(failedBranch).not.toContain('No reviews yet');
  });

  test('the states named by hand in the report all have one', () => {
    const anchored = [
      ['blocked accounts, failed read', '{blockedError}'],
      ['blocked accounts, empty', 'You have not blocked anyone'],
      ['past flocks, failed read', '{pastFlocksError}'],
      ['past flocks, empty', 'title="Nothing here yet"'],
      ['a person search that found nobody', 'No friends by that name'],
      ['a flock that no longer exists', "This flock isn't open anymore"],
    ];
    for (const [label, anchor] of anchored) {
      const i = APP.indexOf(anchor);
      expect([label, i]).not.toEqual([label, -1]);
      const around = APP.slice(Math.max(0, i - 700), i + 200);
      expect([label, /<BirdNote|<BirdieStill/.test(around)]).toEqual([label, true]);
    }
  });
});

describe('both birds, deliberately mixed, never as glyphs', () => {
  test('warm and cobalt each appear at least twice in App.js', () => {
    const stills = APP.match(/<BirdieStill\b[^>]*>/g) || [];
    const warm = stills.filter((s) => s.includes('WARM_BIRD'));
    const cobalt = stills.filter((s) => !s.includes('WARM_BIRD'));
    // "Have some of birdie, some of the cream one." Zero of either is the
    // accidental all-one-bird state this pass was told to avoid.
    expect(warm.length).toBeGreaterThanOrEqual(2);
    expect(cobalt.length).toBeGreaterThanOrEqual(2);
  });

  test('no still bird is rendered below 40px', () => {
    // BirdNote is counted too now that the error sweep uses it: it renders a BirdieStill
    // underneath, so a 24px BirdNote would be a smudge by another route.
    const stills = APP.match(/<BirdieStill\b[^>]*>/g) || [];
    expect(stills.length).toBeGreaterThan(0);
    const notes = APP.match(/<BirdNote\b[\s\S]*?\/>/g) || [];
    expect(notes.length).toBeGreaterThan(0);
    for (const tag of [...stills, ...notes]) {
      const m = tag.match(/size=\{(\d+)\}/);
      // No size prop defaults to 96 on BirdieStill and 64 on BirdNote, and
      // both pass.
      if (m) expect(Number(m[1])).toBeGreaterThanOrEqual(40);
    }
  });

  test('the admin header leads with the mascot, not a briefcase', () => {
    expect(before('Admin Dashboard</h1>')).toContain('BirdieStill');
    expect(APP).not.toContain('Icons.briefcase');
  });
});

describe('busy states', () => {
  test("the logo uploader shows a spinner, not '…'", () => {
    const block = after('venueLogoUploading && (', 600);
    expect(block).not.toContain('…');
    expect(block).toContain('spin 0.8s linear infinite');
    expect(block).toContain('role="status"');
  });

  test("the 'spin' keyframe the ring spinners reference is actually defined", () => {
    // Four call sites animate with 'spin 0.8s'/'spin 1s'. Until 2026-08-14 no
    // stylesheet in src/ defined it, so every one of those rings sat frozen.
    expect(APP).toMatch(/animation: 'spin [\d.]+s linear infinite'/);
    expect(APP).toContain('@keyframes spin');
  });
});

describe('BirdieStill source hygiene', () => {
  test('BirdieStill is exported from BirdieBird.js and carries the landmine note', () => {
    expect(BIRD_SRC).toContain('export function BirdieStill');
    // The comment is load-bearing documentation: the next person who reaches
    // for the bare body PNG needs to hit the warning before the asset.
    expect(BIRD_SRC).toMatch(/BirdieStill[\s\S]{0,900}deliberately soft/);
  });
});

describe('the 2026-09-01 sweep: every remaining empty or error state has a bird', () => {
  /**
   * True when a bird is drawn within `before` chars ahead of, or `after` chars past, the
   * anchor.
   */
  const birdNear = (src, anchor, before = 700, after = 400) => {
    const i = src.indexOf(anchor);
    if (i === -1) return null;
    return /<BirdNote|<BirdieStill|<EmptyMark/.test(src.slice(Math.max(0, i - before), i + after));
  };

  test('app states (App.js, screens, components)', () => {
    const anchored = [
      // Discover
      ['Discover: location or venue load banner', '{locationError || venueLoadError}'],
      ['Discover: search that failed', 'body={venueLoadError}'],
      ['Discover: search that found nothing', 'body="No venues found. Try a different search."'],
      ['Discover: events list failed', '{featuredEventsError}</p>'],
      ['Discover: events need a location', 'Events need your location'],
      ['Discover: no events nearby', 'No events found nearby</p>'],
      ['Discover: person search failed', 'body={connectSearchError}'],
      ['Discover: person search found nobody', 'No users found for "${connectSearch}"'],
      // Venue detail
      ['venue detail: reviews failed', 'body={venueDetailReviewsError}'],
      ['venue detail: no reviews', 'body="No reviews yet. Be the first!"'],
      // Add friends
      ['add friends: search failed', 'body={addFriendsError}'],
      // "No one called ... yet" since the Add Friends rebuild (2026-11-23).
      ['add friends: search found nobody', 'No one called "${query}" yet'],
      ['add friends: number matched nobody', 'Nobody on Flock has that number'],
      // Flock chat
      ['flock chat: no venue yet strip', 'No venue yet</p>'],
      ['flock chat: no votes yet', 'No votes yet. Be the first to suggest a venue!'],
      ['flock chat: no votes and no location', 'No votes yet. To see places to suggest'],
      ['flock chat: venue sheet has nothing to pick', "? 'No venues to show here."],
      // DMs
      ['DM: votes failed', 'body={dmVenueVotesError}'],
      ['DM: no votes yet', 'of this panel that changes what the user does next. */'],
      ['DM: no votes and no location', 'No votes yet. To see places to suggest'],
      ['DM: venue sheet has nothing to pick', "? 'No venues to show here."],
      ['DM: empty thread', 'Say hi to start the conversation.'],
      // New message sheet
      ['new message: search failed', 'body={dmSearchError}'],
      ['new message: search found nobody', 'No users found for "${dmSearchText}"'],
      ['new message: nothing typed yet', 'Type a name to find people'],
      // You tab
      ['trusted contacts: failed read', 'title={trustedContactsError}'],
      ['trusted contacts: empty', 'No trusted contacts yet</p>'],
      // Roost cards
      ['Roost: cards failed', 'body="These didn\'t load."'],
      ['Roost: unavailable', "body={payload.unverified ? UNVERIFIED_NOTE : (payload.reason || 'Nothing to show yet.')}"],
    ];
    for (const [label, anchor] of anchored) {
      const found = birdNear(APP, anchor);
      expect([label, found]).toEqual([label, true]);
    }
  });

  test('the crash nets: app boundary, page boundary, 404', () => {
    // The title is a constant now (CHUNK_ERROR_TITLE, shared with App.js's
    // screen fallback), so the anchor is where the card draws it.
    expect(ERROR_BOUNDARY_SRC).toContain(`export const CHUNK_ERROR_TITLE = "Part of the app didn't load";`);
    expect(birdNear(ERROR_BOUNDARY_SRC, '{isChunkError ? CHUNK_ERROR_TITLE', 600)).toBe(true);
    expect(birdNear(INDEX_SRC, "This page didn't finish loading", 300)).toBe(true);
    expect(birdNear(INDEX_SRC, "There's nothing at this address", 500)).toBe(true);
    // A crash card is the fold. A lazy bird there is the one bird that would
    // never load, so both nets ask for it eagerly.
    for (const src of [ERROR_BOUNDARY_SRC, INDEX_SRC]) {
      for (const tag of src.match(/<BirdieStill\b[^>]*>/g) || []) expect(tag).toContain('eager');
    }
    // The 404 is the one page with nothing else on it, so it gets two.
    const notFound = INDEX_SRC.slice(INDEX_SRC.indexOf('function NotFound'), INDEX_SRC.indexOf("There's nothing at this address"));
    expect((notFound.match(/<BirdieStill\b/g) || []).length).toBe(2);
  });

  test('a bird beside an error never replaced its retry', () => {
    // The surviving half of the retired rule, applied to the new sites: the
    // failed reads that had a Try again before the sweep still have one.
    for (const anchor of [
      'body={venueDetailReviewsError}',
      'body={dmVenueVotesError}',
      'title={trustedContactsError}',
      'body="These didn\'t load."',
      '{locationError || venueLoadError}',
      '{featuredEventsError}</p>',
    ]) {
      const i = APP.indexOf(anchor);
      expect([anchor, i > -1]).toEqual([anchor, true]);
      expect(APP.slice(i, i + 1200)).toContain('Try again');
    }
  });

  test('the sweep did not spread the animated bird', () => {
    // Still birds only. BirdieBird (the rAF loop) is pinned at two mounts
    // above; the files added to APP for this sweep must not add a third.
    const dm = fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8');
    for (const src of [dm, ERROR_BOUNDARY_SRC, INDEX_SRC]) expect(src).not.toMatch(/<BirdieBird\b/);
  });
});
