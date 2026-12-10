/**
 * SIGN-OUT — the server call, and the device wipe.
 *
 * Two real defects, both fixed by the code these tests pin:
 *
 *   1. Sign-out never told the server. logout() dropped the token locally and
 *      that was it, so a JWT copied off a phone before sign-out stayed valid
 *      for the rest of its 24h TTL. logout() now POSTs /api/auth/logout with
 *      the live bearer token first. That route is advisory today (tokens carry
 *      no per-session id; only /logout-all revokes, by bumping token_version,
 *      and no UI reaches it) — the client's half of the contract is to declare
 *      the session over regardless, so the day the route learns to revoke,
 *      every shipped build already asks it to.
 *
 *   2. Sign-out left the account's data on the handset. Three keys were
 *      cleared; flock_user_lat/_lng, flock_deleted_dms, flock_pinned,
 *      flock_interests, flock_order and every flock_checkin_<placeId> survived
 *      it. Flock's users are 13-22 and borrowed phones are normal, so the next
 *      person to sign in inherited the previous one's last known location and
 *      deleted-DM list.
 *
 * THE RULE THESE TESTS ENFORCE, in order of importance:
 *
 *   - The local wipe is unconditional. Offline, expired token, dead server,
 *     hung socket: the device is signed out anyway, synchronously, before any
 *     promise settles. Nobody stays logged in because the network was down.
 *   - The wipe is default-deny over the flock* namespace, so a prefix family
 *     (flock_checkin_<placeId>) and any key added later are covered without
 *     being named. Only KEEP_ON_SIGN_OUT survives, and every survivor is a
 *     device fact with nothing personal in it.
 *   - There is exactly ONE clearing path. logout(), the 401 handler and
 *     account deletion all route through clearLocalSession(); App.js's
 *     endSession() clears nothing of its own. A second half-clearing path is
 *     how the leak survived this long.
 *   - The wipe reaches the credential that is NOT in localStorage. On iOS,
 *     "Continue with Google" runs Google's own SDK and GIDSignIn keeps its
 *     session in the keychain, so a perfect storage sweep still left the
 *     previous user one tap from signing back in on a handed-over phone.
 *     clearLocalSession() now calls the plugin's logout as well - guarded to
 *     native iOS, lazily imported so the web bundle never pulls the native
 *     module in, and fire-and-forget so a plugin that is absent, disabled or
 *     rejecting cannot hold a sign-out open or undo one.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false
 */

import { logout, clearLocalSession, isLoggedIn, getBlockedUsers } from '../services/api';

// The native Google session. api.js reaches it through a dynamic import behind
// an isNativeIos() guard, so the getter below is what proves the web build
// never touches the module at all: on web it is never read.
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
// The delete-account flow lives on the profile and settings screen (the You
// tab), which left App.js on 2026-08-27 for screens/ProfileSettings.js. Its
// `await deleteAccount(...)` handler and the onLogout it calls went with it,
// while endSession, beginSession and the session-expired wiring stayed in
// App.js, so both files are read: App.js offsets are unchanged because the
// screen is appended after them.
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
// Derived by grepping localStorage writes across frontend/src; the inventory
// and the per-key reasoning live in the SIGN-OUT comment in api.js.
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

// ═══════════════════════════════════════════════════════════════════════════
// 1. Sign-out calls the server
// ═══════════════════════════════════════════════════════════════════════════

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

// ═══════════════════════════════════════════════════════════════════════════
// 2. The wipe does not depend on the server answering
// ═══════════════════════════════════════════════════════════════════════════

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

// ═══════════════════════════════════════════════════════════════════════════
// 3. Everything the account wrote is gone
// ═══════════════════════════════════════════════════════════════════════════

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
    // What a tab keeps for its own next page (the SIGN-OUT comment in api.js
    // lists it), and a key nobody has added yet, so the next writer is covered
    // by default rather than by remembering this file exists.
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

// ═══════════════════════════════════════════════════════════════════════════
// 4. What stays, and why
// ═══════════════════════════════════════════════════════════════════════════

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
    // Kept, it identified the next account on a shared phone to PostHog on
    // the last one's yes. The same account signing straight back in gets its
    // answer back from memory; analyticsConsentSignOut.test.js holds that.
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

// ═══════════════════════════════════════════════════════════════════════════
// 5. One clearing path
// ═══════════════════════════════════════════════════════════════════════════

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
    // This pins the PROPERTY, that onLogout routes into endSession and nowhere
    // else, rather than the exact spelling of the arrow function. It used to
    // pin the literal text of that line, and when onLogout gained a parameter
    // so a deleted account could say so on the login screen, the pin went red
    // while the property it exists to protect was untouched. A test that fails
    // on a change it does not care about teaches people to edit tests until
    // they pass, which is the habit that makes the next real failure look like
    // noise.
    expect(APP).toMatch(/onLogout=\{\(\w*\)\s*=>\s*endSession\(/);
    expect(APP).toContain("window.addEventListener('flock-session-expired', onExpired);");
    expect(APP).toContain('endSession(sessionEndCopy(reason)');
    // The delete flow reaches the same teardown, and now hands it the
    // account_deleted line instead of nothing. The toast it used to raise was
    // painted onto a tree that unmounted in the same commit, so the person who
    // deleted their account saw a bare login screen and could not tell it apart
    // from a session expiring.
    const del = APP.indexOf('await deleteAccount(');
    expect(del).toBeGreaterThan(-1);
    const afterDelete = APP.slice(del, del + 900);
    expect(afterDelete).toContain("if (onLogout) onLogout(sessionEndCopy('account_deleted'));");
    expect(afterDelete).not.toContain("showToast('Your account has been deleted')");
  });

  // THE ONE RACE THIS PATH HAS, driven rather than asserted about.
  //
  // endSession latches, and its own comment says a session end "almost always
  // arrives on two of those channels at once". Deleting an account IS that
  // case, by construction and not by bad luck: DELETE /api/users/me COMMITs the
  // delete, cuts every socket for the account and only THEN answers, so any
  // request already in flight on this device comes back 401 while the delete
  // call is still awaiting. api.js turns that 401 into a
  // 'flock-session-expired' event, App.js turns that into
  // endSession(sessionEndCopy('session_expired')) with no opts, and the latch
  // closes on the generic line before onLogout is ever called.
  //
  // The account_deleted line then arrives second and hits the early return,
  // which replaces a latched note ONLY for a caller that marked its reason
  // specific. The revoke path passes { specific: true } for exactly this
  // reason. The delete path did not, so the person who had just typed DELETE
  // and pressed the red button landed on "Your session expired. Sign in again
  // to pick up where you left off." That is the same login screen, word for
  // word, that this whole commit exists to stop them seeing.
  //
  // The onLogout expression is lifted out of App.js and RUN, so this cannot
  // keep passing against a call that no longer marks itself.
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
    // eslint-disable-next-line no-new-func
    const onLogout = new Function('endSession', `return ${expr[1]};`)(model.endSession);

    // The 401 from a request that was in flight when the row went away.
    model.endSession(expired);
    // ...and then the delete call returns and the handler says why.
    onLogout(deleted);

    expect(model.note).toBe(deleted);

    // The Log out button still leaves the screen silent: a sign-out the user
    // asked for must not be annotated, and it must not be able to overwrite a
    // note either.
    const quiet = latch();
    // eslint-disable-next-line no-new-func
    new Function('endSession', `return ${expr[1]};`)(quiet.endSession)();
    expect(quiet.note).toBe('');
  });
});

// ===========================================================================
// 6. The credential that is not in localStorage
//
// f3db39c cleared the whole flock* namespace and told the server, and it was
// still possible to hand the phone to someone else, tap "Continue with
// Google", and land straight back in the previous user's account with no
// password: @capgo/capacitor-social-login drives GIDSignIn, which keeps the
// authenticated Google account in the iOS keychain, and nothing called its
// logout(). That is the same shared-phone leak the sweep exists to close,
// sitting one layer below the sweep.
//
// The three properties below are the ones that make this safe to put inside
// clearLocalSession(), which is the function every session-ending path
// converges on and which must never fail.
// ===========================================================================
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
    // A 401 mid-session and account deletion are sign-outs the user did not
    // tap. Routing them through clearLocalSession() is what stops this from
    // becoming a second, partial teardown.
    asNativeIos();
    seedDevice();
    global.fetch.mockResolvedValue(jsonRes({ error: 'Invalid token' }, 401));

    await expect(getBlockedUsers()).rejects.toThrow();
    await flush();

    expect(mockSocialLogin.logout).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('flockToken')).toBeNull();
  });

  it('is never reached on the web, and the plugin is never even imported', async () => {
    // The guard is what keeps the native module out of the web bundle. If
    // this ever fires, every web user downloads a GoogleSignIn shim they
    // cannot use, and the web build starts depending on a native plugin.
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
    // The plugin rejects for real reasons: Google initialized in offline
    // mode, the GoogleSignIn dependency not linked into the build. None of
    // them is a reason to leave someone signed in on a borrowed phone.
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
    // A build where the provider is disabled in capacitor.config.ts, or where
    // the GoogleSignIn dependency is not linked, resolves to a plugin object
    // with nothing callable on it. That is a TypeError inside the promise
    // chain, and it must land in the same place a rejection does.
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

// ===========================================================================
// 7. A stored session that was already dead when the page loaded
//
// The invite page stashes flock_pending_invite, and keeps the guest identity
// it names, seconds before it sends somebody to /app to join. A browser still
// holding a token that expired days ago answered the boot's GET /api/auth/me
// with 401, the sweep took the invite with it, and the person signed in to an
// empty Nest with nothing said, their guest answer no longer retirable. The
// rule pinned here: that handoff survives a clear only when no request in this
// page load had seen the session alive. A session that ran still takes it.
//
// Each case loads api.js fresh, because "has this page load seen the session
// alive" is module state and the suites above have already made successful
// requests with a token.
// ===========================================================================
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
    // eslint-disable-next-line global-require
    const { pendingInvite } = require('../services/inviteHandoff');
    expect(pendingInvite()).toEqual({ token: 'abcdefgh12', flockName: 'Friday', guestToken: GUEST });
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

  // THE STASH HAS TO BE NEWER THAN THE SESSION IT OUTLIVES.
  //
  // "No request in this page load saw the session alive" says the token is
  // dead, not that the stash came after it died. The redeem after sign-in
  // keeps a stash it could not use (an unverified email, a dropped
  // connection), so account A can leave one while A's token is still good. The
  // token expires, somebody else opens the app, and the boot's 401 used to keep
  // A's stash for them: they signed in and were joined into A's plan and its
  // chat, carrying A's guest identity. The stored token's own exp dates it.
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
      // eslint-disable-next-line global-require
      const { pendingInvite } = require('../services/inviteHandoff');
      expect(pendingInvite()).toBeNull();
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

  // A FRIEND'S CODE FROM THE /add/ PAGE (website/FriendLink.js) is kept the
  // same way and for the same reason: the page keeps it and opens /app, and a
  // browser holding a token that ran out days ago answers that boot with a 401.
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

      // eslint-disable-next-line global-require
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
