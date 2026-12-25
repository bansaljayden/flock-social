// The public lists for the day they are asked for. Their files were made on the day of the build. In
// the weekly nights (website/Tonight.js) today, the holidays ahead, the nights that have begun or
// ended since and the kind of night the link names go in here; from the things to do
// (website/ThingsToDo.js) a place whose season is over comes out. New Year's Eve's pages
// (website/NewYearsEve.js) are served as they are until that day, and on it what is over comes out.
import { eveAhead, hourOfEve, nightNow } from '../../src/website/tonightNow.js';
import EVE_AREAS from '../../src/website/newYearsEveAreas.json';

const LIST = /(<div class="tn-list" data-day=")[a-z]*(" data-show=")[a-z-]*"/;
const NOTE = /(<p class="tn-note" data-for="([a-z]+)">)[^<]*/g;
const DATED = /(<li class="tn-row" data-kind="[a-z -]*")(?: data-from="([\d-]+)")?(?: data-until="([\d-]+)")?(?: hidden="")?>/g;
const SHOWN = /<li class="tn-row" data-kind="([a-z -]*)"(?![^>]* hidden="")/g;
const CHIP = /(<a class="tn-kind" data-kind="([a-z-]+)" href="[^"]*")(?: hidden="")?/g;
const SEASON = /<li class="tn-row" data-until="([\d-]+)">.*?<\/li>/g;
const EVE = /<p class="tn-eve">.*?<\/p>/;
const ENDS = /<li class="tn-row" data-until="(\d\d:\d\d)">.*?<\/li>/g;
const EMPTY = /<section class="tn-day" id="([a-z-]+)"[^>]*><h2[^>]*>[^<]*<\/h2><ul><\/ul><\/section>/g;
const PART = /<a class="tn-kind" href="#([a-z-]+)">[^<]*<\/a>/g;

export function forTonight(html, show, now = new Date()) {
  const { day, date, through, notes } = nightNow(now);
  const dated = html.replace(DATED, (all, row, from, until) => row + (from > through ? ' data-from="' + from + '"' : '')
    + (until ? ' data-until="' + until + '"' : '') + (from > through || until < date ? ' hidden=""' : '') + '>');
  const here = new Set([...dated.matchAll(SHOWN)].flatMap(([, kinds]) => kinds.split(' ')));
  return dated
    .replace(LIST, (all, before, between) => before + day + between + (here.has(show) ? show : '') + '"')
    .replace(NOTE, (all, open, id) => open + (notes[id] || ''))
    .replace(CHIP, (all, chip, id) => chip + (here.has(id) ? '' : ' hidden=""'))
    .replace(EVE, (all) => (eveAhead(now) ? all : ''));
}

export function forToday(html, now = new Date()) {
  const { date } = nightNow(now);
  return html
    .replace(SEASON, (row, until) => (until < date ? '' : row))
    .replace(EVE, (all) => (eveAhead(now) ? all : ''));
}

export function forEve(html, now = new Date()) {
  const hour = hourOfEve(now);
  const left = html.replace(ENDS, (row, until) => (until <= hour ? '' : row));
  const gone = [...left.matchAll(EMPTY)].map(([, id]) => id);
  return left.replace(EMPTY, '').replace(PART, (link, id) => (gone.includes(id) ? '' : link));
}

const leadTo = (path) => new Response(null, { status: 302, headers: { Location: path, 'Cache-Control': 'no-store' } });

// The file behind an area's address, however its letters were typed. An area that is not one
// leads to the list of them.
async function areaFile(context, request, url, list, headers = request.headers) {
  const plain = new URL(url);
  plain.pathname = url.pathname.toLowerCase();
  const page = await context.env.ASSETS.fetch(new Request(plain, { method: request.method, headers, redirect: 'manual' }));
  if (page.status === 404) return leadTo(list);
  if (plain.pathname !== url.pathname) return new Response(null, { status: 301, headers: { Location: plain.pathname + plain.search } });
  return page;
}

async function writtenPage(context, request, url, list, write) {
  // Asked for whole: the file is the same all week and the answer is not.
  const headers = new Headers(request.headers);
  headers.delete('If-None-Match');
  headers.delete('If-Modified-Since');
  const page = await areaFile(context, request, url, list, headers);
  if (request.method !== 'GET' || page.status !== 200 || !/^text\/html/i.test(page.headers.get('Content-Type') || '')) return page;
  const res = new Response(write(await page.text()), page);
  for (const name of ['ETag', 'Content-Length', 'Content-Encoding']) res.headers.delete(name);
  return res;
}

export const tonightPage = (context, request, url) => writtenPage(context, request, url, '/tonight', (html) => forTonight(html, url.searchParams.get('show')));
export const thingsPage = (context, request, url) => writtenPage(context, request, url, '/things-to-do', (html) => forToday(html));

export async function newYearsEvePage(context, request, url, now = new Date()) {
  // A drop or a show has its page under its list's (website/NewYearsEveDrop.js).
  const [, , area, one] = url.pathname.toLowerCase().split('/');
  const list = one && /^(drops|fireworks)$/.test(area) ? `/new-years-eve/${area}` : '/new-years-eve';
  if (!hourOfEve(now)) return areaFile(context, request, url, list);
  if (eveAhead(now)) return writtenPage(context, request, url, list, (html) => forEve(html, now));
  // After the night, an area's address goes to its weekly nights.
  return leadTo(EVE_AREAS.includes(area) ? `/tonight/${area}` : '/tonight');
}
