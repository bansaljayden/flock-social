/**
 * A plan started on the website is shared as /w/<token>: the guest page of /i/<token>, on a path
 * the iPhone app does not claim. What the host serves there is in cloudflarePagesFunctions.test.js.
 */
const mockRendered = [];
jest.mock('react-dom/client', () => ({
  createRoot: () => ({ render: (element) => { mockRendered.push(element); } }),
}));

const { guestLinkAt, guestKeyFor, startedPlanHere } = require('../lib/guestLink');

const IOS = { isNativePlatform: () => true, getPlatform: () => 'ios' };

// Built, never written out.
const TOKEN = 'Kq7'.repeat(8);
const uuid = (d) => [d.repeat(8), d.repeat(4), `4${d.repeat(3)}`, `8${d.repeat(3)}`, d.repeat(12)].join('-');

// Every element in a tree, without rendering it.
function elementsIn(node, out = []) {
  if (Array.isArray(node)) {
    node.forEach((child) => elementsIn(child, out));
    return out;
  }
  if (!node || typeof node !== 'object' || !node.props) return out;
  out.push(node);
  elementsIn(node.props.children, out);
  return out;
}

// index.js booted at a path: which page it mounts, whether the bar is in the tree, and whether
// the page-view question starts held back.
function boot(at, { native = false } = {}) {
  mockRendered.length = 0;
  window.history.pushState({}, '', at);
  if (native) window.Capacitor = IOS;
  let held;
  jest.isolateModules(() => {
    require('../index');
    held = require('../lib/consentBarHold').consentBarHeld();
  });
  expect(mockRendered).toHaveLength(1);
  const elements = elementsIn(mockRendered[0]);
  const boundary = elements.find((el) => typeof el.props.label === 'string');
  return {
    page: boundary ? boundary.props.label : null,
    hasBar: elements.some((el) => typeof el.type === 'function' && el.type.name === 'ConsentBanner'),
    held,
  };
}

beforeEach(() => {
  localStorage.clear();
  delete process.env.REACT_APP_POSTHOG_KEY;
});

afterEach(() => {
  delete window.Capacitor;
  window.history.pushState({}, '', '/');
});

describe('the router', () => {
  test.each([
    ['the link', `/w/${TOKEN}`],
    ['the link in capitals, as a mail client may send it', `/W/${TOKEN}`],
    ['the link with its token cut off', '/w/'],
    ['the bare path', '/w'],
    ['the invite path, as before', `/i/${TOKEN}`],
  ])('%s is the guest page', (_label, at) => {
    expect(boot(at).page).toBe('guest-invite');
  });

  test('inside the iPhone app /w/ is never the website page, and /i/ is as it was', () => {
    expect(boot(`/w/${TOKEN}`, { native: true }).page).toBe('app-root');
    expect(boot('/w', { native: true }).page).toBe('app-root');
    expect(boot(`/i/${TOKEN}`, { native: true }).page).toBe('guest-invite');
  });

  test('a path that only starts with the letter is not the page', () => {
    expect(boot('/wp-login.php').page).toBe('not-found');
    expect(boot(`/web/${TOKEN}`).page).toBe('not-found');
  });
});

describe('reading the link off the path', () => {
  test('the token is the same on either path, with its case kept', () => {
    expect(guestLinkAt(`/i/${TOKEN}`)).toEqual({ path: 'i', token: TOKEN });
    expect(guestLinkAt(`/w/${TOKEN}`)).toEqual({ path: 'w', token: TOKEN });
    expect(guestLinkAt(`/W/${TOKEN}`)).toEqual({ path: 'w', token: TOKEN });
    expect(guestLinkAt(`//w//${TOKEN}/`)).toEqual({ path: 'w', token: TOKEN });
    expect(guestLinkAt(`/w/${TOKEN}/extra`).token).toBe(TOKEN);
    expect(guestLinkAt(`/w/%20${TOKEN}%20`).token).toBe(TOKEN);
  });

  test('a link with no token, or a mangled one, reads as no token and never throws', () => {
    expect(guestLinkAt('/w/').token).toBe('');
    expect(guestLinkAt('/w').token).toBe('');
    expect(guestLinkAt('/i/').token).toBe('');
    expect(guestLinkAt('').token).toBe('');
    expect(guestLinkAt(undefined).token).toBe('');
    expect(guestLinkAt('/w/%E0%A4%A').token).toBe('%E0%A4%A');
  });

  test('what the browser keeps for a link is under one key, whichever path opened it', () => {
    expect(guestKeyFor(guestLinkAt(`/w/${TOKEN}`).token)).toBe(guestKeyFor(guestLinkAt(`/i/${TOKEN}`).token));
    expect(guestKeyFor(TOKEN)).toBe(`flock_guest_${TOKEN}`);
  });

  test('the browser that started the plan is known by the mark it kept, and by nothing looser', () => {
    const keep = (value) => localStorage.setItem(guestKeyFor(TOKEN), typeof value === 'string' ? value : JSON.stringify(value));
    expect(startedPlanHere(TOKEN)).toBe(false);
    keep({ guestToken: uuid('5'), name: 'Sam', status: 'in' });
    expect(startedPlanHere(TOKEN)).toBe(false);
    keep({ guestToken: uuid('5'), name: 'Sam', status: 'in', host: 'true' });
    expect(startedPlanHere(TOKEN)).toBe(false);
    keep('{not json');
    expect(startedPlanHere(TOKEN)).toBe(false);
    keep({ guestToken: uuid('5'), name: 'Sam', status: 'in', host: true });
    expect(startedPlanHere(TOKEN)).toBe(true);
    expect(startedPlanHere(`${TOKEN}x`)).toBe(false);
  });
});

describe('the page-view question at boot', () => {
  const asStarter = () => localStorage.setItem(guestKeyFor(TOKEN), JSON.stringify({ guestToken: uuid('5'), name: 'Sam', status: 'in', host: true }));

  test('a guest who has answered gets the bar on /w/ as on /i/', () => {
    localStorage.setItem(guestKeyFor(TOKEN), JSON.stringify({ guestToken: uuid('6'), name: 'Riley', status: 'in' }));
    for (const at of [`/w/${TOKEN}`, `/i/${TOKEN}`]) {
      expect([at, boot(at)]).toEqual([at, { page: 'guest-invite', hasBar: true, held: false }]);
    }
  });

  test('a guest who has not answered has it held back before the page has loaded, on either path', () => {
    for (const at of [`/w/${TOKEN}`, `/i/${TOKEN}`]) {
      expect([at, boot(at)]).toEqual([at, { page: 'guest-invite', hasBar: true, held: true }]);
    }
    expect(localStorage.getItem('flock_analytics_consent')).toBeNull();
  });

  test('the browser that started the plan has it held back before the page has loaded, on either path', () => {
    asStarter();
    for (const at of [`/w/${TOKEN}`, `/i/${TOKEN}`]) {
      expect([at, boot(at).held]).toEqual([at, true]);
    }
    // Another plan's page in the same browser is a guest's who has not answered there.
    expect(boot(`/w/${'Zr4'.repeat(8)}`).held).toBe(true);
    // Holding it back records nothing.
    expect(localStorage.getItem('flock_analytics_consent')).toBeNull();
  });

  test('a path with no token has no plan to answer, so nothing is held back', () => {
    for (const at of ['/w/', '/w', '/i/', '/i']) {
      expect([at, boot(at)]).toEqual([at, { page: 'guest-invite', hasBar: true, held: false }]);
    }
  });

  // What the link leads to is the page's to find out (guestInviteHostBand.test.js).
  test('any link with a token is held from the boot, so the bar never flashes over a plan', () => {
    for (const at of [`/w/${'x'.repeat(3)}`, `/i/${'x'.repeat(3)}`]) {
      expect([at, boot(at).held]).toEqual([at, true]);
    }
  });

  test('that mark holds nothing back anywhere else on the site', () => {
    asStarter();
    for (const at of ['/privacy', '/terms', '/no-such-page']) {
      expect([at, boot(at).held]).toEqual([at, false]);
    }
  });

  test('/start mounts no bar at all', () => {
    expect(boot('/start')).toEqual({ page: 'start-plan', hasBar: false, held: false });
  });
});
