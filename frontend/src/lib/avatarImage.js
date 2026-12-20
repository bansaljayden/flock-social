/** The profile photo, sized so the people in your plans can see it. */

export const AVATAR_EDGE = 160;
export const AVATAR_LIST_CEILING = 12000;
export const AVATAR_TARGET_CHARS = 11000;
// A softer face that everyone can see beats a sharp one nobody but its owner can.
export const AVATAR_QUALITIES = [0.8, 0.7, 0.6, 0.5];

// First quality that fits wins.
export function encodeAvatar(canvas) {
  if (!canvas || typeof canvas.toDataURL !== 'function') return null;
  let out = null;
  for (const q of AVATAR_QUALITIES) {
    let next;
    try { next = canvas.toDataURL('image/jpeg', q); } catch { return out; }
    if (typeof next !== 'string' || !next.startsWith('data:image/')) return out;
    out = next;
    if (out.length <= AVATAR_TARGET_CHARS) break;
  }
  return out;
}

// The upload route is multipart (routes/users.js reads a file part), so the encoded
// string goes back to bytes for the form.
export function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]+);base64,(.*)$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
  if (!m) return null;
  let bin;
  try { bin = atob(m[2]); } catch { return null; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}

// Which over-ceiling avatar this account's server has already refused a smaller copy of,
// as `<userId>:<length>`.
export const AVATAR_REFIT_MARKER_KEY = 'flock_avatar_refit';

// Whether the crop sheet can be opened on a picture that is already set.
export const canRecrop = (url) => typeof url === 'string' && url.startsWith('data:image/');

// An uploaded avatar the list reads will hide.
export function needsAvatarRefit(url) {
  return typeof url === 'string' && url.startsWith('data:image/') && url.length > AVATAR_LIST_CEILING;
}

// The centred square of a picture, which is what every avatar slot shows (they are all
// circles with objectFit: cover).
export function centreSquare(width, height) {
  const size = Math.min(width, height);
  return { sx: (width - size) / 2, sy: (height - size) / 2, size };
}

// Redraw an avatar that is already stored, for the one-time refit of pictures uploaded
// before the crop sheet sized for the ceiling.
export function refitAvatar(dataUrl) {
  return new Promise((resolve) => {
    try {
      if (!needsAvatarRefit(dataUrl)) { resolve(null); return; }
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth;
          const h = img.naturalHeight;
          if (!w || !h) { resolve(null); return; }
          const { sx, sy, size } = centreSquare(w, h);
          const canvas = document.createElement('canvas');
          canvas.width = AVATAR_EDGE;
          canvas.height = AVATAR_EDGE;
          const ctx = canvas.getContext('2d');
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, sx, sy, size, size, 0, 0, AVATAR_EDGE, AVATAR_EDGE);
          const out = encodeAvatar(canvas);
          // Only worth an upload (and the screening it pays for) if it is
          // actually smaller than what is stored.
          resolve(out && out.length < dataUrl.length ? out : null);
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    } catch { resolve(null); }
  });
}

const GOOGLE_PHOTO_LINK = /^https?:\/\/([a-z0-9-]+\.)*googleusercontent\.com([/:?#]|$)/i;

export const isGooglePhotoLink = (value) => typeof value === 'string' && GOOGLE_PHOTO_LINK.test(value);

// Avatars travel as profile_image_url, image_url, avatarUrl, and in live events
// sender_image and image; the key decides.
const AVATAR_KEY = /(image|avatar|photo)(_?url)?$/i;
const isAvatarKey = (key) => typeof key === 'string' && AVATAR_KEY.test(key);

// For JSON.parse: a Google photo link in an avatar field becomes null.
export const withoutGooglePhotoLinks = (key, value) => (isAvatarKey(key) && isGooglePhotoLink(value) ? null : value);

// The same for something already parsed (a socket event), in place.
export function dropGooglePhotoLinks(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return;
  try {
    for (const key of Object.keys(value)) {
      const v = value[key];
      if (isAvatarKey(key) && isGooglePhotoLink(v)) value[key] = null;
      else if (v && typeof v === 'object') dropGooglePhotoLinks(v, depth + 1);
    }
  } catch {
    // A frozen payload is left as it came.
  }
}
