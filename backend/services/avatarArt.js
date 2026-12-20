'use strict';
// The About page credits them.

const STYLE_PACKAGES = {
  adventurer: '@dicebear/adventurer',
  avataaars: '@dicebear/avataaars',
  bottts: '@dicebear/bottts',
  personas: '@dicebear/personas',
  'pixel-art': '@dicebear/pixel-art',
};
const STYLES = Object.keys(STYLE_PACKAGES);

const SEED_RE = /^[A-Za-z0-9]{1,64}$/;

const AVATAR_PATH = '/api/avatars';

let loading = null;
function loadArt() {
  if (!loading) {
    loading = Promise.all([
      import('@dicebear/core'),
      ...STYLES.map((s) => import(STYLE_PACKAGES[s])),
    ]).then(([core, ...styles]) => ({
      createAvatar: core.createAvatar,
      styles: Object.fromEntries(STYLES.map((s, i) => [s, styles[i]])),
    })).catch((err) => {
      // A failed load is not remembered, so the next request tries again.
      loading = null;
      throw err;
    });
  }
  return loading;
}

function isAvatarStyle(style) {
  return typeof style === 'string' && Object.prototype.hasOwnProperty.call(STYLE_PACKAGES, style);
}

function isAvatarSeed(seed) {
  return typeof seed === 'string' && SEED_RE.test(seed);
}

// The SVG for one style and seed, or null for a style or seed this does not
// draw. Throws only when the packages could not be loaded.
async function renderAvatarSvg(style, seed) {
  if (!isAvatarStyle(style) || !isAvatarSeed(seed)) return null;
  const { createAvatar, styles } = await loadArt();
  return createAvatar(styles[style], { seed }).toString();
}

function avatarUrl(apiBase, style, seed) {
  return `${apiBase}${AVATAR_PATH}/${style}/svg?seed=${seed}`;
}

// The one form profile_image_url may hold for a drawn avatar, or null.
function canonicalAvatarUrl(url, apiBase) {
  if (typeof url !== 'string' || typeof apiBase !== 'string') return null;
  let u;
  let base;
  try {
    u = new URL(url);
    base = new URL(apiBase);
  } catch {
    return null;
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.hash) return null;
  const params = [...u.searchParams.keys()];
  if (params.length !== 1 || params[0] !== 'seed') return null;
  const seed = u.searchParams.get('seed');
  if (!isAvatarSeed(seed)) return null;

  let style = null;
  if (u.host === 'api.dicebear.com') {
    const m = u.protocol === 'https:' && /^\/7\.x\/([a-z-]+)\/svg$/.exec(u.pathname);
    style = m && m[1];
  } else {
    const m = /^\/api\/avatars\/([a-z-]+)\/svg$/.exec(u.pathname);
    style = m && m[1];
  }
  if (!isAvatarStyle(style)) return null;
  return avatarUrl(base.origin, style, seed);
}

module.exports = {
  STYLES,
  AVATAR_PATH,
  isAvatarStyle,
  isAvatarSeed,
  renderAvatarSvg,
  avatarUrl,
  canonicalAvatarUrl,
};
