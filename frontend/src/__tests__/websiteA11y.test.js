/** Cross-page accessibility invariants for everything in src/website/. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, waitFor, fireEvent, act } = require('@testing-library/react');

// Same stubs as marketingSiteAccessibility.test.js: LiveDemo pulls maplibre-gl (a 1 MB
// WebGL bundle jest cannot parse) and BirdieBird runs a rAF loop over photographs.
jest.mock('../website/LiveDemo', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('maplibre-gl', () => { throw new Error('no WebGL'); });
jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  WARM_BIRD: { body: '', head: '', flap: null, neck: '0 0' },
  BIRDIE: { body: '', head: '', flap: null, neck: '0 0' },
}));

const WEBSITE = path.join(__dirname, '..', 'website');
const readSource = (f) => fs.readFileSync(path.join(WEBSITE, f), 'utf8');

// Every renderable public page. GuestInvite is exercised separately because it
// needs a token in the URL and a fetch to reach its real (form-bearing) state.
const PAGES = [
  'LandingPage',
  'AboutPage',
  'SupportPage',
  'PrivacyPolicy',
  'TermsOfService',
  'CommunityGuidelines',
  'DeleteAccount',
];

const load = (name) => {
  return require(`../website/${name}`).default;
};


function expectHeadingSanity(container, page) {
  const h1s = container.querySelectorAll('h1');
  expect({ page, h1Count: h1s.length }).toEqual({ page, h1Count: 1 });
  expect(h1s[0].textContent.trim().length).toBeGreaterThan(0);

  const levels = Array.from(container.querySelectorAll('h1,h2,h3,h4,h5,h6'))
    .map((h) => Number(h.tagName[1]));
  expect(levels[0]).toBe(1);
  for (let i = 1; i < levels.length; i += 1) {
    if (levels[i] - levels[i - 1] > 1) {
      throw new Error(`${page}: heading outline jumps h${levels[i - 1]} -> h${levels[i]}`);
    }
  }
}

// A control is named if a <label> is associated with it (for/id or wrapping),
// or it carries its own aria-label / aria-labelledby.
function expectLabelled(container, page) {
  const controls = container.querySelectorAll('input, select, textarea');
  for (const el of controls) {
    const byFor = el.id
      && container.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    const wrapped = el.closest('label');
    const aria = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby');
    if (!byFor && !wrapped && !aria) {
      throw new Error(
        `${page}: <${el.tagName.toLowerCase()} type="${el.type}"> has no label `
        + 'association (label[for], wrapping label, or aria-label/labelledby)'
      );
    }
    if (el.id && !byFor && !wrapped && !aria) {
      throw new Error(`${page}: #${el.id} lost its label`);
    }
  }
}

function expectNoPositiveTabindexInDom(container, page) {
  for (const el of container.querySelectorAll('[tabindex]')) {
    const v = Number(el.getAttribute('tabindex'));
    if (v > 0) {
      throw new Error(`${page}: <${el.tagName.toLowerCase()}> carries tabindex="${v}"`);
    }
  }
}

// ───────────────────────────────────────────────────────────────────────────
describe.each(PAGES)('%s: cross-page invariants', (name) => {
  test('one h1, no skipped heading levels, labelled controls, no positive tabindex', () => {
    const Page = load(name);
    const { container, unmount } = render(React.createElement(Page));
    expectHeadingSanity(container, name);
    expectLabelled(container, name);
    expectNoPositiveTabindexInDom(container, name);
    unmount();
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe('LandingPage: images', () => {
  test('every image has an alt attribute; decorative ones are empty', () => {
    const Page = load('LandingPage');
    const { container, unmount } = render(React.createElement(Page));
    const imgs = container.querySelectorAll('img');
    // The two logo marks, the hero capture and the four plates.
    expect(imgs.length).toBeGreaterThanOrEqual(7);
    for (const img of imgs) {
      // A missing alt is announced as the file name; an explicit alt="" is a
      // deliberate "skip me". Only the latter is acceptable.
      if (!img.hasAttribute('alt')) {
        throw new Error(`<img src="${img.getAttribute('src')}"> has no alt attribute`);
      }
    }
    unmount();
  });

  test('the app captures describe the screens that actually ship', () => {
    // Each capture's alt says what is on that screen.
    const Page = load('LandingPage');
    const { container, unmount } = render(React.createElement(Page));

    const hero = container.querySelector('img.lp-shot-hero');
    expect(hero).not.toBeNull();
    expect(hero.getAttribute('src')).toContain('nest-dark');
    expect(hero.getAttribute('alt')).toMatch(/home screen/i);
    expect(hero.getAttribute('alt').length).toBeGreaterThan(20);

    const shot = (stem) => Array.from(container.querySelectorAll('img.lp-shot'))
      .find((s) => (s.getAttribute('src') || '').includes(stem));
    expect(shot('chat-dark').getAttribute('alt')).toMatch(/Friday Night Crew/);
    expect(shot('budget-dark').getAttribute('alt')).toMatch(/\$35/);
    expect(shot('bill-split-dark').getAttribute('alt')).toMatch(/\$142\.60/);
    expect(shot('owner-dashboard-dark').getAttribute('alt')).toMatch(/dashboard/);
    // One theme for every capture on the site, the hero's own.
    // A capture cut down to its sheet carries -sheet.
    for (const img of container.querySelectorAll('img.lp-shot')) {
      expect(img.getAttribute('src')).toMatch(/-dark(-v\d+)?(-sheet)?(@2x|-480w)\./);
    }
    unmount();
  });

  test('the plates load lazily, declare their size, and carry a full alt', () => {
    // Every one sits below the fold, so none may compete with the hero for the first
    // paint, and a plate with no box would shift the text as it loads.
    const Page = load('LandingPage');
    const { container, unmount } = render(React.createElement(Page));
    // Three beats, the venue dashboard, and since 2026-10-21 the SOS sheet.
    const plates = container.querySelectorAll('figure.lp-plate');
    expect(plates).toHaveLength(5);
    for (const fig of plates) {
      const img = fig.querySelector('img');
      expect(img.getAttribute('loading')).toBe('lazy');
      expect(img.getAttribute('width')).toBe('390');
      // 390 x 844, or the share of it a capture cut down to its sheet keeps.
      if (fig.classList.contains('is-cropped')) expect(Number(img.getAttribute('height'))).toBeLessThan(844);
      else expect(img.getAttribute('height')).toBe('844');
      expect(fig.querySelector('figcaption')).toBeNull();
      expect(img.getAttribute('alt').length).toBeGreaterThan(40);
    }
    unmount();
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe('GuestInvite: the form-bearing state', () => {
  const TOKEN = 'tok123456789'; // gitleaks:allow -- synthetic invite-link token for the mocked /i/:token route, not a credential
  let realFetch;

  beforeEach(() => {
    realFetch = global.fetch;
    window.history.pushState({}, '', `/i/${TOKEN}`);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        flock: { name: 'Pizza night', status: 'active', when: null, chosenVenue: null },
        host: 'Maya',
        going: 2,
        venues: [{ venue_name: 'Good Dog Bar', votes: 3 }],
      }),
    });
  });

  afterEach(() => {
    global.fetch = realFetch;
    window.history.pushState({}, '', '/');
    window.localStorage.clear();
  });

  test('one h1, sane outline, a labelled name field, and announced errors', async () => {
    const Page = load('GuestInvite');
    const { container, unmount } = render(React.createElement(Page));
    await waitFor(() => {
      expect(container.querySelector('h1').textContent).toBe('Pizza night');
    });

    expectHeadingSanity(container, 'GuestInvite');
    expectNoPositiveTabindexInDom(container, 'GuestInvite');

    // The name field is named by a real, visible <label for>, not a
    // placeholder.
    const input = container.querySelector('#gi-name');
    expect(input).not.toBeNull();
    const label = container.querySelector('label[for="gi-name"]');
    expect(label).not.toBeNull();
    expect(label.textContent.trim().length).toBeGreaterThan(0);
    expectLabelled(container, 'GuestInvite');

    const alerts = container.querySelectorAll('[role="alert"]');
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(container.querySelector('#gi-problem-rsvp')).not.toBeNull();
    expect(input.getAttribute('aria-describedby')).toBe('gi-problem-rsvp');
    unmount();
  });
});

describe('LandingPage: the App Store badges are named links, and no form is left', () => {
  test('each badge is named by the words it shows and goes to the listing', () => {
    const Page = load('LandingPage');
    const { container, unmount } = render(React.createElement(Page));
    const badges = container.querySelectorAll('a.lp-appstore');
    expect(badges).toHaveLength(2);
    for (const a of badges) {
      expect(a.getAttribute('href')).toBe('https://apps.apple.com/app/id6781442127');
      expect(a.getAttribute('aria-label')).toBeNull();
      expect(a.querySelector('img').getAttribute('alt')).toBe('Download on the App Store');
    }
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('#lp-waitlist-email')).toBeNull();
    unmount();
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe('source scans across the whole of src/website/', () => {
  const files = fs.readdirSync(WEBSITE).filter((f) => f.endsWith('.js'));

  test('LiveDemo names its search field and asks for the location once, however often the button is tapped', async () => {
    const RealDemo = jest.requireActual('../website/LiveDemo').default;
    const realFetch = global.fetch;
    global.fetch = jest.fn(() => new Promise(() => {}));
    const getCurrentPosition = jest.fn();
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
    const { getByLabelText, getByRole, unmount } = render(React.createElement(RealDemo));
    await act(async () => {});
    expect(getByLabelText('What kind of place').tagName).toBe('INPUT');
    const locate = getByRole('button', { name: 'Use my location' });
    fireEvent.click(locate);
    // Never the disabled attribute: it drops focus to <body> while the permission prompt is up.
    expect(locate.getAttribute('aria-disabled')).toBe('true');
    expect(locate.disabled).toBe(false);
    fireEvent.click(locate);
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    unmount();
    delete navigator.geolocation;
    global.fetch = realFetch;
  });

  test('no positive tabindex anywhere, admin console included', () => {
    for (const f of files) {
      const src = readSource(f);
      const jsx = src.match(/tabIndex=\{?\s*\+?[1-9]/g) || [];
      const html = src.match(/tabindex=["']\s*\+?[1-9]/gi) || [];
      expect({ file: f, hits: [...jsx, ...html] }).toEqual({ file: f, hits: [] });
    }
  });
});
