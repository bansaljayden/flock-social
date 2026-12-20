/** The SDK after a sign-out, driven through the real index.js. */

process.env.REACT_APP_POSTHOG_KEY = 'phc_consent_restart_test';
// jsdom's origin is http://localhost, which index.js refuses to report from.
process.env.REACT_APP_POSTHOG_ALLOW_LOCAL = 'true';

// index.js boots the whole page router at import time. The render is not
// under test here, so react-dom is stubbed BEFORE the import runs.
jest.mock('react-dom/client', () => ({
  createRoot: () => ({ render: () => {} }),
}));

const mockPosthog = {
  init: jest.fn(),
  capture: jest.fn(),
  identify: jest.fn(),
  reset: jest.fn(),
  opt_out_capturing: jest.fn(),
  opt_in_capturing: jest.fn(),
  has_opted_out_capturing: jest.fn(() => false),
  set_config: jest.fn(),
};
jest.mock('posthog-js', () => ({ __esModule: true, default: mockPosthog }));

let index;
let api;
let consent;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const flushAll = async () => { for (let i = 0; i < 5; i += 1) await flush(); };

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

async function signIn(id) {
  global.fetch.mockResolvedValueOnce(jsonRes({ token: `tok-${id}`, user: { id } }));
  await api.login(`user${id}@example.com`, 'correct horse battery');
  await flushAll();
}

async function signOut() {
  global.fetch.mockResolvedValueOnce(jsonRes({ message: 'Logged out successfully' }));
  await api.logout();
  await flushAll();
  // What the real SDK answers after opt_out_capturing.
  mockPosthog.has_opted_out_capturing.mockReturnValue(true);
}

function clearMocks() {
  Object.values(mockPosthog).forEach((fn) => fn.mockClear());
}

beforeAll(async () => {
  localStorage.clear();
  index = require('../index');
  api = require('../services/api');
  consent = require('../services/analyticsConsent');
  // Let the boot's own deferred work (the app-open event) run out first.
  await flushAll();
});

beforeEach(() => {
  localStorage.clear();
  global.fetch = jest.fn(() => Promise.resolve(jsonRes({})));
  api.clearLocalSession();
  consent.restoreConsentFor(null);
  mockPosthog.has_opted_out_capturing.mockReset();
  mockPosthog.has_opted_out_capturing.mockReturnValue(false);
  clearMocks();
});

test('a yes that comes back with the same account starts capture again and names the account', async () => {
  await signIn(42);
  consent.setConsent('yes');
  await index.startAnalytics();
  expect(mockPosthog.init).toHaveBeenCalledTimes(1);

  await signOut();
  expect(mockPosthog.reset).toHaveBeenCalledTimes(1);
  expect(mockPosthog.opt_out_capturing).toHaveBeenCalledTimes(1);
  clearMocks();

  await signIn(42);

  expect(consent.readConsent()).toBe('yes');
  expect(mockPosthog.opt_in_capturing).toHaveBeenCalledTimes(1);
  // No $opt_in event: the answer is not itself something to record.
  expect(mockPosthog.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
  // Named after capture is back on, so the identify is not dropped.
  const lastIdentify = mockPosthog.identify.mock.invocationCallOrder.slice(-1)[0];
  expect(mockPosthog.identify).toHaveBeenLastCalledWith('42');
  expect(lastIdentify).toBeGreaterThan(mockPosthog.opt_in_capturing.mock.invocationCallOrder[0]);
});

test('a different account signing in after that yes starts nothing and names nobody', async () => {
  await signIn(42);
  consent.setConsent('yes');
  await index.startAnalytics();
  await signOut();
  clearMocks();

  await signIn(77);

  expect(consent.consentUnanswered()).toBe(true);
  expect(mockPosthog.init).not.toHaveBeenCalled();
  expect(mockPosthog.opt_in_capturing).not.toHaveBeenCalled();
  expect(mockPosthog.identify).not.toHaveBeenCalled();
  expect(mockPosthog.capture).not.toHaveBeenCalled();
});

test('the next account\'s own yes turns capture back on', async () => {
  await signIn(42);
  consent.setConsent('yes');
  await index.startAnalytics();
  await signOut();
  await signIn(77);
  clearMocks();

  // What the bar does with a yes.
  consent.setConsent('yes');
  await index.startAnalytics();

  expect(mockPosthog.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
});

describe('changing the answer on the website', () => {
  const KEPT = 'ph_phc_consent_restart_test_posthog';

  test('a no after a yes forgets the visitor, turns capture off and clears what was kept', async () => {
    consent.setConsent('yes');
    await index.onBarAnswer('yes', null);
    localStorage.setItem(KEPT, '{"distinct_id":"visitor-1"}');
    localStorage.setItem('flock_interests', '["music"]');
    clearMocks();

    consent.setConsent('no');
    await index.onBarAnswer('no', 'yes');

    expect(mockPosthog.reset).toHaveBeenCalledWith(true);
    expect(mockPosthog.set_config).toHaveBeenCalledWith({ persistence: 'memory', opt_out_capturing_by_default: true });
    expect(mockPosthog.reset.mock.invocationCallOrder[0]).toBeLessThan(mockPosthog.set_config.mock.invocationCallOrder[0]);
    expect(localStorage.getItem(KEPT)).toBeNull();
    expect(localStorage.getItem('flock_interests')).toBe('["music"]');

    // And a yes again, on the page where init has already run.
    clearMocks();
    consent.setConsent('yes');
    await index.onBarAnswer('yes', 'no');
    expect(mockPosthog.set_config).toHaveBeenCalledTimes(1);
    expect(mockPosthog.set_config).toHaveBeenCalledWith({ persistence: 'localStorage', opt_out_capturing_by_default: false });

    // Once: the next start has nothing to undo.
    clearMocks();
    await index.startAnalytics();
    expect(mockPosthog.set_config).not.toHaveBeenCalled();
  });

  test('a no tapped while the SDK is still loading is not undone by the start it interrupts', async () => {
    consent.setConsent('yes');
    const starting = index.startAnalytics();
    consent.setConsent('no');
    await Promise.all([starting, index.onBarAnswer('no', 'yes')]);
    expect(mockPosthog.init).not.toHaveBeenCalled();
    expect(mockPosthog.opt_in_capturing).not.toHaveBeenCalled();
    expect(mockPosthog.set_config.mock.calls).toEqual([[{ persistence: 'memory', opt_out_capturing_by_default: true }]]);
  });

  test('a first no downloads nothing and touches nothing', async () => {
    consent.setConsent('no');
    expect(index.onBarAnswer('no', null)).toBeUndefined();
    await flushAll();
    Object.values(mockPosthog).forEach((fn) => expect(fn).not.toHaveBeenCalled());
  });
});

test('an answer given in another tab holds in this one', async () => {
  const KEPT = 'ph_phc_consent_restart_test_posthog';
  const elsewhere = async (answer, key = 'flock_analytics_consent') => {
    clearMocks();
    if (answer) consent.setConsent(answer);
    else localStorage.removeItem('flock_analytics_consent');
    window.dispatchEvent(new StorageEvent('storage', { key }));
    await flushAll();
  };

  await elsewhere('yes');
  expect(mockPosthog.init).toHaveBeenCalledTimes(1);
  // As on a tap here: anonymous page views, for nobody by name.
  expect(mockPosthog.identify).not.toHaveBeenCalled();

  localStorage.setItem(KEPT, '{"distinct_id":"visitor-1"}');
  await elsewhere('no');
  expect(mockPosthog.reset).toHaveBeenCalledWith(true);
  expect(mockPosthog.set_config).toHaveBeenCalledWith({ persistence: 'memory', opt_out_capturing_by_default: true });
  expect(localStorage.getItem(KEPT)).toBeNull();

  // Already off here, so there is nothing to load or undo.
  await elsewhere('no');
  await elsewhere('yes', 'flock-theme');
  Object.values(mockPosthog).forEach((fn) => expect(fn).not.toHaveBeenCalled());

  // Site data cleared, or a sign-out there: unset is not a yes.
  await elsewhere('yes');
  await elsewhere(null, null);
  expect(mockPosthog.reset).toHaveBeenCalledWith(true);
});

test('a start that finds capture already on leaves it alone', async () => {
  consent.setConsent('yes');

  await index.startAnalytics();

  expect(mockPosthog.init).toHaveBeenCalledTimes(1);
  expect(mockPosthog.opt_in_capturing).not.toHaveBeenCalled();
});
