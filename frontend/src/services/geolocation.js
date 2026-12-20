/* App Review's recording shows two prompts back to back. */

const isNative = () => {
  try {
    return typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;
  } catch {
    return false;
  }
};

// The plugin chunk, loaded once and only on a device.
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

// Exported so the test can pin it.
export const COARSE_RETRY = Object.freeze({ enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });

// How long checkPermissions gets to answer before the bridge is judged silent for this
// plugin.
export const PROBE_WINDOW = 3000;
// The clock on an attempt that will raise the system permission sheet. The
// plugin's own timer, the caller's `timeout`, starts after the grant.
export const PROMPT_WINDOW = 120000;

// Set when the plugin failed to answer the probe. Cleared the moment it
// answers anything, even late: a slow bridge is not a dead one.
let bridgeSilent = false;

/* The sequence number is the whole of that rule. */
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
      // A late answer counts too: the plugin spoke, so the bridge is alive.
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

// Anything else is no clock at all.
function clockFor(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const webCode = (err) => (
  err && [PERMISSION_DENIED, POSITION_UNAVAILABLE, TIMEOUT].includes(err.code)
    ? err.code
    : POSITION_UNAVAILABLE
);

/* navigator.geolocation on a device: WebKit's API, which does not use the Capacitor
   bridge. */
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

/* The analytics showed exactly that: code-3 timeouts, mostly on desktop, each one a
   "Could not get your location" with the permission fine. */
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

/* The timeout below is the whole of what this module does about a missing fix. */

/* Bad arguments is a programming mistake with no user-facing meaning, so it lands on
   "unavailable" rather than accusing the user of refusing anything. */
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
  // Android and any future bridge that does not carry the iOS code strings.
  // Message matching is a fallback, never the primary route.
  const text = String(err?.message || '');
  if (/denied|restricted|not enabled|disabled/i.test(text)) return PERMISSION_DENIED;
  if (/time ?out|in time/i.test(text)) return TIMEOUT;
  return POSITION_UNAVAILABLE;
}

/* A GeolocationPositionError in every way the app reads one. */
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

/** Is there any way at all to ask for a position? */
export function geolocationAvailable() {
  if (isNative()) return true;
  return typeof navigator !== 'undefined' && !!navigator.geolocation;
}

/** navigator.geolocation.getCurrentPosition, with the native path swapped in. */
export function getCurrentPosition(onSuccess, onError, options) {
  if (!isNative()) {
    webWithCoarseRetry(onSuccess, onError, options);
    return;
  }
  /* On the web, `timeout` is part of the geolocation API's contract and the browser fires
     the error callback with code 3 when it elapses. */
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
    // A sheet nobody answered is not a fix that failed; asking again would
    // only queue a second request behind the same sheet.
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
        // The same words the plugin would have answered a request with, without
        // spending a request on a question whose answer is already known.
        failFinal(PERMISSION_DENIED, 'Location permission was denied.', null, false, 'probe-denied');
        return;
      case 'error':
        // Location Services off device-wide is the usual one (0007).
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

/** navigator.geolocation.watchPosition, with the native path swapped in. */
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
        // A watch cleared before the plugin answered has no caller left to
        // tell; the rejection is the plugin's, not the person's.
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

/**
 * navigator.geolocation.clearWatch, taking whatever watchPosition returned: a number on
 * the web, one of the handles above on a device.
 */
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
