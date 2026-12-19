/**
 * A PHONE THAT STOPS ANSWERING DOES NOT HOLD PUSH REGISTRATION FOR GOOD, AND
 * A SIGN-OUT DOES NOT TAKE THE NEXT PERSON'S TOKEN WITH IT.
 *
 *   1. A call across the Capacitor bridge has no time limit of its own, and
 *      registration runs one at a time. A permission check or a token request
 *      the phone never answered held that one place for the life of the page,
 *      so the phone registered for nobody until the app was reopened.
 *   2. Signing out deletes the device's token. Somebody who signed in before
 *      the deletion landed had registered the token it was about to delete.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false pushRegistrationRecovers
 */

// The same three mocks as pushSignOutAndStandDowns.test.js, for the same
// reason: each of these loads @capacitor/core, which turns the native path
// below into the web one in jsdom.
jest.mock('@capacitor/app', () => ({
  App: {
    addListener: () => Promise.resolve({ remove: () => {} }),
    getLaunchUrl: () => Promise.resolve(undefined),
  },
}));
jest.mock('@capgo/capacitor-social-login', () => ({
  SocialLogin: { logout: () => Promise.resolve() },
}));
jest.mock('../services/purchases', () => ({
  endPurchasesSession: () => Promise.resolve(),
}));

// Plain functions over a state object: react-scripts sets resetMocks: true.
const mockPhone = {};
jest.mock('@capacitor-firebase/messaging', () => ({
  FirebaseMessaging: {
    addListener: () => Promise.resolve({ remove: () => {} }),
    checkPermissions: () => mockPhone.checkPermissions(),
    getToken: () => mockPhone.getToken(),
    deleteToken: () => mockPhone.deleteToken(),
    removeAllDeliveredNotifications: () => Promise.resolve(),
  },
}));

const NEVER = () => new Promise(() => {});
const GRANTED = () => Promise.resolve({ receive: 'granted' });

function jsonRes(body) {
  return {
    ok: true,
    status: 200,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const b64url = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const nowS = () => Math.floor(Date.now() / 1000);
const tokenFor = (userId, authTime = nowS()) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ userId, tv: 0, auth_time: authTime, iat: nowS(), exp: nowS() + 86400 })}.sig`;

const registrations = () => global.fetch.mock.calls
  .filter(([url]) => String(url).includes('/api/notifications/register'))
  .map(([, opts]) => [opts.headers.Authorization, JSON.parse(opts.body).token]);

const flush = async (n = 30) => {
  for (let i = 0; i < n; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
const until = async (done) => {
  const deadline = Date.now() + 10000;
  // eslint-disable-next-line no-await-in-loop
  while (!done() && Date.now() < deadline) await flush(1);
  await flush();
};

// The push module's clocks, fired on demand: every other timer is the real one.
let clocks;
let realSetTimeout;
const holdClocks = (ms) => {
  clocks = [];
  realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, wait, ...rest) => {
    if (wait === ms) { clocks.push(fn); return 0; }
    return realSetTimeout(fn, wait, ...rest);
  };
};
const ringClocks = () => clocks.splice(0).forEach((fn) => fn());

beforeEach(() => {
  jest.resetModules();
  localStorage.clear();
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  global.fetch = jest.fn(() => Promise.resolve(jsonRes({ ok: true })));
  mockPhone.checkPermissions = GRANTED;
  mockPhone.getToken = () => Promise.resolve({ token: 'token-one' });
  mockPhone.deleteToken = () => Promise.resolve();
});
afterEach(() => {
  if (realSetTimeout) { global.setTimeout = realSetTimeout; realSetTimeout = null; }
  delete window.Capacitor;
});

// Each require starts a watcher that keeps its window listeners, so an event
// reaches every earlier test's instance too. The assertions below ask whether
// the phone got registered, never how many times.
describe('a phone that never answers', () => {
  test.each([
    ['the permission check', 'checkPermissions', 'PERMISSION_WINDOW_MS', GRANTED],
    ['the token request', 'getToken', 'TOKEN_WINDOW_MS', () => Promise.resolve({ token: 'token-one' })],
  ])('%s gives up its place, and the next return to the app registers', async (_name, call, windowName, answers) => {
    let asked = 0;
    mockPhone[call] = () => { asked += 1; return NEVER(); };
    holdClocks({ PERMISSION_WINDOW_MS: 5000, TOKEN_WINDOW_MS: 30000 }[windowName]);
    const session = tokenFor(7);
    localStorage.setItem('flockToken', session);
    // eslint-disable-next-line global-require
    const firebase = require('../services/firebase');
    expect(firebase[windowName]).toBe({ PERMISSION_WINDOW_MS: 5000, TOKEN_WINDOW_MS: 30000 }[windowName]);
    await until(() => asked > 0);
    expect(registrations()).toEqual([]);

    // The clock runs out, then the phone is itself again. The permission is
    // read once more after a miss, and that read has a clock too.
    ringClocks();
    await flush();
    ringClocks();
    await flush();
    mockPhone[call] = answers;
    window.dispatchEvent(new Event('focus'));
    await until(() => registrations().length > 0);
    expect(registrations()).toContainEqual([`Bearer ${session}`, 'token-one']);
  }, 30000);
});

describe('a deletion that lands after somebody else signed in', () => {
  async function signOutThen(next) {
    let land;
    mockPhone.deleteToken = () => new Promise((resolve) => {
      land = () => { mockPhone.getToken = () => Promise.resolve({ token: 'token-two' }); resolve(); };
    });
    const first = tokenFor(7, nowS() - 3600);
    localStorage.setItem('flockToken', first);
    // eslint-disable-next-line global-require
    const firebase = require('../services/firebase');
    // eslint-disable-next-line global-require
    const api = require('../services/api');
    await until(() => registrations().length > 0);
    firebase.unregisterPushToken();
    await api.logout();
    await until(() => land);
    global.fetch.mockClear();
    await next(firebase);
    land();
    await flush();
    return first;
  }

  test('registers the new session again, with the token made after the deletion', async () => {
    const second = tokenFor(8);
    await signOutThen(async (firebase) => {
      localStorage.setItem('flockToken', second);
      await firebase.syncPushRegistration();
      expect(registrations()).toEqual([[`Bearer ${second}`, 'token-one']]);
    });
    await until(() => registrations().length > 1);
    expect(registrations().pop()).toEqual([`Bearer ${second}`, 'token-two']);
    expect(localStorage.getItem('flock_push_token')).toBe('token-two');
  }, 30000);

  test('a registration that was still out when it landed asks again before it settles', async () => {
    const second = tokenFor(8);
    let answer;
    let registering;
    await signOutThen(async (firebase) => {
      localStorage.setItem('flockToken', second);
      global.fetch.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(jsonRes({ ok: true })); }));
      registering = firebase.syncPushRegistration();
      await until(() => answer);
    });
    answer();
    expect(await registering).toBe('token-two');
    expect(localStorage.getItem('flock_push_token')).toBe('token-two');
  }, 30000);

  test('registers nothing while nobody is signed in', async () => {
    await signOutThen(async () => {});
    expect(registrations()).toEqual([]);
    expect(localStorage.getItem('flock_push_token_delete_owed')).toBeNull();
  }, 30000);
});
