/**
 * The browser gets the same second chance the phone has: a precise request
 * that times out (code 3) or comes back unavailable (code 2) is asked once
 * more at low accuracy before the caller hears a failure. A refusal (code 1)
 * goes straight through, and a coarse request is never retried.
 */
describe('web geolocation: one coarse retry after a precise failure', () => {
  let getCurrentPosition;
  let COARSE_RETRY;
  let calls;
  let answers;

  beforeEach(() => {
    jest.resetModules();
    delete window.Capacitor;
    calls = [];
    answers = [];
    Object.defineProperty(global.navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (ok, bad, opts) => {
          calls.push(opts);
          const next = answers.shift();
          if (next && next.coords) ok(next);
          else bad(next);
        },
      },
    });
    // eslint-disable-next-line global-require
    ({ getCurrentPosition, COARSE_RETRY } = require('../services/geolocation'));
  });

  test('a precise timeout is followed by a coarse attempt whose fix is delivered', () => {
    answers = [{ code: 3, message: 'Timeout expired' }, { coords: { latitude: 40.6, longitude: -75.3 } }];
    const onSuccess = jest.fn();
    const onError = jest.fn();
    getCurrentPosition(onSuccess, onError, { enableHighAccuracy: true, timeout: 10000 });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe(COARSE_RETRY);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  test('an unavailable fix is retried too, and a second failure reaches the caller once', () => {
    answers = [{ code: 2, message: 'unavailable' }, { code: 3, message: 'Timeout expired' }];
    const onSuccess = jest.fn();
    const onError = jest.fn();
    getCurrentPosition(onSuccess, onError, { enableHighAccuracy: true, timeout: 10000 });
    expect(calls).toHaveLength(2);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].code).toBe(3);
  });

  test('a refusal is not retried', () => {
    answers = [{ code: 1, message: 'denied' }];
    const onError = jest.fn();
    getCurrentPosition(jest.fn(), onError, { enableHighAccuracy: true, timeout: 10000 });
    expect(calls).toHaveLength(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  test('a coarse request that fails is not asked again', () => {
    answers = [{ code: 3, message: 'Timeout expired' }];
    const onError = jest.fn();
    getCurrentPosition(jest.fn(), onError, { enableHighAccuracy: false, timeout: 10000 });
    expect(calls).toHaveLength(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
