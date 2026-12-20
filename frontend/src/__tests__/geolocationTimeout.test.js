/** The native path must answer. */

const NATIVE = {
  isNativePlatform: () => true,
};

// `mock`-prefixed so jest's module factory is allowed to close over it.
let mockPluginBehaviour = () => new Promise(() => {});
// The probe every request starts with. Granted here; the bridge-probe suite
// covers the other answers and the silence.
let mockProbe = () => Promise.resolve({ location: 'granted', coarseLocation: 'granted' });
jest.mock('@capacitor/geolocation', () => ({
  Geolocation: {
    checkPermissions: (...args) => mockProbe(...args),
    getCurrentPosition: (...args) => mockPluginBehaviour(...args),
  },
}));

/* The plugin arrives through a dynamic import, so every answer is at least three
   microtask turns behind the call. */
const flush = async () => {
  for (let i = 0; i < 25; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
};

describe('getCurrentPosition on a device', () => {
  let getCurrentPosition;

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    window.Capacitor = NATIVE;
    // eslint-disable-next-line global-require
    ({ getCurrentPosition } = require('../services/geolocation'));
  });

  afterEach(() => {
    jest.useRealTimers();
    delete window.Capacitor;
  });

  test('a request that never answers fails with TIMEOUT, not silence', async () => {
    mockPluginBehaviour = () => new Promise(() => {});
    const onSuccess = jest.fn();
    const onError = jest.fn();

    getCurrentPosition(onSuccess, onError, { timeout: 10000 });
    await flush();
    expect(onError).not.toHaveBeenCalled();

    jest.advanceTimersByTime(10000);

    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].code).toBe(3);
  });

  test('a fix that arrives late does not overwrite the failure already reported', async () => {
    let resolvePlugin;
    mockPluginBehaviour = () => new Promise((resolve) => { resolvePlugin = resolve; });
    const onSuccess = jest.fn();
    const onError = jest.fn();

    getCurrentPosition(onSuccess, onError, { timeout: 10000 });
    await flush();
    jest.advanceTimersByTime(10000);
    expect(onError).toHaveBeenCalledTimes(1);

    resolvePlugin({ coords: { latitude: 39.9526, longitude: -75.1652 } });
    await flush();

    // The caller has already been told the request failed and has already acted on it.
    expect(onSuccess).not.toHaveBeenCalled();
  });

  test('a fix inside the window is delivered and cancels the timer', async () => {
    mockPluginBehaviour = () => Promise.resolve({ coords: { latitude: 1, longitude: 2 } });
    const onSuccess = jest.fn();
    const onError = jest.fn();

    getCurrentPosition(onSuccess, onError, { timeout: 10000 });
    await flush();

    expect(onSuccess).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(30000);
    expect(onError).not.toHaveBeenCalled();
  });

  test('no timeout asked for is no timeout imposed', async () => {
    mockPluginBehaviour = () => new Promise(() => {});
    const onSuccess = jest.fn();
    const onError = jest.fn();

    getCurrentPosition(onSuccess, onError, { enableHighAccuracy: true });
    await flush();
    jest.advanceTimersByTime(600000);

    // The web API waits forever with the option absent, and a caller that wants
    // to wait keeps that by passing nothing.
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
