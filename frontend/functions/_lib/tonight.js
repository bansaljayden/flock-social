// The weekly nights pages (website/Tonight.js) for the day they are asked for. The file was made on
// the day of the build, so today, the holidays ahead, the nights that have begun since and the kind
// of night the link names go in here.
import { nightNow } from '../../src/website/tonightNow.js';

const LIST = /(<div class="tn-list" data-day=")[a-z]*(" data-show=")[a-z-]*"/;
const NOTE = /(<p class="tn-note" data-for="([a-z]+)">)[^<]*/g;
const LATER = / data-from="([\d-]+)" hidden=""/g;

export function forTonight(html, show, now = new Date()) {
  const { day, through, notes } = nightNow(now);
  const kind = /^[a-z-]+$/.test(show || '') && html.includes('class="tn-kind" data-kind="' + show + '"') ? show : '';
  return html
    .replace(LIST, (all, before, between) => before + day + between + kind + '"')
    .replace(NOTE, (all, open, id) => open + (notes[id] || ''))
    .replace(LATER, (all, from) => (from > through ? all : ''));
}

export async function tonightPage(context, request, url) {
  const plain = new URL(url);
  plain.pathname = url.pathname.toLowerCase();
  // Asked for whole: the file is the same all week and the answer is not.
  const headers = new Headers(request.headers);
  headers.delete('If-None-Match');
  headers.delete('If-Modified-Since');
  const page = await context.env.ASSETS.fetch(new Request(plain, { method: request.method, headers, redirect: 'manual' }));
  // An area that is not one leads to the list of them.
  if (page.status === 404) return new Response(null, { status: 302, headers: { Location: '/tonight', 'Cache-Control': 'no-store' } });
  if (plain.pathname !== url.pathname) return new Response(null, { status: 301, headers: { Location: plain.pathname + plain.search } });
  if (request.method !== 'GET' || page.status !== 200 || !/^text\/html/i.test(page.headers.get('Content-Type') || '')) return page;
  const res = new Response(forTonight(await page.text(), url.searchParams.get('show')), page);
  for (const name of ['ETag', 'Content-Length', 'Content-Encoding']) res.headers.delete(name);
  return res;
}
