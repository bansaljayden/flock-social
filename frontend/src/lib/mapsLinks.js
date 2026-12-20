// Where a place opens in a maps app.

const MAX_LABEL = 120;
const MAX_ADDRESS = 240;

// One half of a UTF-16 surrogate pair, without the other half.
function loneSurrogate(c) {
  const unit = c.charCodeAt(0);
  return c.length === 1 && unit >= 0xd800 && unit <= 0xdfff;
}

// Cut by code point, not by UTF-16 unit.
function clean(text, max) {
  if (typeof text !== 'string') return '';
  const whole = Array.from(text).filter((c) => !loneSurrogate(c)).join('');
  return Array.from(whole.replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}

// A usable latitude and longitude, or null.
export function coordinates(lat, lng) {
  if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return null;
  const la = Number(lat);
  const lo = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
  if (la === 0 && lo === 0) return null;
  return { lat: la, lng: lo };
}

// The Apple Maps link for a place, or null when nothing locates it.
export function appleMapsUrl({ name, address, lat, lng } = {}) {
  const label = clean(name, MAX_LABEL);
  const where = clean(address, MAX_ADDRESS);
  const at = coordinates(lat, lng);
  const params = [];
  if (at) {
    params.push(`ll=${at.lat},${at.lng}`);
    params.push(`q=${encodeURIComponent(label || where || 'Location')}`);
  } else if (label) {
    // Not `address` with `q`: Apple Maps shows that as the bare address card and titles
    // it with the street address, not the name.
    params.push(`q=${encodeURIComponent(where ? `${label}, ${where}` : label)}`);
  } else if (where) {
    params.push(`address=${encodeURIComponent(where)}`);
  } else {
    return null;
  }
  return `https://maps.apple.com/?${params.join('&')}`;
}

function userAgent() {
  return typeof navigator !== 'undefined' && navigator ? String(navigator.userAgent || '') : '';
}

// iPhone, iPad and Mac, which all have Apple Maps.
export function onAppleDevice(ua = userAgent(), protocol = typeof window !== 'undefined' && window.location ? window.location.protocol : '') {
  return protocol === 'capacitor:' || /iPhone|iPad|iPod|Macintosh/i.test(ua);
}

// Apple Maps has no Android app, and its web version does not run in
// Android browsers, so an Android phone is offered Google Maps only.
export function onAndroid(ua = userAgent()) {
  return /Android/i.test(ua);
}

// The caller's Google link as https, or null.
function httpsLink(url) {
  if (typeof url !== 'string') return null;
  const link = url.trim();
  if (/^https:\/\//i.test(link)) return link;
  if (/^http:\/\//i.test(link)) return `https://${link.slice('http://'.length)}`;
  return null;
}

// The maps apps to offer for one place, in order. `googleUrl` is the caller's
// Google Maps link. Each choice carries an https link or is left out.
export function mapsChoices({ place, googleUrl } = {}, { apple = onAppleDevice(), android = onAndroid() } = {}) {
  const choices = [];
  const appleUrl = android ? null : appleMapsUrl(place || {});
  const google = httpsLink(googleUrl);
  if (appleUrl) choices.push({ app: 'apple', label: 'Apple Maps', url: appleUrl });
  if (google) choices.push({ app: 'google', label: 'Google Maps', url: google });
  if (!apple) choices.reverse();
  return choices;
}
