/**
 * The venue pictures in screenshots. The app shows each venue's Google Places photo, which is
 * somebody else's work and may not be redistributed, so the capture rig answers every venue-photo
 * request with one of Flock's own generated pictures, scripts/shot-photos/<id>.jpg: food and
 * rooms, no people, no drinks, no lettering.
 * installVenueArt() routes /api/venues/photo to them before the request leaves the browser, so a
 * capture run spends no Places quota. A ref of the form "shots-art-<id>" names its picture.
 */
import fs from 'node:fs';

/* Each keeps its subject in the middle, because the map crops a venue photo to a small
   circle around the centre. */
const VENUE_ART = ['burger', 'pizza', 'tacos', 'noodles', 'bakery', 'dining-room', 'counter', 'stage', 'wings', 'storefront', 'salad', 'sushi', 'ice-cream', 'pancakes'];

/* Refs that always get a particular picture. */
const PINNED = {
  'shots-copper-finch': 'dining-room',
  'shots-copper-finch-counter': 'counter',
  'shots-copper-finch-stage': 'stage',
  'shots-copper-finch-wings': 'wings',
  'shots-copper-finch-logo': 'burger',
};

/* Which pictures a screen draws from. */
const COPPER_FINCH_ONLY = new Set(Object.values(PINNED));
const ALL = VENUE_ART.filter((id) => !COPPER_FINCH_ONLY.has(id));

const assigned = new Map(); // `${pool}|${ref}` -> id
const nextInPool = new Map(); // pool -> next index
function artIdForRef(ref, theme) {
  if (PINNED[ref]) return PINNED[ref];
  // An invented place names its own picture: ref=shots-art-<id>.
  if (ref.startsWith('shots-art-') && VENUE_ART.includes(ref.slice(10))) return ref.slice(10);
  const pool = theme && theme.length ? theme : ALL;
  const key = `${pool.join(',')}|${ref}`;
  if (!assigned.has(key)) {
    const i = nextInPool.get(pool.join(',')) || 0;
    assigned.set(key, pool[i % pool.length]);
    nextInPool.set(pool.join(','), i + 1);
  }
  return assigned.get(key);
}

/* Narrow the pictures for every page in `context` to `ids` (null for all).
   The Copper Finch's own pictures never join a pool, whatever a theme names. */
export function setVenueArtTheme(context, ids) {
  const pool = ids && ids.length ? ids.filter((id) => VENUE_ART.includes(id) && !COPPER_FINCH_ONLY.has(id)) : [];
  context.__venueArtTheme = pool.length ? pool : null;
}

/* Hand out the current pool's pictures to `refs` in that order. */
function assignVenueArtInOrder(context, refs) {
  const pool = context.__venueArtTheme && context.__venueArtTheme.length ? context.__venueArtTheme : ALL;
  const seen = new Set();
  let i = 0;
  for (const ref of refs) {
    if (!ref || seen.has(ref) || PINNED[ref]) continue;
    seen.add(ref);
    assigned.set(`${pool.join(',')}|${ref}`, pool[i % pool.length]);
    i += 1;
  }
}

/* Read the venue photos on screen in document order, give them the pool's pictures in
   that order, and make the page fetch them again. */
export async function refreshVisibleVenueArt(page) {
  const refs = await page.evaluate(() => [...document.images]
    .map((img) => img.currentSrc || img.src)
    .filter((src) => src.includes('/api/venues/photo'))
    .map((src) => new URL(src).searchParams.get('ref')));
  assignVenueArtInOrder(page.context(), refs);
  await page.evaluate(() => {
    for (const img of document.images) {
      if (!img.src.includes('/api/venues/photo')) continue;
      const u = new URL(img.src);
      u.searchParams.set('art', String(Date.now()));
      img.src = u.toString();
    }
  });
  await page.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 15000 }).catch(() => {});
}

const PHOTO_DIR = new URL('./shot-photos/', import.meta.url);
let rendered = null;
async function renderVenueArt(sharp) {
  if (rendered) return rendered;
  rendered = new Map();
  for (const id of VENUE_ART) {
    rendered.set(id, await sharp(fs.readFileSync(new URL(`${id}.jpg`, PHOTO_DIR)))
      .resize(1200, 900, { fit: 'cover' })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer());
  }
  return rendered;
}

/* Answer the photo proxy from those pictures, for every page in `context`. */
export async function installVenueArt(context, sharp) {
  const art = await renderVenueArt(sharp);
  await context.route(
    (url) => url.pathname === '/api/venues/photo',
    async (route) => {
      const url = new URL(route.request().url());
      const ref = url.searchParams.get('ref') || url.search || 'none';
      const id = artIdForRef(ref, context.__venueArtTheme);
      if (process.env.SHOTS_ART_LOG) {
        console.log(`[art] ${(context.__venueArtTheme || ['all']).join('+')} ${ref.slice(-16)} -> ${id} (${url.searchParams.get('maxwidth')})`);
      }
      await route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' },
        body: art.get(id),
      });
    },
  );
}
