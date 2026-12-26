/** SIGN-OUT — the server call, and the device wipe. */

import { logout, clearLocalSession, isLoggedIn, getBlockedUsers } from '../services/api';

let mockNativeModuleLoads = 0;
const mockSocialLogin = { logout: jest.fn() };
jest.mock('@capgo/capacitor-social-login', () => ({
  get SocialLogin() {
    mockNativeModuleLoads += 1;
    return mockSocialLogin;
  },
}));

const asNativeIos = () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
};
const asWeb = () => { delete window.Capacitor; };
// The plugin call is deliberately not awaited by anything, so a test has to
// let the microtask queue and the dynamic import settle before reading it.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const fs = require('fs');
const path = require('path');

const API = fs.readFileSync(path.join(__dirname, '..', 'services', 'api.js'), 'utf8');
const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8');

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// Everything the signed-in account writes to this device, as of this drop.
const USER_SCOPED = {
  flockToken: 'tok-abc',
  flockUserMode: 'venue',
  flockOnboardingComplete: 'true',
  flockVenueOnboardingComplete: 'true',
  flockBirdBest: '42',
  flock_user_lat: '40.6084',
  flock_user_lng: '-75.4902',
  flock_deleted_dms: '[17,23]',
  flock_pinned: '[3]',
  flock_order: '[3,4]',
  flock_interests: '["live music"]',
  flock_loc_dismissed: '["home"]',
  flock_safety_on: 'true',
  flock_crowd_alerts: 'false',
  flock_location_enabled: 'true',
  flock_birdie_corner: 'br',
  flock_sos_corner: 'bl',
  flock_push_token: 'fcm-token-xyz',
  flock_pending_invite: '{"token":"abcdefgh12"}',
  flock_avatar_refit: '7:28151',
  // The venue whose tables the owner's dashboard has shown on this device
  // (lib/venueTablesReading.js): a place id, which says where they work.
  flock_venue_tables_place: 'ChIJ_place_id_123',
  // A venue signup's answers so far (lib/venueOnboardingDraft.js): the
  // business, its address and the account it belongs to.
  flock_venue_onboarding_draft: '{"userId":"7","step":4,"data":{"businessName":"The Blue Heron"},"savedAt":1755300000000}',
  // The prefix family. Handled by iterating keys, never by naming them: one
  // row per venue the user tapped into, i.e. where they physically were.
  'flock_checkin_ChIJ_place_id_123': '1755300000000',
  'flock_checkin_ChIJ_place_id_456': '1755386400000',
  // Same shape, from the guest-invite surface: a name attached to a link.
  flock_guest_abcdefgh12: '{"name":"Sam"}',
};

// Device facts, kept on purpose. Nothing here identifies a person, and
// pullSettings() overwrites all of them the moment the next account signs in.
const KEPT = {
  'flock-theme': 'dark',              // dropping it = a flash of the wrong theme, zero privacy gain
  'flock-theme-mode': 'system',
  flock_map_type: 'satellite',        // street vs satellite is a display choice
  flock_notif_denied: 'true',         // THIS BROWSER denied notifications; true whoever holds the phone
};

function seedDevice() {
  Object.entries(USER_SCOPED).forEach(([k, v]) => localStorage.setItem(k, v));
  Object.entries(KEPT).forEach(([k, v]) => localStorage.setItem(k, v));
}

beforeEach(() => {
  global.fetch = jest.fn();
  localStorage.clear();
  sessionStorage.clear();
  mockNativeModuleLoads = 0;
  asWeb();
});

afterEach(() => { asWeb(); });


describe('the server call', () => {
  it('POSTs /api/auth/logout carrying the bearer token', async () => {
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await logout();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, opts] = global.fetch.mock.calls[0];
    expect(String(url)).toContain('/api/auth/logout');
    expect(String(url)).not.toContain('/logout-all'); // that one revokes EVERY device
    expect(opts.method).toBe('POST');
    expect(opts.headers.Authorization).toBe('Bearer tok-abc');
  });

  it('skips the call when there is no token to declare dead, and still wipes', async () => {
    seedDevice();
    localStorage.removeItem('flockToken');

    await logout();

    expect(global.fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem('flock_user_lat')).toBeNull();
  });

  it('is excluded from the session-expired notice: a 401 on sign-out is not an expiry', () => {
    // Announcing "your session expired" over a sign-out the user asked for is
    // a lie with a toast on it. The prefix also covers /logout-all.
    const m = API.match(/const AUTH_FLOW_PREFIXES = \[(.*?)\];/);
    expect(m).not.toBeNull();
    expect(m[1]).toContain("'/api/auth/logout'");
  });
});


describe('failure behavior', () => {
  it('wipes the device when the network call rejects, and does not reject itself', async () => {
    seedDevice();
    global.fetch.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(logout()).resolves.toBeUndefined();

    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_user_lat')).toBeNull();
    expect(localStorage.getItem('flock_deleted_dms')).toBeNull();
    expect(isLoggedIn()).toBe(false);
  });

  it('wipes the device when the server rejects the token outright (401)', async () => {
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ error: 'Invalid token' }, 401));

    await expect(logout()).resolves.toBeUndefined();

    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_pinned')).toBeNull();
  });

  it('wipes the device when the device is offline and no request can be made', async () => {
    seedDevice();
    const onLine = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    try {
      await expect(logout()).resolves.toBeUndefined();
    } finally {
      if (onLine) Object.defineProperty(window.navigator, 'onLine', onLine);
      else delete window.navigator.onLine;
    }
    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_user_lng')).toBeNull();
  });

  it('wipes before the request settles: a hung connection cannot hold the session open', () => {
    seedDevice();
    global.fetch.mockReturnValue(new Promise(() => {})); // never settles

    const pending = logout();

    // No await. The local half is synchronous on purpose.
    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_user_lat')).toBeNull();
    expect(pending).toBeInstanceOf(Promise);
    pending.catch(() => {});
  });
});


describe('what leaves the device', () => {
  it('removes every user-scoped key, check-in family included', async () => {
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await logout();

    Object.keys(USER_SCOPED).forEach((key) => {
      expect([key, localStorage.getItem(key)]).toEqual([key, null]);
    });
  });

  it('removes a flock_checkin_<placeId> written after this test was authored', () => {
    // The point of iterating the namespace instead of naming keys: nobody has
    // to come back here when a new venue id shows up, or a new key ships.
    localStorage.setItem('flock_checkin_ChIJ_brand_new_place', '1755400000000');
    localStorage.setItem('flock_some_future_key', 'personal');

    clearLocalSession();

    expect(localStorage.getItem('flock_checkin_ChIJ_brand_new_place')).toBeNull();
    expect(localStorage.getItem('flock_some_future_key')).toBeNull();
  });

  it('sweeps sessionStorage on the same rule', () => {
    const tabNotes = {
      flock_return_after_sign_in: '{"path":"/pro","at":1755400000000}',
      flock_pro_code: '{"code":"FLOCKFRIENDS","at":1755400000000}',
      flock_reloaded_from_build: 'main.aaaaaaaa.js',
      flock_draft_message: 'unsent',
    };
    Object.entries(tabNotes).forEach(([k, v]) => sessionStorage.setItem(k, v));
    sessionStorage.setItem('ph_test_posthog', '{}');

    clearLocalSession();

    Object.keys(tabNotes).forEach((key) => {
      expect([key, sessionStorage.getItem(key)]).toEqual([key, null]);
    });
    // Not Flock's, so not Flock's to remove.
    expect(sessionStorage.getItem('ph_test_posthog')).toBe('{}');
  });

  it('leaves non-Flock keys alone', () => {
    localStorage.setItem('ph_test_posthog', '{}');
    seedDevice();

    clearLocalSession();

    expect(localStorage.getItem('ph_test_posthog')).toBe('{}');
  });
});


describe('what stays on the device', () => {
  it('keeps theme, map type and the notification-denied flag', async () => {
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await logout();

    // theme / theme-mode: a display choice with nobody's identity in it.
    expect(localStorage.getItem('flock-theme')).toBe('dark');
    expect(localStorage.getItem('flock-theme-mode')).toBe('system');
    // map type: street vs satellite, same reasoning.
    expect(localStorage.getItem('flock_map_type')).toBe('satellite');
    // notif_denied: a fact about this BROWSER's permission state, not about a
    // person. Clearing it only re-prompts a user into the same denial.
    expect(localStorage.getItem('flock_notif_denied')).toBe('true');
  });

  it('takes the answer to the analytics bar, which in the app is the account\'s', async () => {
    // Kept, it identified the next account on a shared phone to PostHog on the last one's
    // yes.
    seedDevice();
    localStorage.setItem('flock_analytics_consent', 'yes');
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await logout();

    expect(localStorage.getItem('flock_analytics_consent')).toBeNull();
  });

  it('pins the keep-list to exactly those four, so a personal key cannot be added quietly', () => {
    const m = API.match(/const KEEP_ON_SIGN_OUT = new Set\(\[([\s\S]*?)\]\);/);
    expect(m).not.toBeNull();
    const kept = (m[1].match(/'[^']+'/g) || []).map((s) => s.slice(1, -1)).sort();
    expect(kept).toEqual(['flock-theme', 'flock-theme-mode', 'flock_map_type', 'flock_notif_denied'].sort());
  });

  it('every kept key is one pullSettings overwrites for the next account', () => {
    const settings = fs.readFileSync(
      path.join(__dirname, '..', 'services', 'userSettings.js'), 'utf8'
    );
    ['flock-theme', 'flock-theme-mode', 'flock_map_type'].forEach((key) => {
      expect(settings).toContain(`'${key}'`);
    });
  });
});


describe('convergence', () => {
  it('a mid-session 401 clears the account data too, not just the token', async () => {
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ error: 'Invalid token' }, 401));

    await expect(getBlockedUsers()).rejects.toThrow();

    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_user_lat')).toBeNull();
    expect(localStorage.getItem('flock_deleted_dms')).toBeNull();
    expect(localStorage.getItem('flock-theme')).toBe('dark');
  });

  it('account deletion clears through the same function', () => {
    const del = API.slice(API.indexOf('export async function deleteAccount'));
    expect(del.slice(0, del.indexOf('\n}'))).toContain('clearLocalSession();');
  });

  it('nothing clears the token by hand any more', () => {
    // The old clearToken() dropped one key and was the reason two of the three
    // sign-out paths were partial.
    expect(API).not.toContain('function clearToken');
    expect(API).not.toContain("localStorage.removeItem('flockToken')");
  });

  it("App.js endSession delegates the whole wipe and clears nothing itself", () => {
    const start = APP.indexOf('const endSession = useCallback');
    expect(start).toBeGreaterThan(-1);
    const body = APP.slice(start, APP.indexOf('const beginSession', start));
    expect(body).toContain('logout().catch(() => {});');
    expect(body).not.toContain('localStorage.removeItem');
  });

  it('endSession is still the single teardown every session end reaches', () => {
    // The Log out button, the delete-account flow, the socket revoke and the
    // flock-session-expired event.
    expect(APP).toMatch(/onLogout=\{\(\w*\)\s*=>\s*endSession\(/);
    expect(APP).toContain("window.addEventListener('flock-session-expired', onExpired);");
    expect(APP).toContain('endSession(sessionEndCopy(reason)');
    const del = APP.indexOf('await deleteAccount(');
    expect(del).toBeGreaterThan(-1);
    const afterDelete = APP.slice(del, del + 900);
    expect(afterDelete).toContain("if (onLogout) onLogout(sessionEndCopy('account_deleted'));");
    expect(afterDelete).not.toContain("showToast('Your account has been deleted')");
  });

  // The one race this path has, driven rather than asserted about.
  it('a session-expired latch arriving first does not swallow the account-deleted line', () => {
    // The three conditions of the early return, verbatim. The model below
    // mirrors them, and this is what stops the model drifting off the source.
    expect(APP).toContain('const specific = !!(opts && opts.specific);');
    expect(APP).toContain('if (specific && note && sessionEndedByRevokeRef.current) setSessionNote(note);');
    expect(APP).toContain('sessionEndedByRevokeRef.current = !!note;');

    const expired = APP.match(/session_expired: '([^']*)'/)[1];
    const deleted = APP.match(/account_deleted: '([^']*)'/)[1];
    expect(expired).toBeTruthy();
    expect(deleted).toBeTruthy();

    const latch = () => {
      let ended = false;
      let byRevoke = false;
      let note = '';
      return {
        endSession(n, opts) {
          const specific = !!(opts && opts.specific);
          if (ended) {
            if (specific && n && byRevoke) note = n;
            return;
          }
          ended = true;
          byRevoke = !!n;
          note = n || '';
        },
        get note() { return note; },
      };
    };

    const expr = APP.match(/onLogout=\{((?:[^{}]|\{[^{}]*\})*)\}/);
    expect(expr).toBeTruthy();

    const model = latch();
    const onLogout = new Function('endSession', `return ${expr[1]};`)(model.endSession);

    // The 401 from a request that was in flight when the row went away.
    model.endSession(expired);
    // ...and then the delete call returns and the handler says why.
    onLogout(deleted);

    expect(model.note).toBe(deleted);

    const quiet = latch();
    new Function('endSession', `return ${expr[1]};`)(quiet.endSession)();
    expect(quiet.note).toBe('');
  });
});

describe('the native Google session', () => {
  it('is ended on iOS when the user signs out', async () => {
    asNativeIos();
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await logout();
    await flush();

    expect(mockSocialLogin.logout).toHaveBeenCalledTimes(1);
    expect(mockSocialLogin.logout).toHaveBeenCalledWith({ provider: 'google' });
  });

  it('is ended on the other two paths too, because they share one function', async () => {
    // Routing them through clearLocalSession() is what stops this from becoming a second,
    // partial teardown.
    asNativeIos();
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ error: 'Invalid token' }, 401));

    await expect(getBlockedUsers()).rejects.toThrow();
    await flush();

    expect(mockSocialLogin.logout).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('flockToken')).toBeNull();
  });

  it('is never reached on the web, and the plugin is never even imported', async () => {
    // The guard is what keeps the native module out of the web bundle.
    asWeb();
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await logout();
    await flush();

    expect(mockNativeModuleLoads).toBe(0);
    expect(mockSocialLogin.logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('flockToken')).toBeNull();
  });

  it('cannot stop the sign-out when it rejects', async () => {
    // The plugin rejects for real reasons: Google initialized in offline mode, the
    // GoogleSignIn dependency not linked into the build.
    asNativeIos();
    seedDevice();
    mockSocialLogin.logout.mockRejectedValue(new Error('logout is not implemented when using offline mode'));
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await expect(logout()).resolves.toBeUndefined();
    await flush();

    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_user_lat')).toBeNull();
    expect(isLoggedIn()).toBe(false);
  });

  it('cannot stop the sign-out when it throws synchronously', async () => {
    asNativeIos();
    seedDevice();
    mockSocialLogin.logout.mockImplementation(() => { throw new Error('bridge unavailable'); });
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await expect(logout()).resolves.toBeUndefined();
    await flush();

    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_deleted_dms')).toBeNull();
  });

  it('cannot stop the sign-out when the bridge is not there to call', async () => {
    asNativeIos();
    seedDevice();
    const real = mockSocialLogin.logout;
    delete mockSocialLogin.logout;
    try {
      global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));
      await expect(logout()).resolves.toBeUndefined();
      await flush();
    } finally {
      mockSocialLogin.logout = real;
    }

    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(isLoggedIn()).toBe(false);
  });

  it('runs AFTER the storage sweep, so nothing it does can come first', () => {
    // Order is the reason a plugin failure is survivable at all: by the time
    // the plugin is touched, the device is already wiped.
    const fn = API.slice(API.indexOf('export function clearLocalSession'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    expect(body.indexOf('sweepStore(window.localStorage)'))
      .toBeLessThan(body.indexOf('endNativeGoogleSession()'));
    // And it is fire-and-forget: clearLocalSession stays synchronous, so no
    // caller can be held open by the native bridge.
    expect(body).not.toContain('await');
    expect(API).not.toContain('export async function clearLocalSession');
  });

  it('imports the plugin lazily, inside the guard', () => {
    const fn = API.slice(API.indexOf('function endNativeGoogleSession'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    // A static import at the top of api.js would put the native module in the
    // web bundle no matter what the guard says.
    expect(API).not.toMatch(/^import .*@capgo\/capacitor-social-login/m);
    expect(body).toContain("import('@capgo/capacitor-social-login')");
    expect(body).toContain("getPlatform?.() === 'ios'");
    expect(body).toContain('.catch(');
  });
});

// The invite page stashes flock_pending_invite, and keeps the guest identity it names,
// seconds before it sends somebody to /app to join.
describe('a stored session that was already dead when the page loaded', () => {
  const freshApi = () => {
    let mod;
    jest.isolateModules(() => { mod = require('../services/api'); });
    return mod;
  };
  const GUEST = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
  const stashInvite = () => localStorage.setItem('flock_pending_invite', JSON.stringify({
    token: 'abcdefgh12', at: Date.now(), flockName: 'Friday', guestToken: GUEST,
  }));

  it('keeps the invite just stashed, and the guest identity it names, through the boot 401 and the logout after it', async () => {
    const api = freshApi();
    seedDevice();
    stashInvite();
    // An answer from some other visit, which the stash does not point at.
    localStorage.setItem('flock_guest_zzzzzzzz99', '{"name":"Someone else"}');
    global.fetch.mockResolvedValue(jsonRes({ error: 'Token expired' }, 401));

    // The boot's first request...
    await expect(api.getCurrentUser()).rejects.toMatchObject({ sessionExpired: true });
    // ...and App.js endSession, which answers the expiry event with logout().
    await api.logout();

    // Everything the dead account wrote is gone as before.
    expect(localStorage.getItem('flockToken')).toBeNull();
    expect(localStorage.getItem('flock_user_lat')).toBeNull();
    expect(localStorage.getItem('flock_deleted_dms')).toBeNull();
    expect(localStorage.getItem('flock_guest_zzzzzzzz99')).toBeNull();
    // The handoff is not, and the redeem after sign-in can read it.
    expect(localStorage.getItem('flock_guest_abcdefgh12')).toBe('{"name":"Sam"}');
    const { pendingInvite } = require('../services/inviteHandoff');
    expect(pendingInvite()).toEqual({ token: 'abcdefgh12', flockName: 'Friday', guestToken: GUEST });
  });

  it("keeps the name given on that invite's page for the sign-up form, and no other invite's", async () => {
    const boot = async (token) => {
      const api = freshApi();
      seedDevice();
      stashInvite();
      sessionStorage.setItem('flock_join_name', JSON.stringify({ token, guestToken: GUEST, name: 'Sam' }));
      global.fetch.mockResolvedValue(jsonRes({ error: 'Token expired' }, 401));
      await expect(api.getCurrentUser()).rejects.toMatchObject({ sessionExpired: true });
      await api.logout();
      return require('../services/inviteHandoff').pendingGuestName();
    };
    expect(await boot('abcdefgh12')).toBe('Sam');
    expect(await boot('zzzzzzzz99')).toBe('');
    expect(sessionStorage.getItem('flock_join_name')).toBeNull();
  });

  it('a session that ran in this page load takes the invite with it when it expires', async () => {
    const api = freshApi();
    seedDevice();
    stashInvite();
    global.fetch
      .mockResolvedValueOnce(jsonRes({ blocked: [] }))
      .mockResolvedValue(jsonRes({ error: 'Token expired' }, 401));

    await api.getBlockedUsers();
    await expect(api.getBlockedUsers()).rejects.toMatchObject({ sessionExpired: true });
    await api.logout();

    expect(localStorage.getItem('flock_pending_invite')).toBeNull();
    expect(localStorage.getItem('flock_guest_abcdefgh12')).toBeNull();
  });

  it('a sign-out with a token in hand takes it, whether or not anything had answered yet', async () => {
    const api = freshApi();
    seedDevice();
    stashInvite();
    global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

    await api.logout();

    expect(localStorage.getItem('flock_pending_invite')).toBeNull();
    expect(localStorage.getItem('flock_guest_abcdefgh12')).toBeNull();
  });

  it('a stash with no readable link token keeps no guest identity', async () => {
    const api = freshApi();
    seedDevice();
    localStorage.setItem('flock_pending_invite', '{not json');
    global.fetch.mockResolvedValue(jsonRes({ error: 'Token expired' }, 401));

    await expect(api.getCurrentUser()).rejects.toMatchObject({ sessionExpired: true });

    expect(localStorage.getItem('flock_guest_abcdefgh12')).toBeNull();
  });

  // The redeem after sign-in keeps a stash it could not use (an unverified email, a
  // dropped connection), so account A can leave one while A's token is still good.
  describe('dated against the stored token\'s expiry', () => {
    const nowSec = () => Math.floor(Date.now() / 1000);
    const jwtExpiring = (exp) => {
      const b64url = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
      return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ userId: 42, tv: 0, iat: exp - 86400, exp })}.sig`;
    };
    const stashAt = (at) => localStorage.setItem('flock_pending_invite', JSON.stringify({
      token: 'abcdefgh12', at, flockName: 'Friday', guestToken: GUEST,
    }));
    const bootInto401 = async (api) => {
      global.fetch.mockResolvedValue(jsonRes({ error: 'Token expired' }, 401));
      await expect(api.getCurrentUser()).rejects.toMatchObject({ sessionExpired: true });
      await api.logout();
    };

    it('keeps a stash written after the token had already expired', async () => {
      const api = freshApi();
      seedDevice();
      localStorage.setItem('flockToken', jwtExpiring(nowSec() - 2 * 86400));
      stashAt(Date.now() - 60 * 1000);

      await bootInto401(api);

      expect(localStorage.getItem('flock_pending_invite')).not.toBeNull();
      expect(localStorage.getItem('flock_guest_abcdefgh12')).toBe('{"name":"Sam"}');
    });

    it('takes a stash written while that token still worked, and the guest identity it names', async () => {
      const api = freshApi();
      seedDevice();
      localStorage.setItem('flockToken', jwtExpiring(nowSec() - 3600));
      stashAt(Date.now() - 3 * 3600 * 1000);

      await bootInto401(api);

      expect(localStorage.getItem('flock_pending_invite')).toBeNull();
      expect(localStorage.getItem('flock_guest_abcdefgh12')).toBeNull();
      const { pendingInvite } = require('../services/inviteHandoff');
      expect(pendingInvite()).toBeNull();
    });

    it('keeps an invite and a friend code this tab came from when the session was revoked before its token ran out', async () => {
      const api = freshApi();
      seedDevice();
      localStorage.setItem('flockToken', jwtExpiring(nowSec() + 3600));
      const { rememberFriendCode, pendingFriendCode } = require('../lib/friendCode');
      rememberFriendCode('FLOCK-NJQXUGUM', { here: true });
      const at = Date.now();
      stashAt(at);
      sessionStorage.setItem('flock_pending_invite', String(at));

      await bootInto401(api);

      expect(localStorage.getItem('flock_pending_invite')).not.toBeNull();
      expect(localStorage.getItem('flock_guest_abcdefgh12')).toBe('{"name":"Sam"}');
      expect(pendingFriendCode()).toBe('FLOCK-NJQXUGUM');
    });

    it('takes what the tab kept once that account has been seen signed in', async () => {
      seedDevice();
      localStorage.setItem('flockToken', jwtExpiring(nowSec() + 3600));
      const at = Date.now();
      stashAt(at);
      sessionStorage.setItem('flock_pending_invite', String(at));
      global.fetch.mockResolvedValue(jsonRes({ blocked: [] }));
      await freshApi().getBlockedUsers();

      // The same tab loaded again, after the session was revoked.
      await bootInto401(freshApi());

      expect(localStorage.getItem('flock_pending_invite')).toBeNull();
    });

    it('takes a stash with no date, which cannot be shown to be newer', async () => {
      const api = freshApi();
      seedDevice();
      localStorage.setItem('flockToken', jwtExpiring(nowSec() - 3600));
      localStorage.setItem('flock_pending_invite', JSON.stringify({ token: 'abcdefgh12', guestToken: GUEST }));

      await bootInto401(api);

      expect(localStorage.getItem('flock_pending_invite')).toBeNull();
      expect(localStorage.getItem('flock_guest_abcdefgh12')).toBeNull();
    });
  });

  // Held on the same date rule as the invite, and taken by a session that ran.
  describe("a friend's code waiting through the sign-in", () => {
    const nowSec = () => Math.floor(Date.now() / 1000);
    const jwtExpiring = (exp) => {
      const b64url = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
      return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ userId: 42, tv: 0, iat: exp - 86400, exp })}.sig`;
    };
    const keepCode = (at) => localStorage.setItem('flock_pending_friend_code', JSON.stringify({ code: 'FLOCK-NJQXUGUM', at }));

    it('survives a boot that finds the session already dead, when it was kept after the token ran out', async () => {
      const api = freshApi();
      seedDevice();
      localStorage.setItem('flockToken', jwtExpiring(nowSec() - 2 * 86400));
      keepCode(Date.now() - 60 * 1000);
      global.fetch.mockResolvedValue(jsonRes({ error: 'Token expired' }, 401));

      await expect(api.getCurrentUser()).rejects.toMatchObject({ sessionExpired: true });
      await api.logout();

      const { pendingFriendCode } = require('../lib/friendCode');
      expect(pendingFriendCode()).toBe('FLOCK-NJQXUGUM');
      expect(localStorage.getItem('flockToken')).toBeNull();
    });

    it('goes with a session that was still good when it was kept', async () => {
      const api = freshApi();
      seedDevice();
      localStorage.setItem('flockToken', jwtExpiring(nowSec() - 3600));
      keepCode(Date.now() - 3 * 3600 * 1000);
      global.fetch.mockResolvedValue(jsonRes({ error: 'Token expired' }, 401));

      await expect(api.getCurrentUser()).rejects.toMatchObject({ sessionExpired: true });
      await api.logout();

      expect(localStorage.getItem('flock_pending_friend_code')).toBeNull();
    });

    it('goes with a sign-out, like everything else the account left on the device', async () => {
      const api = freshApi();
      seedDevice();
      keepCode(Date.now());
      localStorage.setItem('flock_friend_code', JSON.stringify({ userId: 42, code: 'FLOCK-KP5ETGZF', url: 'https://www.flockcorp.com/add/FLOCK-KP5ETGZF', qr: '{"type":"flock_friend","code":"FLOCK-KP5ETGZF"}' }));
      // With the people the contacts checks had found, who go with it.
      localStorage.setItem('flock_contacts_cursor_42', JSON.stringify({ nextBatch: 3, total: 1240, sent: 600, checked: 600, users: [{ id: 9, name: 'Tobias', profile_image_url: null }] }));
      global.fetch.mockResolvedValue(jsonRes({ message: 'Logged out successfully' }));

      await api.logout();

      expect(localStorage.getItem('flock_pending_friend_code')).toBeNull();
      expect(localStorage.getItem('flock_friend_code')).toBeNull();
      expect(localStorage.getItem('flock_contacts_cursor_42')).toBeNull();
    });
  });
});
