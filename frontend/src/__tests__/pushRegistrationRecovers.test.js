/**
 * A call across the Capacitor bridge has no time limit of its own, and registration runs
 * one at a time.
 */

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
    addListener: (name, fn) => { mockPhone.listeners[name] = fn; return Promise.resolve({ remove: () => {} }); },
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

// Every watcher a test starts ends with it, or it would go on registering in the next one.
const polls = new Set();
const listening = [];
const real = { setInterval: global.setInterval, clearInterval: global.clearInterval };
let pollEvery;
const pollStopped = () => until(() => polls.size === 0);
const watch = (target) => {
  const add = target.addEventListener;
  jest.spyOn(target, 'addEventListener').mockImplementation((...args) => {
    listening.push([target, args]);
    return add.apply(target, args);
  });
};

beforeEach(() => {
  pollEvery = null;
  global.setInterval = (fn, wait) => { const id = real.setInterval(fn, pollEvery ?? wait); polls.add(id); return id; };
  global.clearInterval = (id) => { polls.delete(id); real.clearInterval(id); };
  watch(window);
  watch(document);
  jest.resetModules();
  localStorage.clear();
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  global.fetch = jest.fn(() => Promise.resolve(jsonRes({ ok: true })));
  mockPhone.listeners = {};
  mockPhone.checkPermissions = GRANTED;
  mockPhone.getToken = () => Promise.resolve({ token: 'token-one' });
  mockPhone.deleteToken = () => Promise.resolve();
});
afterEach(() => {
  if (realSetTimeout) { global.setTimeout = realSetTimeout; realSetTimeout = null; }
  polls.forEach((id) => real.clearInterval(id));
  polls.clear();
  Object.assign(global, real);
  jest.restoreAllMocks();
  listening.splice(0).forEach(([target, args]) => target.removeEventListener(...args));
  delete window.Capacitor;
});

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

  test('a phone that goes silent then is asked again on the next return to the app', async () => {
    const second = tokenFor(8);
    holdClocks(5000);
    await signOutThen(async (firebase) => {
      localStorage.setItem('flockToken', second);
      await firebase.syncPushRegistration();
      mockPhone.checkPermissions = NEVER;
    });
    // The deleted token is not this phone's any more, whatever happens next.
    expect(localStorage.getItem('flock_push_token')).toBeNull();
    ringClocks();
    await flush();
    ringClocks();
    await flush();
    mockPhone.checkPermissions = GRANTED;
    window.dispatchEvent(new Event('focus'));
    await until(() => registrations().length > 1);
    expect(registrations().pop()).toEqual([`Bearer ${second}`, 'token-two']);
    expect(localStorage.getItem('flock_push_token')).toBe('token-two');
  }, 30000);

  test('registers nothing while nobody is signed in', async () => {
    await signOutThen(async () => {});
    expect(registrations()).toEqual([]);
    expect(localStorage.getItem('flock_push_token_delete_owed')).toBeNull();
  }, 30000);
});

describe('a sign-in is registered by its own request', () => {
  const load = () => ({
    // eslint-disable-next-line global-require
    firebase: require('../services/firebase'),
    // eslint-disable-next-line global-require
    api: require('../services/api'),
  });

  test('an answer to the last sign-in does not settle the next one, on the same account', async () => {
    const first = tokenFor(7, nowS() - 3600);
    const second = tokenFor(7);
    localStorage.setItem('flockToken', first);
    let answer;
    global.fetch.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(jsonRes({ ok: true })); }));
    const { firebase, api } = load();
    await until(() => answer);
    firebase.unregisterPushToken();
    await api.logout();
    await flush();
    mockPhone.getToken = () => Promise.resolve({ token: 'token-two' });
    localStorage.setItem('flockToken', second);
    answer();
    await flush();
    expect(localStorage.getItem('flock_push_token')).toBeNull();
    await until(() => localStorage.getItem('flock_push_token') === 'token-two');
    expect(registrations().pop()).toEqual([`Bearer ${second}`, 'token-two']);
  }, 30000);

  test('signing out and in again without leaving the app registers the new session', async () => {
    localStorage.setItem('flockToken', tokenFor(7, nowS() - 3600));
    const { firebase, api } = load();
    await until(() => registrations().length > 0);
    // The poll stops once a session is settled.
    await pollStopped();
    firebase.unregisterPushToken();
    await api.logout();
    await flush();
    global.fetch.mockClear();
    const second = tokenFor(8);
    localStorage.setItem('flockToken', second);
    await until(() => registrations().length > 0);
    expect(registrations()).toContainEqual([`Bearer ${second}`, 'token-one']);
  }, 30000);

  test('a new token the server did not hear about is sent again', async () => {
    const session = tokenFor(7);
    localStorage.setItem('flockToken', session);
    load();
    await until(() => mockPhone.listeners.tokenReceived);
    await pollStopped();
    global.fetch.mockClear();
    global.fetch.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    mockPhone.getToken = () => Promise.resolve({ token: 'token-two' });
    mockPhone.listeners.tokenReceived({ token: 'token-two' });
    await until(() => registrations().length > 0);
    // Settings reads this key: no token the server has, no On.
    expect(localStorage.getItem('flock_push_token')).toBeNull();
    global.fetch.mockClear();
    global.fetch.mockImplementation(() => Promise.resolve(jsonRes({ ok: true })));
    window.dispatchEvent(new Event('online'));
    await until(() => registrations().length > 0);
    expect(registrations()).toContainEqual([`Bearer ${session}`, 'token-two']);
    expect(localStorage.getItem('flock_push_token')).toBe('token-two');
  }, 30000);

  test('a late answer for the old token does not bring it back', async () => {
    const session = tokenFor(7);
    localStorage.setItem('flockToken', session);
    const { firebase } = load();
    await until(() => mockPhone.listeners.tokenReceived);
    await pollStopped();
    let answer;
    global.fetch.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(jsonRes({ ok: true })); }));
    const registering = firebase.syncPushRegistration();
    await until(() => answer);
    mockPhone.getToken = () => Promise.resolve({ token: 'token-two' });
    mockPhone.listeners.tokenReceived({ token: 'token-two' });
    await flush();
    answer();
    expect(await registering).toBe('token-two');
    expect(localStorage.getItem('flock_push_token')).toBe('token-two');
  }, 30000);

  test('the phone naming the token it already has registers nothing', async () => {
    localStorage.setItem('flockToken', tokenFor(7));
    load();
    await until(() => mockPhone.listeners.tokenReceived);
    await pollStopped();
    global.fetch.mockClear();
    mockPhone.listeners.tokenReceived({ token: 'token-one' });
    await flush();
    expect(registrations()).toEqual([]);
    expect(localStorage.getItem('flock_push_token')).toBe('token-one');
  }, 30000);

  test('a token whose answer was lost leaves with the sign-out', async () => {
    localStorage.setItem('flockToken', tokenFor(7));
    const { firebase, api } = load();
    await until(() => mockPhone.listeners.tokenReceived);
    await pollStopped();
    global.fetch.mockClear();
    global.fetch.mockImplementation((url) => (String(url).includes('/register')
      ? Promise.reject(new TypeError('Failed to fetch'))
      : Promise.resolve(jsonRes({ ok: true }))));
    mockPhone.getToken = () => Promise.resolve({ token: 'token-two' });
    mockPhone.deleteToken = () => Promise.reject(new Error('offline'));
    mockPhone.listeners.tokenReceived({ token: 'token-two' });
    await until(() => registrations().length > 0);
    firebase.unregisterPushToken();
    await api.logout();
    await flush();
    const [, opts] = global.fetch.mock.calls.find(([url]) => String(url).includes('/api/auth/logout'));
    expect(JSON.parse(opts.body).pushToken).toBe('token-two');
    expect(localStorage.getItem('flock_push_token_delete_owed')).toBe('1');
  }, 30000);

  test('a first token that comes after the tries have run out is registered', async () => {
    pollEvery = 10;
    const session = tokenFor(7);
    localStorage.setItem('flockToken', session);
    let asked = 0;
    mockPhone.getToken = () => { asked += 1; return Promise.reject(new Error('No APNS token yet')); };
    load();
    await until(() => asked > 0);
    await pollStopped();
    expect(registrations()).toEqual([]);
    mockPhone.getToken = () => Promise.resolve({ token: 'token-one' });
    mockPhone.listeners.tokenReceived?.({ token: 'token-one' });
    await until(() => registrations().length > 0);
    expect(registrations()).toEqual([[`Bearer ${session}`, 'token-one']]);
  }, 30000);

  test('notifications allowed in the phone settings register on the way back in', async () => {
    const session = tokenFor(7);
    localStorage.setItem('flockToken', session);
    localStorage.setItem('flock_notif_denied', 'true');
    mockPhone.checkPermissions = () => Promise.resolve({ receive: 'denied' });
    load();
    await pollStopped();
    expect(registrations()).toEqual([]);
    mockPhone.checkPermissions = GRANTED;
    window.dispatchEvent(new Event('focus'));
    await until(() => registrations().length > 0);
    expect(registrations()).toContainEqual([`Bearer ${session}`, 'token-one']);
  }, 30000);

  test('a launch registers the phone once, with the token it named first', async () => {
    const session = tokenFor(7);
    localStorage.setItem('flockToken', session);
    localStorage.setItem('flock_push_token', 'token-one');
    let hand;
    mockPhone.getToken = () => new Promise((resolve) => { hand = () => resolve({ token: 'token-one' }); });
    load();
    await until(() => hand);
    mockPhone.listeners.tokenReceived?.({ token: 'token-one' });
    expect(localStorage.getItem('flock_push_token')).toBe('token-one');
    hand();
    await pollStopped();
    expect(registrations()).toEqual([[`Bearer ${session}`, 'token-one']]);
  }, 30000);

  test('signing out before the first answer still owes the deletion the phone refused', async () => {
    localStorage.setItem('flockToken', tokenFor(7));
    let answer;
    global.fetch.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(jsonRes({ ok: true })); }));
    let deletes = 0;
    mockPhone.deleteToken = () => { deletes += 1; return Promise.reject(new Error('offline')); };
    const { firebase, api } = load();
    await until(() => answer);
    firebase.unregisterPushToken();
    await api.logout();
    await until(() => deletes > 0);
    answer();
    await flush();
    expect(localStorage.getItem('flock_push_token_delete_owed')).toBe('1');
    mockPhone.deleteToken = () => { deletes += 1; return Promise.resolve(); };
    window.dispatchEvent(new Event('focus'));
    await until(() => deletes > 1);
    expect(localStorage.getItem('flock_push_token_delete_owed')).toBeNull();
  }, 30000);
});
