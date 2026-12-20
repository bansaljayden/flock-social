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

// Plain functions, not jest.fn(impl): react-scripts sets resetMocks: true.
// Permission already granted, so the watcher registers without asking.
jest.mock('@capacitor-firebase/messaging', () => ({
  FirebaseMessaging: {
    addListener: () => Promise.resolve({ remove: () => {} }),
    checkPermissions: () => Promise.resolve({ receive: 'granted' }),
    getToken: () => Promise.resolve({ token: 'fcm-token-for-this-phone' }),
    deleteToken: () => Promise.resolve(),
    removeAllDeliveredNotifications: () => Promise.resolve(),
  },
}));

const flush = async (n = 12) => {
  for (let i = 0; i < n; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

// For the steps that must produce a registration: wait for it rather than for
// a fixed number of turns, so a loaded machine is slower rather than red.
const waitForRegistrations = async (count) => {
  const deadline = Date.now() + 10000;
  while (registrations().length < count && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await flush(1);
  }
  await flush();
};

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// The client never verifies a signature; the watcher only reads the claims.
const b64url = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwtOf = (claims) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(claims)}.sig`;
const nowS = () => Math.floor(Date.now() / 1000);
const tokenFor = (userId, authTime, iat = nowS()) => jwtOf({ userId, tv: 0, auth_time: authTime, iat, exp: iat + 86400 });

const registrations = () => global.fetch.mock.calls
  .filter(([url]) => String(url).includes('/api/notifications/register'))
  .map(([, opts]) => opts.headers && opts.headers.Authorization);

beforeEach(() => {
  jest.resetModules();
  localStorage.clear();
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
  global.fetch = jest.fn(() => Promise.resolve(jsonRes({ ok: true })));
});
afterEach(() => { delete window.Capacitor; });

// The long timeout is for the first require, which transforms the push module, the API
// client and the socket client inside the test on a cold cache.
test('a renewal is not a new session, and a different sign-in is', async () => {
  const signedIn = nowS() - 3 * 86400;
  const first = tokenFor(7, signedIn, nowS() - 20 * 3600);
  localStorage.setItem('flockToken', first);
  // eslint-disable-next-line global-require
  require('../services/firebase');
  await waitForRegistrations(1);
  expect(registrations()).toEqual([`Bearer ${first}`]);

  // The same sign-in, renewed: a new token string, the same account and auth_time.
  const renewed = tokenFor(7, signedIn);
  expect(renewed).not.toBe(first);
  localStorage.setItem('flockToken', renewed);
  window.dispatchEvent(new Event('focus'));
  await flush(30);
  expect(registrations()).toHaveLength(1);

  // Somebody else signs in on the same phone: that is a new session, and the
  // phone is registered to it. The first person signs out in this page first.
  // A token for another account appearing with no sign-out here is another
  // tab's session, which this page no longer sends anything with
  // (services/api.js, whose tab this is; crossTabAccountSwitch.test.js).
  // eslint-disable-next-line global-require
  require('../services/api').clearLocalSession();
  const other = tokenFor(8, nowS());
  localStorage.setItem('flockToken', other);
  window.dispatchEvent(new Event('focus'));
  await waitForRegistrations(2);
  expect(registrations()).toEqual([`Bearer ${first}`, `Bearer ${other}`]);

  // And the first account signing in again, after that, is a new sign-in too
  // (a new auth_time), even though the account is one this phone has seen.
  const again = tokenFor(7, nowS() + 1);
  localStorage.setItem('flockToken', again);
  window.dispatchEvent(new Event('focus'));
  await waitForRegistrations(3);
  expect(registrations()).toEqual([`Bearer ${first}`, `Bearer ${other}`, `Bearer ${again}`]);
}, 30000);
