// The first script of /app and /signup, run before anything is painted. With no session on this
// device the address is about to open a sign-in screen, and what that screen shows first is in the
// page already (OPENINGS in scripts/build-cloudflare.js). With one, nothing is drawn until the app is.
(function () {
  var me = document.currentScript;
  try {
    if (window.localStorage.getItem('flockToken')) return;
  } catch (err) { /* no storage, so no session */ }
  var asked = new URLSearchParams(window.location.search);
  var venue = window.location.pathname !== '/signup' && asked.get('venue') === 'true';
  var screen = venue ? (asked.get('setup') === '1' ? 'setup' : 'venue') : (window.location.pathname === '/signup' ? 'signup' : 'login');
  document.documentElement.setAttribute('data-opening', screen);
  // The venue screens are a file of their own, which the app would only ask for once it runs.
  var file = venue && me && me.getAttribute('data-venue');
  if (!file) return;
  var hint = document.createElement('link');
  hint.setAttribute('rel', 'preload');
  hint.setAttribute('as', 'script');
  hint.setAttribute('href', file);
  hint.setAttribute('fetchpriority', 'low');
  document.head.appendChild(hint);
})();
