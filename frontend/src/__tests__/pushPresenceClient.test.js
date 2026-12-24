const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'services');
const socketSrc = fs.readFileSync(path.join(SRC, 'socket.js'), 'utf8');
const firebaseSrc = fs.readFileSync(path.join(SRC, 'firebase.js'), 'utf8');
describe('a hidden client gives its socket up', () => {
  test('a backgrounded native app releases immediately, a hidden tab after a grace', () => {
    expect(socketSrc).toMatch(/if \(isNativeShell\(\)\) \{\s*releaseWhileHidden\(\);/);
    const grace = socketSrc.match(/const HIDDEN_GRACE_MS = (\d+);/);
    expect(grace).toBeTruthy();
    // Longer than an alt-tab, and far shorter than the indefinite silence it
    // replaces. If this ever grows past a minute it stops being a fix.
    expect(Number(grace[1])).toBeGreaterThanOrEqual(5000);
    expect(Number(grace[1])).toBeLessThanOrEqual(60000);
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

  test('a token that arrives or rotates mid-session reaches the server', () => {
    // The handshake is fixed at connect time, so the connection has to be
    // rebuilt or it keeps claiming a device it is no longer.
    const setter = socketSrc.slice(
      socketSrc.indexOf('export function setDevicePushToken'),
      socketSrc.indexOf('SUBSCRIPTION REGISTRY')
    );
    expect(setter).toMatch(/connectSocket\(\)/);
    expect(setter).toMatch(/if \(next === devicePushToken\) return;/);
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
});
