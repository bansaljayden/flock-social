// Analytics privacy: the youngest permitted user is 13, so the PostHog config is
// minimize-by-default and every value is locked here.
const fs = require('fs');
const path = require('path');

// index.js boots the whole page router at import time. The render is not
// under test here, so react-dom is stubbed BEFORE the import runs.
jest.mock('react-dom/client', () => ({
  createRoot: () => ({ render: () => {} }),
}));

const SRC = path.resolve(__dirname, '..');
const readSrc = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');

let scrubUrlTokens;
let POSTHOG_PRIVACY_CONFIG;
let POSTHOG_SIGNED_IN_CONFIG;
let isLocalAnalyticsOrigin;

beforeAll(() => {
  // Neither analytics SDK may lazy-load during the module boot below.
  delete process.env.REACT_APP_POSTHOG_KEY;
  delete process.env.REACT_APP_SENTRY_DSN;
  ({ scrubUrlTokens, POSTHOG_PRIVACY_CONFIG, POSTHOG_SIGNED_IN_CONFIG, isLocalAnalyticsOrigin } = require('../index'));
});

describe('scrubUrlTokens', () => {
  test('guest invite path tokens are replaced', () => {
    expect(scrubUrlTokens('https://flockcorp.com/i/aB3_x-9Zq')).toBe('https://flockcorp.com/i/:token');
    expect(scrubUrlTokens('/i/abc123 then /i/def456')).toBe('/i/:token then /i/:token');
  });

  test('the token of a plan started on the website, on its /w/ path, goes the same way', () => {
    const token = 'Wq3_x-9Z'.repeat(3);
    expect(scrubUrlTokens(`https://flockcorp.com/w/${token}`)).toBe('https://flockcorp.com/w/:token');
    expect(scrubUrlTokens(`/w/${token}?open=1 then /i/${token}`)).toBe('/w/:token?open=1 then /i/:token');
  });

  test('password reset tokens are scrubbed from fragment, query, and later params', () => {
    const tok = 'a'.repeat(32) + '.QmFzZTY0dXJsVmVyaWZpZXJfLTAxMjM';
    expect(scrubUrlTokens(`https://flockcorp.com/reset-password#token=${tok}`))
      .toBe('https://flockcorp.com/reset-password#token=redacted');
    expect(scrubUrlTokens(`https://flockcorp.com/reset-password?token=${tok}`))
      .toBe('https://flockcorp.com/reset-password?token=redacted');
    expect(scrubUrlTokens(`https://flockcorp.com/reset-password?utm_source=mail&token=${tok}&x=1`))
      .toBe('https://flockcorp.com/reset-password?utm_source=mail&token=redacted&x=1');
    expect(scrubUrlTokens('/reset-password#TOKEN=AbC')).toBe('/reset-password#TOKEN=redacted');
  });

  test("a plan's host link keeps neither the plan nor the host", () => {
    const { hostLinkFor } = require('../lib/guestLink');
    const link = hostLinkFor(`https://flockcorp.com/w/${'k'.repeat(24)}`, '11111111-2222-4333-8444-555555555555');
    expect(scrubUrlTokens(`opened ${link} twice`)).toBe('opened https://flockcorp.com/w/:token#host=redacted twice');
  });

  test('a plan filled in on /start keeps neither its name nor its place', () => {
    expect(scrubUrlTokens('https://www.flockcorp.com/start#plan=Sam%27s+30th&where=12+Elm+St')).toBe('https://www.flockcorp.com/start#:plan');
    expect(scrubUrlTokens('left /start/?plan=Trivia&on=tue twice')).toBe('left /start/?:plan twice');
    expect(scrubUrlTokens('https://www.flockcorp.com/start')).toBe('https://www.flockcorp.com/start');
  });

  test('innocent strings and non-strings pass through unchanged', () => {
    expect(scrubUrlTokens('https://flockcorp.com/privacy?tab=1')).toBe('https://flockcorp.com/privacy?tab=1');
    expect(scrubUrlTokens('/invite and ?tokens=2 stay')).toBe('/invite and ?tokens=2 stay');
    expect(scrubUrlTokens(42)).toBe(42);
    expect(scrubUrlTokens(null)).toBe(null);
    expect(scrubUrlTokens(undefined)).toBe(undefined);
  });
});

describe('POSTHOG_PRIVACY_CONFIG is pinned to minimum collection', () => {
  test('the locked values', () => {
    const c = POSTHOG_PRIVACY_CONFIG;
    expect(c.autocapture).toBe(false);
    expect(c.disable_session_recording).toBe(true);
    expect(c.capture_heatmaps).toBe(false);
    expect(c.capture_dead_clicks).toBe(false);
    expect(c.capture_exceptions).toBe(false);
    expect(c.disable_surveys).toBe(true);
    expect(c.advanced_disable_flags).toBe(true);
    // PostHog's own web vitals and network timing: not in the policy's list.
    expect(c.capture_performance).toBe(false);
    expect(c.person_profiles).toBe('identified_only');
    expect(c.persistence).toBe('localStorage'); // no cookie mode: see PrivacyPolicy.js
    expect(c.respect_dnt).toBe(true);
    expect(c.mask_personal_data_properties).toBe(true);
    expect(c.custom_personal_data_properties).toContain('token');
    expect(typeof c.before_send).toBe('function');
  });

  test('every option name exists in the installed SDK, so none can be a silently ignored typo', () => {
    // Ask Node where the package is rather than hand-building a path into node_modules.
    const typesFile = (() => {
      let dir = path.dirname(require.resolve('@posthog/types'));
      for (let i = 0; i < 4; i += 1) {
        const candidate = path.join(dir, 'posthog-config.d.ts');
        if (fs.existsSync(candidate)) return candidate;
        dir = path.dirname(dir);
      }
      throw new Error(
        'posthog-config.d.ts is not next to the resolved @posthog/types entry point. '
        + 'The package moved its declaration files. Find the new location and update '
        + 'this lookup; do not delete the test, or a mistyped privacy option becomes '
        + 'silently ignored again.'
      );
    })();
    const types = fs.readFileSync(typesFile, 'utf8');
    for (const key of new Set([...Object.keys(POSTHOG_PRIVACY_CONFIG), ...Object.keys(POSTHOG_SIGNED_IN_CONFIG)])) {
      expect({ key, declared: new RegExp(`^\\s*${key}\\??:`, 'm').test(types) })
        .toEqual({ key, declared: true });
    }
    // The two options the app's start and stop set at run time, and nothing
    // else: capture is turned off and on without a record written to storage.
    for (const key of ['persistence', 'opt_out_capturing_by_default']) {
      expect({ key, declared: new RegExp(`^\\s*${key}\\??:`, 'm').test(types) })
        .toEqual({ key, declared: true });
    }
  });

  test('init is handed one of the two pinned objects, never a drifted copy', () => {
    const index = readSrc('index.js');
    // Exactly the explicit-yes config or the app's signed-in default, chosen
    // inline, so there is no third object for a setting to widen in.
    expect(index).toMatch(/posthog\.init\(process\.env\.REACT_APP_POSTHOG_KEY, kept \? POSTHOG_PRIVACY_CONFIG : POSTHOG_SIGNED_IN_CONFIG\)/);
    // One init in the codebase; api.js only reaches for the singleton.
    expect(index.match(/posthog\.init\(/g)).toHaveLength(1);
  });

  test('the signed-in config is the pinned config with memory persistence, and differs in nothing else', () => {
    expect(POSTHOG_SIGNED_IN_CONFIG.persistence).toBe('memory');
    const { persistence: a, ...rest } = POSTHOG_SIGNED_IN_CONFIG;
    const { persistence: b, ...pinned } = POSTHOG_PRIVACY_CONFIG;
    expect(a).not.toBe(b);
    expect(Object.keys(rest).sort()).toEqual(Object.keys(pinned).sort());
    for (const key of Object.keys(pinned)) {
      expect({ key, same: rest[key] === pinned[key] }).toEqual({ key, same: true });
    }
  });

  // The app never toggles capture with opt_in_capturing or opt_out_capturing, because
  // both write a record of the choice to local storage.
  test('the app\'s start and stop write no consent record', () => {
    const index = readSrc('index.js');
    const start = index.slice(index.indexOf('function startAccountAnalytics() {'));
    const stop = index.slice(index.indexOf('function stopAccountAnalytics() {'));
    const off = index.slice(index.indexOf('function switchOff(posthog) {'));
    const body = (s) => s.slice(0, s.indexOf('\n}'));
    for (const fn of [body(start), body(stop), body(off)]) {
      expect(fn.length).toBeGreaterThan(50);
      expect(fn).not.toMatch(/opt_in_capturing|opt_out_capturing\(/);
    }
    expect(body(start)).toMatch(/opt_out_capturing_by_default: false/);
    expect(body(stop)).toMatch(/if \(posthog\) switchOff\(posthog\);/);
    expect(body(off)).toMatch(/opt_out_capturing_by_default: true/);
  });
});

describe('before_send', () => {
  const send = (event) => POSTHOG_PRIVACY_CONFIG.before_send(event);

  test('scrubs tokens from every string property, including ones added by future SDK versions', () => {
    const event = {
      event: '$pageview',
      properties: {
        $current_url: 'https://flockcorp.com/i/secretguest',
        $pathname: '/i/secretguest',
        $referrer: 'https://flockcorp.com/reset-password?token=abc.def',
        $session_entry_url: 'https://flockcorp.com/reset-password#token=abc.def',
        $set_once: { $initial_current_url: 'https://flockcorp.com/i/firsttouch' },
        list: ['https://flockcorp.com/i/inarray'],
        count: 3,
      },
      $set: { last_url: 'https://flockcorp.com/i/insetblock' },
      $set_once: { first_url: 'https://flockcorp.com/reset-password?token=xyz' },
    };
    const out = send(event);
    expect(out.properties.$current_url).toBe('https://flockcorp.com/i/:token');
    expect(out.properties.$pathname).toBe('/i/:token');
    expect(out.properties.$referrer).toBe('https://flockcorp.com/reset-password?token=redacted');
    expect(out.properties.$session_entry_url).toBe('https://flockcorp.com/reset-password#token=redacted');
    expect(out.properties.$set_once.$initial_current_url).toBe('https://flockcorp.com/i/:token');
    expect(out.properties.list[0]).toBe('https://flockcorp.com/i/:token');
    expect(out.properties.count).toBe(3);
    expect(out.$set.last_url).toBe('https://flockcorp.com/i/:token');
    expect(out.$set_once.first_url).toBe('https://flockcorp.com/reset-password?token=redacted');
    expect(JSON.stringify(out)).not.toMatch(/secretguest|firsttouch|inarray|insetblock|abc\.def|token=xyz/);
  });

  test('asks ingestion to skip GeoIP so no location is derived from the IP', () => {
    const out = send({ event: 'signup', properties: { method: 'email' } });
    expect(out.properties.$geoip_disable).toBe(true);
  });

  test('never drops or breaks an event it was not built for', () => {
    expect(send(null)).toBe(null);
    expect(send({ event: 'bare' })).toEqual({ event: 'bare' });
    const cyclic = { event: 'deep', properties: {} };
    cyclic.properties.self = cyclic.properties; // depth cap must hold
    expect(() => send(cyclic)).not.toThrow();
  });
});

describe('the real SDK honors the shipped config', () => {
  test('init writes no cookie, keeps state in localStorage, and starts no recording', () => {
    const posthog = require('posthog-js').default;
    const instance = posthog.init(
      'phc_analytics_privacy_test',
      {
        ...POSTHOG_PRIVACY_CONFIG,
        disable_external_dependency_loading: true,
        disable_compression: true,
        before_send: [POSTHOG_PRIVACY_CONFIG.before_send, () => null],
      },
      'analytics_privacy_test'
    );
    expect(instance).toBeTruthy();

    expect(instance.config.persistence).toBe('localStorage');
    expect(document.cookie).not.toMatch(/ph_/);
    const phKeys = Object.keys(window.localStorage).filter((k) => k.startsWith('ph_'));
    expect(phKeys.length).toBeGreaterThan(0);

    expect(instance.config.disable_session_recording).toBe(true);
    expect(instance.sessionRecordingStarted()).toBe(false);
  });

  test('the signed-in config stores nothing on the device, through a whole session', () => {
    const token = 'phc_signed_in_memory_test';
    window.localStorage.clear();
    window.sessionStorage.clear();
    const posthog = require('posthog-js').default;
    const sent = [];
    const instance = posthog.init(
      token,
      {
        ...POSTHOG_SIGNED_IN_CONFIG,
        disable_external_dependency_loading: true,
        disable_compression: true,
        before_send: [POSTHOG_SIGNED_IN_CONFIG.before_send, (event) => { if (event) sent.push(event.event); return null; }],
      },
      'signed_in_memory_test'
    );
    expect(instance).toBeTruthy();
    expect(instance.config.persistence).toBe('memory');
    expect(instance.is_capturing()).toBe(true);

    instance.identify('42');
    instance.capture('screen_viewed', { screen: 'home' });
    expect(sent).toContain('screen_viewed');

    // The app's stop: forget the account, turn capture off in memory.
    instance.reset();
    instance.set_config({ persistence: 'memory', opt_out_capturing_by_default: true });
    expect(instance.is_capturing()).toBe(false);
    const before = sent.length;
    instance.capture('screen_viewed', { screen: 'home' });
    expect(sent.length).toBe(before);

    // And the app's start for the next account on the same page.
    instance.set_config({ persistence: 'memory', opt_out_capturing_by_default: false });
    expect(instance.is_capturing()).toBe(true);

    const phKeys = (store) => Object.keys(store).filter((k) => k.startsWith('ph_') || k.startsWith('__ph'));
    expect(phKeys(window.localStorage)).toEqual([]);
    expect(phKeys(window.sessionStorage)).toEqual([]);
    expect(document.cookie).not.toMatch(/ph_/);
  });

  test('a website no after a yes ends capture and leaves nothing on the device, and a later yes starts again', () => {
    const token = 'phc_website_change_test';
    window.localStorage.clear();
    window.sessionStorage.clear();
    const posthog = require('posthog-js').default;
    const sent = [];
    const instance = posthog.init(
      token,
      {
        ...POSTHOG_PRIVACY_CONFIG,
        disable_external_dependency_loading: true,
        disable_compression: true,
        before_send: [POSTHOG_PRIVACY_CONFIG.before_send, (event) => { if (event) sent.push(event.event); return null; }],
      },
      'website_change_test'
    );
    const kept = () => [window.localStorage, window.sessionStorage]
      .flatMap((store) => Object.keys(store).filter((k) => k.startsWith('ph_') || k.startsWith('__ph')));
    const visitor = instance.get_distinct_id();
    expect(window.localStorage.getItem(`ph_${token}_posthog`)).toContain(visitor);

    // index.js switchOff, then clearPostHogStorage.
    instance.reset(true);
    instance.set_config({ persistence: 'memory', opt_out_capturing_by_default: true });
    kept().forEach((k) => { window.localStorage.removeItem(k); window.sessionStorage.removeItem(k); });
    sent.length = 0;
    instance.capture('page_read');
    expect(instance.is_capturing()).toBe(false);
    expect(sent).toEqual([]);
    expect(kept()).toEqual([]);

    // index.js startAnalytics, on the same page.
    instance.set_config({ persistence: 'localStorage', opt_out_capturing_by_default: false });
    instance.capture('page_read');
    expect(instance.is_capturing()).toBe(true);
    expect(sent).toEqual(['page_read']);
    expect(instance.get_distinct_id()).not.toBe(visitor);
    expect(window.localStorage.getItem(`ph_${token}_posthog`)).toContain(instance.get_distinct_id());
  });

  // Older builds switched the SDK off at every sign-out with opt_out_capturing, which
  // leaves a record in local storage that init obeys.
  test('the opt-out record the app removes before its first start is the one this SDK obeys', () => {
    const posthog = require('posthog-js').default;
    const index = readSrc('index.js');
    expect(index).toContain('const optOutRecord = `__ph_opt_in_out_${key}`;');
    const quiet = {
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      disable_compression: true,
    };

    const staleToken = 'phc_stale_opt_out_test';
    window.localStorage.setItem(`__ph_opt_in_out_${staleToken}`, '0');
    const stale = posthog.init(staleToken, { ...POSTHOG_SIGNED_IN_CONFIG, ...quiet }, 'stale_opt_out_test');
    expect(stale.is_capturing()).toBe(false);

    const clearedToken = 'phc_cleared_opt_out_test';
    window.localStorage.setItem(`__ph_opt_in_out_${clearedToken}`, '0');
    window.localStorage.removeItem(`__ph_opt_in_out_${clearedToken}`);
    const cleared = posthog.init(clearedToken, { ...POSTHOG_SIGNED_IN_CONFIG, ...quiet }, 'cleared_opt_out_test');
    expect(cleared.is_capturing()).toBe(true);
    expect(window.localStorage.getItem(`__ph_opt_in_out_${clearedToken}`)).toBeNull();
  });
});

describe('capture-site sweep: what leaves the device is a short, named list', () => {
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.jsx?$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  test('posthog.capture and posthog.identify appear only in services/api.js', () => {
    const offenders = [];
    for (const file of walk(SRC)) {
      if (file.includes('__tests__')) continue;
      const text = fs.readFileSync(file, 'utf8');
      if (/posthog\.(capture|identify)\(/.test(text)) offenders.push(path.relative(SRC, file));
    }
    expect(offenders).toEqual([path.join('services', 'api.js')]);
  });

  test('identify sends the numeric account id and nothing else', () => {
    const api = readSrc('services', 'api.js');
    expect(api).toMatch(/posthog\.identify\(String\(user\.id\)\)/);
    // No person-properties argument: name and email stay out of PostHog.
    expect(api).not.toMatch(/posthog\.identify\([^)]*,\s*\{/);
  });

  // track(event, someVariable) would not match this pattern and would leave the file
  // silently.
  const trackCalls = () => {
    const api = readSrc('services', 'api.js');
    return [...api.matchAll(/\btrack\(\s*'([^']+)'\s*(?:,\s*\{([^}]*)\})?\s*\)/g)];
  };

  // Reads a key off each comma-separated segment whether it is written `key: value` or as
  // an ES6 shorthand `key`.
  const propKeys = (props) => (props
    ? props.split(',').map((seg) => (seg.match(/^\s*([A-Za-z_$][\w$]*)/) || [])[1]).filter(Boolean)
    : []);

  test('no tracked property key could carry message text, coordinates, or DOB', () => {
    const calls = trackCalls();
    expect(calls.length).toBeGreaterThan(0);
    const banned = /message|text|content|body|\blat\b|\blng\b|\blon\b|coord|location|geo|dob|birth|age|email|phone|name|address|token|password|secret|\bip\b/i;
    for (const [, eventName, props] of calls) {
      for (const key of propKeys(props)) {
        expect({ eventName, key, banned: banned.test(key) })
          .toEqual({ eventName, key, banned: false });
      }
    }
  });

  // The vocabulary is pinned, not merely reviewed.
  test('the event vocabulary is exactly this list', () => {
    const names = [...new Set(trackCalls().map(([, name]) => name))].sort();
    expect(names).toEqual([
      'app_opened',          // did anyone come back, and on which shell
      'attendance_marked',   // did the people who said yes turn up
      'auth_screen_viewed',  // arrival at the sign-up / sign-in form, the pre-auth denominator
      'birdie_message',      // is the assistant used, and how deep
      'budget_submitted',    // is budget matching used or skipped
      'crowd_feedback',      // is the crowd report submitted
      'dm_sent',
      'email_verified',      // the verification wall: coming down, or the link failing
      'flock_created',
      'flock_message_sent',
      'flock_rerun',
      'flock_rsvp',          // does an invited person ever answer
      'flock_status_set',    // does a plan reach confirmed, or die in planning
      'friend_request_accepted', // the graph formed: an edge exists only on accept
      'friend_request_sent',     // the graph attempted; with accepted, the funnel's two halves
      'invite_handoff_started', // did the guest who answered go make an account
      'invite_link_created',
      'invite_link_joined',
      'invite_link_opened',  // was the link the product spreads through opened
      'invite_sent',         // people added to a plan that already existed
      'location_error',      // why a fix failed: code, plugin id, retry, screen. No coordinate, no message
      'login',
      'login_failed',        // locked out, or uninterested
      'meter_capped',        // a free limit refused something: which meter, once a day
      'nfc_tap',
      'nfc_tap_action',
      'notification_permission', // the retention lever's outcome at each of the two asks
      'paywall_shown',       // the Pro sheet or /pro opened, and what opened it
      'pulse_set',           // the most-tapped control on the home screen: is Tonight used
      'purchase_completed',  // Pro bought: which store, which plan, never a price
      'push_opened',         // did a notification tap open the app, and to what
      'roost_question_asked',      // is the B2B advisor used, and does it answer
      'screen_viewed',       // the denominator: who ARRIVED where a step happens
      'signup',
      'signup_failed',       // the drop between the form and the account
      'venue_profile_created',     // does an owner who starts onboarding finish
      'venue_verification_requested',
      'venue_vote_cast',     // does the mechanic the product is named for run
      // How fast the app is on a REAL device.
      'web_vital',
    ]);
  });

  test('location_error carries four bounded keys and never the message', () => {
    const calls = trackCalls().filter(([, name]) => name === 'location_error');
    expect(calls).toHaveLength(1);
    expect(propKeys(calls[0][2]).sort()).toEqual(['code', 'detail', 'retried', 'source']);
    const api = readSrc('services', 'api.js');
    expect(api).toContain("const LOCATION_SOURCES = ['discover', 'toggle', 'flock_share', 'dm_share', 'emergency'];");
    expect(api).toContain("detail: String((err && err.detail) || '').slice(0, 24),");
    expect(api).toContain("code: [1, 2, 3].includes(code) ? code : 0,");
  });

  // The age gate is the one refusal that must produce no event.
  test('a 403 auth refusal is not recorded, and neither is a needsDob re-prompt', () => {
    const api = readSrc('services', 'api.js');
    expect(api).toMatch(/function authFailureIsRecordable\(err\) \{[\s\S]*?err\.status !== 403/);
    expect(api).toMatch(/function authFailureIsRecordable\(err\) \{[\s\S]*?needsDob\) return false;/);
    // Every auth failure capture is gated on it, none of them fires bare.
    const gated = [...api.matchAll(/track\('(signup_failed|login_failed)'/g)];
    expect(gated.length).toBe(5);
    for (const m of gated) {
      const line = api.slice(api.lastIndexOf('\n', m.index), m.index);
      expect({ event: m[1], gated: /authFailureIsRecordable\(err\)\)\s*$/.test(line) })
        .toEqual({ event: m[1], gated: true });
    }
  });
});

// A dev server is not a user.
describe('isLocalAnalyticsOrigin', () => {
  const at = (protocol, hostname, bridge = false) =>
    isLocalAnalyticsOrigin({ protocol, hostname }, bridge);

  test('a browser dev server is local, on every port and every loopback spelling', () => {
    expect(at('http:', 'localhost')).toBe(true);
    expect(at('http:', '127.0.0.1')).toBe(true);
    expect(at('http:', '0.0.0.0')).toBe(true);
    expect(at('http:', '[::1]')).toBe(true);
    expect(at('https:', 'localhost')).toBe(true); // serve -s build over TLS
    expect(at('http:', 'Someones-MacBook.local')).toBe(true);
  });

  test('production and the native shells are not', () => {
    expect(at('https:', 'www.flockcorp.com')).toBe(false);
    expect(at('https:', 'flock-app-w65m.vercel.app')).toBe(false);
    // iOS: capacitor://localhost. The protocol is the whole signal.
    expect(at('capacitor:', 'localhost')).toBe(false);
    // Android: https://localhost, identical to a dev server but for the bridge.
    expect(at('https:', 'localhost', true)).toBe(false);
    expect(at('http:', 'localhost', true)).toBe(false);
  });

  test('a hostname that merely contains localhost is production', () => {
    expect(at('https:', 'localhost.flockcorp.com')).toBe(false);
    expect(at('https:', 'notlocalhost')).toBe(false);
  });

  test('a missing or hostile location never throws and never blocks reporting', () => {
    expect(isLocalAnalyticsOrigin(null, false)).toBe(false);
    expect(isLocalAnalyticsOrigin({}, false)).toBe(false);
    expect(isLocalAnalyticsOrigin({ protocol: 'http:', get hostname() { throw new Error('x'); } }, false)).toBe(false);
  });

  test('init is gated on it, and the local build can still opt back in', () => {
    const index = readSrc('index.js');
    expect(index).toMatch(/const analyticsEnabled = [\s\S]*?isLocalAnalyticsOrigin\(window\.location, !!window\.Capacitor\)/);
    expect(index).toMatch(/REACT_APP_POSTHOG_ALLOW_LOCAL === 'true'/);
    expect(index).toMatch(/export function startAnalytics\(\) \{/);
    expect(index).toMatch(/if \(!analyticsEnabled \|\| !hasAnalyticsConsent\(\)\) return;/);
    expect(index).toMatch(/import\('posthog-js'\)\.then\(\(\{ default: posthog \}\) => \{\s*\n\s*if \(!stillWanted\(\)\) return null;[^}]*posthog\.init\(/);
    // And nothing may start it back up at module scope without the check.
    expect(index).not.toMatch(/if \(analyticsEnabled\) \{\s*\n\s*import\('posthog-js'\)/);
  });
});

// api.js's sendMessage and sendDM are the HTTP FALLBACK.
describe('App.js reports a message on the socket path, not only on the fallback', () => {
  const codeOnly = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');

  let app;
  beforeAll(() => {
    app = codeOnly(readSrc('App.js'));
  });

  test('the scan is reading the real send paths, so its silence would mean something', () => {
    // Trap 4: an empty result is indistinguishable from a broken scanner.
    expect(app.match(/if \(sentOverSocket\) \{/g)).toHaveLength(1);
    expect(app.match(/if \(dmSentOverSocket\) \{/g)).toHaveLength(1);
    // And the comment stripper did not eat the file.
    expect(app.length).toBeGreaterThan(400000);
  });

  test('each socket branch opens with its tracker, exactly once', () => {
    expect(app).toMatch(/if \(sentOverSocket\) \{\s*trackFlockMessageSent\(/);
    expect(app).toMatch(/if \(dmSentOverSocket\) \{\s*trackDmSent\(/);

    // Once each. Two calls on one send is a double count, which is worse than
    // the undercount this replaced, because it looks plausible.
    expect(app.match(/trackFlockMessageSent\(/g)).toHaveLength(1);
    expect(app.match(/trackDmSent\(/g)).toHaveLength(1);
  });

  test('the guest page reports its own funnel through api.js and never the SDK', () => {
    const guest = codeOnly(readSrc('website', 'GuestInvite.js'));
    expect(guest).not.toMatch(/^import .*services\/api/m);
    expect(guest).toMatch(/import\('\.\.\/services\/api'\)/);
    for (const call of ['trackGuestRsvp', 'trackGuestVenueVote', 'trackInviteHandoffStarted']) {
      expect({ call, called: guest.includes(`api.${call}(`) }).toEqual({ call, called: true });
    }
  });
});
