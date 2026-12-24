// On a device this goes through the Capacitor plugin, so the person is asked once.

const isNative = () => {
  try {
    return typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;
  } catch {
    return false;
  }
};

// Loaded once, and only on a device.
let loading = null;
function load() {
  if (!loading) {
    loading = import('@capacitor/geolocation')
      .then((mod) => (mod && mod.Geolocation ? mod : null))
      .catch(() => null);
  }
  return loading;
}

const PERMISSION_DENIED = 1;
const POSITION_UNAVAILABLE = 2;
const TIMEOUT = 3;

export const COARSE_RETRY = Object.freeze({ enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });

// How long checkPermissions gets before the bridge is judged silent.
export const PROBE_WINDOW = 3000;
// Longer, because the permission sheet is up. The plugin's own `timeout` starts after the grant.
export const PROMPT_WINDOW = 120000;

// Cleared the moment the plugin answers anything: a slow bridge is not a dead one.
let bridgeSilent = false;

let probeFlight = null;
let probeSeq = 0;

function probe() {
  if (probeFlight) return probeFlight;
  const mine = ++probeSeq;
  const current = () => mine === probeSeq;
  probeFlight = new Promise((resolve) => {
    let done = false;
    const answer = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    const timer = setTimeout(() => {
      if (current()) bridgeSilent = true;
      answer({ state: 'silent' });
    }, PROBE_WINDOW);
    load().then((mod) => {
      const Geolocation = mod && mod.Geolocation;
      if (!Geolocation) {
        clearTimeout(timer);
        answer({ state: 'no-plugin' });
        return;
      }
      if (typeof Geolocation.checkPermissions !== 'function') {
        clearTimeout(timer);
        answer({ state: 'unprobed' });
        return;
      }
      // A late answer counts too.
      const heard = () => { clearTimeout(timer); if (current()) bridgeSilent = false; };
      try {
        Geolocation.checkPermissions().then((res) => {
          heard();
          const status = res && res.location;
          answer({ state: status === 'granted' || status === 'denied' ? status : 'prompt' });
        }, (err) => {
          heard();
          answer({ state: 'error', pluginErr: err });
        });
      } catch (err) {
        heard();
        answer({ state: 'error', pluginErr: err });
      }
    });
  });
  const release = () => { if (probeFlight === flight) probeFlight = null; };
  const flight = probeFlight;
  flight.then(release, release);
  return flight;
}

function clockFor(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const webCode = (err) => (
  err && [PERMISSION_DENIED, POSITION_UNAVAILABLE, TIMEOUT].includes(err.code)
    ? err.code
    : POSITION_UNAVAILABLE
);

// WebKit's own API, which does not use the Capacitor bridge.
function webOnDevice(onSuccess, onError, options, reason) {
  const geo = typeof navigator !== 'undefined' ? navigator.geolocation : null;
  if (!geo) {
    fail(onError, POSITION_UNAVAILABLE, 'Location is not available on this device.', reason);
    return;
  }
  let done = false;
  let timer = null;
  const once = (fn) => (...args) => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    fn(...args);
  };
  const succeed = once((position) => { if (typeof onSuccess === 'function') onSuccess(position); });
  const failWeb = once((code, message) => fail(onError, code, message, 'webkit/' + reason));
  const ms = clockFor(options && options.timeout);
  if (ms !== null) timer = setTimeout(() => failWeb(TIMEOUT, 'Timed out getting your location.'), ms);
  try {
    geo.getCurrentPosition(
      succeed,
      (err) => failWeb(webCode(err), (err && err.message) || 'Could not get a location.'),
      options,
    );
  } catch (err) {
    failWeb(POSITION_UNAVAILABLE, (err && err.message) || 'Could not get a location.');
  }
}

// A precise fix often times out on a desktop, so it asks once more, coarsely.
function webWithCoarseRetry(onSuccess, onError, options) {
  const geo = navigator.geolocation;
  const wantsPrecise = !!(options && options.enableHighAccuracy);
  geo.getCurrentPosition(onSuccess, (err) => {
    const code = err && err.code;
    if (wantsPrecise && (code === TIMEOUT || code === POSITION_UNAVAILABLE)) {
      try {
        geo.getCurrentPosition(onSuccess, onError, COARSE_RETRY);
      } catch (retryErr) {
        if (typeof onError === 'function') onError(err);
      }
      return;
    }
    if (typeof onError === 'function') onError(err);
  }, options);
}

// A programming mistake lands on "unavailable", never on "you refused".
const CODE_BY_PLUGIN_CODE = {
  'OS-PLUG-GLOC-0002': POSITION_UNAVAILABLE,
  'OS-PLUG-GLOC-0003': PERMISSION_DENIED,
  'OS-PLUG-GLOC-0004': POSITION_UNAVAILABLE,
  'OS-PLUG-GLOC-0005': POSITION_UNAVAILABLE,
  'OS-PLUG-GLOC-0006': POSITION_UNAVAILABLE,
  'OS-PLUG-GLOC-0007': PERMISSION_DENIED,
  'OS-PLUG-GLOC-0008': PERMISSION_DENIED,
  'OS-PLUG-GLOC-0010': TIMEOUT,
};

function codeFor(err) {
  const mapped = CODE_BY_PLUGIN_CODE[err?.code];
  if (mapped) return mapped;
  // For a bridge without the iOS code strings.
  const text = String(err?.message || '');
  if (/denied|restricted|not enabled|disabled/i.test(text)) return PERMISSION_DENIED;
  if (/time ?out|in time/i.test(text)) return TIMEOUT;
  return POSITION_UNAVAILABLE;
}

// A GeolocationPositionError in every way the app reads one.
function toPositionError(code, message, detail, retried) {
  return {
    code,
    message,
    detail: detail || '',
    retried: !!retried,
    PERMISSION_DENIED,
    POSITION_UNAVAILABLE,
    TIMEOUT,
  };
}

function fail(onError, code, message, detail, retried) {
  if (typeof onError === 'function') onError(toPositionError(code, message, detail, retried));
}

function failFromPlugin(onError, err, retried) {
  const detail = err && err.code != null ? String(err.code) : '';
  fail(onError, codeFor(err), err?.message || 'Could not get a location.', detail, retried);
}

export function geolocationAvailable() {
  if (isNative()) return true;
  return typeof navigator !== 'undefined' && !!navigator.geolocation;
}

// navigator.geolocation.getCurrentPosition, with the native path swapped in.
export function getCurrentPosition(onSuccess, onError, options) {
  if (!isNative()) {
    webWithCoarseRetry(onSuccess, onError, options);
    return;
  }
  // The browser runs its own `timeout`; the bridge has none.
  if (bridgeSilent) {
    webOnDevice(onSuccess, onError, options, 'bridge-silent');
    return;
  }

  let settled = false;
  const finish = (fn) => (...args) => {
    if (settled) return;
    settled = true;
    fn(...args);
  };
  const succeed = finish((position) => { if (typeof onSuccess === 'function') onSuccess(position); });
  const failFinal = finish((code, message, pluginErr, retried, detail) => {
    if (pluginErr) failFromPlugin(onError, pluginErr, retried);
    else fail(onError, code, message, detail || (code === TIMEOUT ? 'client-timer' : 'no-plugin'), retried);
  });

  // One call across the bridge with a clock of its own.
  const attempt = (opts, windowMs, timerDetail, onAttemptFail) => {
    let done = false;
    let timer = null;
    const settle = (code, message, pluginErr, detail) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      onAttemptFail(code, message, pluginErr, detail);
    };
    const ms = clockFor(windowMs);
    timer = ms !== null
      ? setTimeout(() => settle(TIMEOUT, 'Timed out getting your location.', null, timerDetail), ms)
      : null;
    load().then((mod) => {
      const Geolocation = mod && mod.Geolocation;
      if (!Geolocation) {
        settle(POSITION_UNAVAILABLE, 'Location is not available on this device.', null, 'no-plugin');
        return;
      }
      try {
        Geolocation.getCurrentPosition(opts).then(
          (position) => {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            succeed(position);
          },
          (err) => settle(codeFor(err), null, err),
        );
      } catch (err) {
        settle(codeFor(err), null, err);
      }
    });
  };

  const wantsPrecise = !!(options && options.enableHighAccuracy);
  const firstAttemptFailed = (code, message, pluginErr, detail) => {
    // A sheet nobody answered: asking again would only queue behind it.
    const retryable = wantsPrecise && detail !== 'prompt-timer'
      && (code === TIMEOUT || code === POSITION_UNAVAILABLE);
    if (retryable) {
      attempt(COARSE_RETRY, COARSE_RETRY.timeout, 'client-timer',
        (code2, message2, pluginErr2, detail2) => failFinal(code2, message2, pluginErr2, true, detail2));
      return;
    }
    failFinal(code, message, pluginErr, false, detail);
  };

  probe().then((answer) => {
    switch (answer.state) {
      case 'silent':
        webOnDevice(onSuccess, onError, options, 'bridge-silent');
        return;
      case 'no-plugin':
        webOnDevice(onSuccess, onError, options, 'no-plugin');
        return;
      case 'denied':
        // The plugin's own words for it.
        failFinal(PERMISSION_DENIED, 'Location permission was denied.', null, false, 'probe-denied');
        return;
      case 'error':
        // Usually Location Services off device-wide (0007).
        failFinal(codeFor(answer.pluginErr), null, answer.pluginErr, false);
        return;
      case 'prompt':
        attempt(options, PROMPT_WINDOW, 'prompt-timer', firstAttemptFailed);
        return;
      default:
        attempt(options, options && options.timeout, 'client-timer', firstAttemptFailed);
    }
  });
}

// navigator.geolocation.watchPosition, with the native path swapped in.
export function watchPosition(onSuccess, onError, options) {
  if (!isNative()) {
    return navigator.geolocation.watchPosition(onSuccess, onError, options);
  }
  const handle = { id: null, webId: null, cancelled: false };
  // The web id rides on the handle so clearWatch can stop it.
  const watchViaWeb = () => {
    if (handle.cancelled) return;
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      handle.webId = navigator.geolocation.watchPosition(onSuccess, onError, options);
    } else {
      fail(onError, POSITION_UNAVAILABLE, 'Location is not available on this device.', 'no-plugin');
    }
  };
  if (bridgeSilent) {
    watchViaWeb();
    return handle;
  }
  probe().then((answer) => {
    if (handle.cancelled) return;
    if (answer.state === 'silent' || answer.state === 'no-plugin') { watchViaWeb(); return; }
    if (answer.state === 'denied') {
      fail(onError, PERMISSION_DENIED, 'Location permission was denied.', 'probe-denied');
      return;
    }
    if (answer.state === 'error') { failFromPlugin(onError, answer.pluginErr); return; }
    load().then((mod) => {
      const Geolocation = mod && mod.Geolocation;
      if (handle.cancelled) return;
      if (!Geolocation) { watchViaWeb(); return; }
      Geolocation.watchPosition(options || {}, (position, err) => {
        if (handle.cancelled) return;
        if (err) { failFromPlugin(onError, err); return; }
        if (position && typeof onSuccess === 'function') onSuccess(position);
      }).then((id) => {
        handle.id = id;
        if (handle.cancelled) stopNativeWatch(handle);
      }, (err) => {
        // A watch cleared meanwhile has no caller left to tell.
        if (handle.cancelled) return;
        failFromPlugin(onError, err);
      });
    });
  });
  return handle;
}

function stopNativeWatch(handle) {
  const id = handle.id;
  if (id === null || id === undefined) return;
  handle.id = null;
  load().then((mod) => {
    const Geolocation = mod && mod.Geolocation;
    if (Geolocation) Geolocation.clearWatch({ id }).catch(() => {});
  });
}

// Takes whatever watchPosition returned: a number on the web, a handle on a device.
export function clearWatch(watchId) {
  if (watchId === null || watchId === undefined) return;
  if (typeof watchId === 'number') {
    navigator.geolocation.clearWatch(watchId);
    return;
  }
  watchId.cancelled = true;
  if (typeof watchId.webId === 'number') {
    navigator.geolocation.clearWatch(watchId.webId);
    watchId.webId = null;
  }
  stopNativeWatch(watchId);
}
