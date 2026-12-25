const fs = require('fs');
const path = require('path');

// A plain function: resetMocks strips the implementation off a jest.fn between tests.
jest.mock('socket.io-client', () => {
  const instances = [];
  const io = (_url, opts) => {
    const instance = { auth: opts.auth, closed: false, on() {}, off() {}, emit() {}, connect() {}, removeAllListeners() {} };
    instance.disconnect = () => { instance.closed = true; };
    instances.push(instance);
    return instance;
  };
  return { io, __instances: instances };
});

const SRC = path.join(__dirname, '..', 'services');
const socketSrc = fs.readFileSync(path.join(SRC, 'socket.js'), 'utf8');
const firebaseSrc = fs.readFileSync(path.join(SRC, 'firebase.js'), 'utf8');
const apiSrc = fs.readFileSync(path.join(SRC, 'api.js'), 'utf8');

describe('a hidden client gives its socket up', () => {
  test('visibilitychange does more than reconnect', () => {
    // The whole listener used to be "if visible, nudge()". The missing half is
    // the expensive one.
    expect(socketSrc).toMatch(/hiddenTimer = setTimeout\(releaseWhileHidden, HIDDEN_GRACE_MS\)/);
    expect(socketSrc).toMatch(/function releaseWhileHidden/);
    expect(socketSrc).toMatch(/socket\.disconnect\(\)/);
  });

  test('a backgrounded native app releases immediately, a hidden tab after a grace', () => {
    expect(socketSrc).toMatch(/if \(isNativeShell\(\)\) \{\s*releaseWhileHidden\(\);/);
    const grace = socketSrc.match(/const HIDDEN_GRACE_MS = (\d+);/);
    expect(grace).toBeTruthy();
    // Longer than an alt-tab, and far shorter than the indefinite silence it
    // replaces. If this ever grows past a minute it stops being a fix.
    expect(Number(grace[1])).toBeGreaterThanOrEqual(5000);
    expect(Number(grace[1])).toBeLessThanOrEqual(60000);
  });

  test('the grace timer re-checks visibility instead of trusting when it was set', () => {
    // Otherwise a tab the user came back to nine seconds in is torn down anyway.
    expect(socketSrc).toMatch(/if \(!force && typeof document !== 'undefined' && document\.visibilityState !== 'hidden'\) return;/);
  });

  test('coming back to the tab is not throttled behind a flapping-connection guard', () => {
    expect(socketSrc).toMatch(/function nudgeNow\(\)/);
    expect(socketSrc).toMatch(/document\.visibilityState === 'visible'\) \{\s*cancelHiddenTimer\(\);\s*nudgeNow\(\);/);
  });

  test('a closing page releases too, since visibilitychange does not always land', () => {
    expect(socketSrc).toMatch(/addEventListener\('pagehide'/);
    expect(socketSrc).toMatch(/releaseWhileHidden\(true\)/);
  });

  test('the room and subscription registries survive a hidden release', () => {
    // clearRooms() belongs to sign-out and account switch.
    const release = socketSrc.slice(
      socketSrc.indexOf('function releaseWhileHidden'),
      socketSrc.indexOf('function nudgeNow')
    );
    expect(release).not.toMatch(/clearRooms/);
    expect(release).not.toMatch(/removeAllListeners/);
    expect(release).not.toMatch(/socketToken = null/);
  });
});

describe('a socket names the device it speaks for', () => {
  test('the handshake carries this device push token when there is one', () => {
    expect(socketSrc).toMatch(/auth: devicePushToken \? \{ token, pushToken: devicePushToken \} : \{ token \}/);
  });

  test('the token is pushed in from firebase.js, not re-read from localStorage', () => {
    expect(socketSrc).toMatch(/export function setDevicePushToken/);
    expect(socketSrc).not.toMatch(/flock_push_token/);
    expect(firebaseSrc).toMatch(/import \{ setDevicePushToken \} from '\.\/socket'/);
    // Every path that changes this device's identity: first registration, a
    // rotated token, and logout clearing it.
    expect(firebaseSrc).toMatch(/function rememberPushToken\(token\) \{[\s\S]*?setDevicePushToken\(token\)/);
    // And a cold start, where registration does not run again.
    expect(firebaseSrc).toMatch(/setDevicePushToken\(knownPushToken\(\)\)/);
  });

  test('a token that arrives or rotates mid-session reaches the server', () => {
    // The handshake is fixed at connect time, so the connection has to be
    // rebuilt or it keeps claiming a device it is no longer.
    const { __instances: made } = require('socket.io-client');
    const { connectSocket, getSocket, setDevicePushToken } = require('../services/socket');
    window.localStorage.setItem('flockToken', 'session-1');
    const first = connectSocket();
    expect(first.auth).toEqual({ token: 'session-1' });

    setDevicePushToken('device-a');
    expect(first.closed).toBe(true);
    expect(made).toHaveLength(2);
    expect(getSocket()).toBe(made[1]);
    expect(made[1].auth).toEqual({ token: 'session-1', pushToken: 'device-a' });

    // The same token again is not a reason to drop the connection.
    setDevicePushToken('device-a');
    expect(made).toHaveLength(2);
    expect(made[1].closed).toBe(false);
  });
});

describe('the device reports the clock quiet hours are decided on', () => {
  test('registration sends an IANA zone', () => {
    expect(firebaseSrc).toMatch(/function deviceTimezone\(\)/);
    expect(firebaseSrc).toMatch(/Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/);
    // Every registration, the phone's and the browser's, carries it.
    const calls = firebaseSrc.match(/\bregisterDeviceToken\([^;]*;/g) || [];
    expect(calls).toHaveLength(2);
    calls.forEach((call) => expect(call).toMatch(/, deviceTimezone\(\)\);$/));
  });

  test('an unresolvable zone is omitted rather than guessed', () => {
    // The backend reads an unknown zone as "deliver now". Holding somebody's
    // messages for six hours on a wrong guess is the worse failure.
    expect(firebaseSrc).toMatch(/return typeof zone === 'string' && zone\.length > 0 && zone\.length <= 64 \? zone : undefined;/);
    expect(apiSrc).toMatch(/if \(timezone\) body\.timezone = timezone;/);
  });
});
