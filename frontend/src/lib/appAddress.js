import { isNativeShell } from './nativeShell';

// A session that began on the sign-up page. '/' is the marketing site on the web, so the app's
// own path is what a reload or a copied link needs.
export function leaveSignupAddress(win = typeof window === 'undefined' ? undefined : window) {
  try {
    if (!win || !win.location || !/^\/signup\/*$/i.test(win.location.pathname || '')) return;
    if (!win.history || typeof win.history.replaceState !== 'function') return;
    const path = isNativeShell() ? '/' : '/app';
    win.history.replaceState(win.history.state, '', `${path}${win.location.search || ''}${win.location.hash || ''}`);
  } catch { /* the session still starts */ }
}
