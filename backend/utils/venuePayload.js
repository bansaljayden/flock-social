// Clients send venue objects with messages (venue cards), flock create/edit, and DM pins.

const { moderateText, moderateVenueText } = require('./moderation');

// Our own photo proxy is the only photo source that renders.
function safeVenuePhotoUrl(url) {
  if (typeof url !== 'string') return null;
  const i = url.indexOf('/api/venues/photo?');
  if (i === -1) return null;
  const u = url.slice(i).trim();
  if (/^\/api\/venues\/photo\?[A-Za-z0-9=&%._~-]+$/.test(u) && u.length <= 1024) return u;
  return null;
}

// The result of this file goes into `venue_data JSONB`, and jsonb is stricter
// about text than a text column is: a NUL byte is `22P05 unsupported Unicode
// escape sequence` and an unpaired surrogate is `invalid unicode surrogate
// pair`, both of which surface as a 500 on sending a message rather than as a
// bad venue card. Control characters are removed before the length clamp, and
// a surrogate left dangling BY that clamp is dropped after it — slicing at a
// fixed character count cuts emoji in half, and a venue name ending in one at
// exactly the limit is ordinary input, not an attack.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const DANGLING_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

const str = (v, max) => {
  if (typeof v !== 'string') return null;
  const cleaned = v.replace(CONTROL_CHARS, '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, max).replace(DANGLING_SURROGATE, '') || null;
};

const inRange = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : null);

// Clients send four fields for two facts.
const PRICE_STRING = /^\$+$/;
function priceLevelOf(raw) {
  if (Number.isInteger(raw.price_level) && raw.price_level >= 0 && raw.price_level <= 4) {
    return raw.price_level;
  }
  if (typeof raw.price === 'string') {
    const p = raw.price.trim();
    if (PRICE_STRING.test(p) && p.length <= 4) return p.length;
  }
  return null;
}

// Returns { ok: true, data } with only known, clamped fields (data may be
// null if nothing usable), or { ok: false } when text fails moderation.
function sanitizeVenueData(raw) {
  if (raw == null) return { ok: true, data: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: true, data: null };

  const name = str(raw.name, 256);
  const addr = str(raw.addr, 512) || str(raw.address, 512) || str(raw.formatted_address, 512) || str(raw.vicinity, 512);
  // `category` joins the screened set because it is rendered as the card's subtitle
  // whenever `type` is absent, so it is displayed UGC on the same terms as the name.
  const category = str(raw.category, 64);
  const type = str(raw.type, 64);
  // A card with a place id carries Google's name and address, screened as provider text
  // (utils/moderation.js moderateVenueText); the category is the app's own label.
  const placeIdForScreen = str(raw.place_id, 256);
  for (const text of [name, addr, type]) {
    if (text && !moderateVenueText(text, placeIdForScreen).allowed) return { ok: false };
  }
  if (category && !moderateText(category).allowed) return { ok: false };

  const data = {
    place_id: str(raw.place_id, 256),
    name,
    addr,
    rating: inRange(raw.rating ?? raw.stars, 0, 5),
    user_ratings_total: inRange(raw.user_ratings_total, 0, 1e9),
    // See priceLevelOf: `price` is an input alias, not a second output field.
    price_level: priceLevelOf(raw),
    type,
    category,
    crowd: inRange(raw.crowd, 0, 100),
    photo_url: safeVenuePhotoUrl(raw.photo_url),
    latitude: inRange(raw.latitude ?? raw.lat ?? raw.location?.latitude, -90, 90),
    longitude: inRange(raw.longitude ?? raw.lng ?? raw.location?.longitude, -180, 180),
  };
  return { ok: true, data };
}

module.exports = { sanitizeVenueData, safeVenuePhotoUrl };
