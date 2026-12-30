// The app whose built-in browser this page is open in, or ''. Google refuses to sign anybody in
// from one (its 403 disallowed_useragent page), so the button says so instead.
const APPS = [
  [/Snapchat\//, 'Snapchat'],
  [/Instagram /, 'Instagram'],
  [/musical_ly|BytedanceWebview|TikTok/i, 'TikTok'],
  [/MessengerForiOS|Orca-Android|MESSENGER/, 'Messenger'],
  [/FBAN\/|FBAV\//, 'Facebook'],
  [/LinkedInApp/, 'LinkedIn'],
  // Android marks the built-in browser of every app this way, and most do not add their name.
  [/; wv\)/, "another app's browser"],
];

export function inAppBrowser(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const found = APPS.find(([mark]) => mark.test(String(ua || '')));
  return found ? found[1] : '';
}
