// Google's credit for one places photo, in the shape the app draws it.

const MAX_NAME_CHARS = 80;
const MAX_URL_CHARS = 2048;

// C0 and C1 controls, zero-width and bidi overrides and isolates. A name that
// carries any of them can reverse or hide the text drawn after it.
const INVISIBLE_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const s = value.replace(INVISIBLE_RE, '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length > MAX_NAME_CHARS ? `${s.slice(0, MAX_NAME_CHARS - 1).trimEnd()}\u2026` : s;
}

function isGoogleHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'google.com' || h.endsWith('.google.com') || h === 'goo.gl' || h.endsWith('.goo.gl');
}

function googleHttpsUrl(value) {
  if (typeof value !== 'string') return null;
  let s = value.trim();
  if (!s || s.length > MAX_URL_CHARS) return null;
  if (s.startsWith('//')) s = `https:${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  if (!isGoogleHost(u.hostname)) return null;
  return u.toString();
}

// One Places (New) Photo object in, one credit (or null) out.
function photoCredit(photo) {
  if (!photo || typeof photo !== 'object') return null;
  const authors = Array.isArray(photo.authorAttributions) ? photo.authorAttributions : [];
  const author = authors.find((a) => a && typeof a === 'object' && cleanName(a.displayName)) || null;
  const name = author ? cleanName(author.displayName) : null;
  const uri = author ? googleHttpsUrl(author.uri) : null;
  const mapsUri = googleHttpsUrl(photo.googleMapsUri);
  if (!name && !mapsUri) return null;
  return { name, uri: name ? uri : null, maps_uri: mapsUri };
}

module.exports = { photoCredit, cleanName, googleHttpsUrl, MAX_NAME_CHARS };
