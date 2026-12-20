// /api/invite-og - the per-flock share image behind invite links.

import { ImageResponse } from '@vercel/og';
import ogCard from './_og-card.js';

export const config = { runtime: 'edge' };

export default function handler(req) {
  const { searchParams } = new URL(req.url);
  const params = ogCard.cardParams({
    n: searchParams.get('n') || '',
    w: searchParams.get('w') || '',
    g: searchParams.get('g') || '',
  });
  return new ImageResponse(ogCard.cardTree(params), {
    width: ogCard.CARD_W,
    height: ogCard.CARD_H,
    headers: {
      // A flock's name and count drift as people answer; an hour of CDN cache
      // is fresh enough for a link mid-share and cheap enough to re-render.
      'Cache-Control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
}
