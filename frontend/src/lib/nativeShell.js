// index.js asks it once at boot to decide whether "/" is the marketing site or the app.
export function detectNativeShell(win = typeof window === 'undefined' ? undefined : window) {
  if (!win) return false;
  try {
    if (win.location && win.location.protocol === 'capacitor:') return true;
    const cap = win.Capacitor;
    if (!cap) return false;
    if (typeof cap.isNativePlatform === 'function') return cap.isNativePlatform() === true;
    if (typeof cap.getPlatform === 'function') return cap.getPlatform() !== 'web';
    return true;
  } catch {
    return typeof win.Capacitor !== 'undefined';
  }
}

// index.js imports this module, so it is evaluated once before anything renders, with the
// bridge injected and nothing redefined yet.
const BOOTED_NATIVE = detectNativeShell();

export function isNativeShell() {
  return BOOTED_NATIVE || detectNativeShell();
}

// The iPhone app relies on the App Store's 13+ age rating instead, and the website keeps
// its neutral age screen.
const IOS_APP_PROTOCOLS = ['capacitor:', 'ionic:'];

export function isIOSAppShell(win = typeof window === 'undefined' ? undefined : window) {
  if (!win) return false;
  try {
    if (win.location && IOS_APP_PROTOCOLS.includes(win.location.protocol)) return true;
    const cap = win.Capacitor;
    if (!cap || typeof cap.getPlatform !== 'function') return false;
    if (typeof cap.isNativePlatform === 'function' && cap.isNativePlatform() !== true) return false;
    return cap.getPlatform() === 'ios';
  } catch {
    return false;
  }
}

export function asksForAge(win) {
  return !isIOSAppShell(win);
}
