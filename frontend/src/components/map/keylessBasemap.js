// A release built without a MapTiler key requests no basemap at all: the app's map shows
// its could-not-load panel and the landing demo shows its list of venues.

export const CARTO_POSITRON = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';
export const CARTO_DARK_MATTER = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

// The rule, apart from the build it runs in, so a test can ask it about a
// release without being one.
export function keylessBasemapAllowedFor(nodeEnv, optIn) {
  return nodeEnv !== 'production' || optIn === 'carto';
}

// This build's answer. The same expression as the rule above, written inline
// so the build can fold it to a constant.
export const KEYLESS_BASEMAP_ALLOWED = process.env.NODE_ENV !== 'production'
  || process.env.REACT_APP_KEYLESS_BASEMAP === 'carto';

// CARTO's style for the theme, or null in a build that may not draw it.
export function keylessBasemapStyle(dark) {
  if (process.env.NODE_ENV === 'production' && process.env.REACT_APP_KEYLESS_BASEMAP !== 'carto') return null;
  return dark ? CARTO_DARK_MATTER : CARTO_POSITRON;
}
