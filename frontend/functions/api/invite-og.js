// /api/invite-og, the per-flock share image every invite preview points at
// (api/invite-preview.js renderPage).
import { cardSecret, cardSignature, sameSignature } from '../_lib/card-signature.js';
import { edgeCached } from '../_lib/edge-cache.js';

const RENDERER = 'https://api.flockcorp.com/api/og/invite';
// Preview bots allow a few seconds for the image; the render plus the trip to
// the backend takes well under one.
const RENDER_TIMEOUT_MS = 4000;

async function staticBanner(context) {
  const banner = await context.env.ASSETS.fetch(new URL('/og-image.png', context.request.url));
  return new Response(banner.body, {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const CARD_BROWSER_SECONDS = 86400;
const CARD_EDGE_SECONDS = 2592000;
export function cardCacheControl(upstreamCacheControl) {
  const m = /(?:^|[,\s])max-age=(\d+)/.exec(upstreamCacheControl || '');
  const said = m ? Number(m[1]) : null;
  if (said === null || said >= CARD_EDGE_SECONDS) {
    return `public, max-age=${CARD_BROWSER_SECONDS}, s-maxage=${CARD_EDGE_SECONDS}`;
  }
  return `public, max-age=${Math.min(CARD_BROWSER_SECONDS, said)}, s-maxage=${said}`;
}

async function render(query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RENDER_TIMEOUT_MS);
  try {
    const upstream = await fetch(RENDERER + '?' + query, {
      signal: controller.signal,
      headers: { Accept: 'image/png', 'User-Agent': 'FlockCardProxy/1.0 (+https://www.flockcorp.com)' },
    });
    if (upstream.status !== 200 || !(upstream.headers.get('Content-Type') || '').startsWith('image/png')) return null;
    const body = await upstream.arrayBuffer();
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': cardCacheControl(upstream.headers.get('Cache-Control')),
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    console.error('invite-og: static banner:', (err && err.name) || 'Error');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const params = new URL(request.url).searchParams;
  const n = params.get('n') || '';
  const w = params.get('w') || '';
  const g = params.get('g') || '';
  const s = params.get('s') || '';
  // Unset or under 32 characters (card-signature.js), every card is the
  // banner and nothing goes upstream.
  const secret = cardSecret(env);
  if (!secret || !sameSignature(s, await cardSignature(secret, n, w, g))) {
    return staticBanner(context);
  }
  const query = new URLSearchParams({ n, w, g, s }).toString();
  const key = new URL('/__edge-cache/invite-og?' + query, request.url).toString();
  return edgeCached(context, key, async () => (await render(query)) || staticBanner(context));
}
