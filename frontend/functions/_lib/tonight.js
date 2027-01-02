// The public lists for the day they are asked for. Their files were made on the day of the build. In
// the weekly nights (website/Tonight.js) today, the holidays ahead, the nights that have begun or
// ended since and the kind of night the link names go in here; from the things to do
// (website/ThingsToDo.js) a place whose season is over comes out. The pages of New Year's Eve and
// New Year's Day (website/NewYearsEve.js, website/NewYearsDay.js) are served as they are until
// their day, and on it what is over comes out. The weekend pages (website/ThisWeekend.js) hold every
// weekend there is something for, and are served with the one it is.
import { AT_FIRST, dayAhead, eveAhead, hourOfEve, hourOn, isOn, NEW_YEARS_DAY, nightNow, weekendNow, winterOn } from '../../src/website/tonightNow.js';
import EVE_AREAS from '../../src/website/newYearsEveAreas.json';
import PAGES from '../../src/website/eventPages.json';

const LIST = /(<div class="tn-list" data-day=")[a-z]*(" data-show=")[a-z-]*"/;
const NOTE = /(<p class="tn-note" data-for="([a-z]+)">)[^<]*/g;
const DATED = /(<li class="tn-row" data-kind="[a-z -]*")(?: data-from="([\d-]+)")?(?: data-until="([\d-]+)")?(?: hidden="")?>/g;
const SHOWN = /<li class="tn-row" data-kind="([a-z -]*)"(?![^>]* hidden="")/g;
const CHIP = /(<a class="tn-kind" data-kind="([a-z-]+)" href="[^"]*")(?: hidden="")?/g;
const SEASON = /<li class="tn-row" data-until="([\d-]+)">.*?<\/li>/g;
const EVE = /<p class="tn-eve">.*?<\/p>/;
const DATED_LINK = /<li class="tn-dated">.*?<\/li>/;
const ENDS = /<li class="tn-row" data-until="(\d\d:\d\d)">.*?<\/li>/g;
const EMPTY = /<section class="tn-day" id="([a-z-]+)"[^>]*><h2[^>]*>[^<]*<\/h2><ul><\/ul><\/section>/g;
const REST = /<ul>((?:(?!<\/ul>).)*)<\/ul><details class="pk-rest">(<summary>[^<]*<\/summary>)<ul>((?:(?!<\/ul>).)*)<\/ul><\/details>/g;
const PART = /<a class="tn-kind" href="#([a-z-]+)">[^<]*<\/a>/g;
// Links to one part alone lead nowhere.
const ONE_PART = /<nav class="tn-kinds[^>]*>(?:<a [^>]*>[^<]*<\/a>)?<\/nav>/;

// The ways to New Year's Eve's and New Year's Day's own pages, until each is over.
const lessPast = (html, now) => html.replace(EVE, (all) => (eveAhead(now) ? all : '')).replace(DATED_LINK, (all) => (dayAhead(now) ? all : ''));

export function forTonight(html, show, now = new Date()) {
  const { day, date, through, notes } = nightNow(now);
  const dated = html.replace(DATED, (all, row, from, until) => row + (from > through ? ' data-from="' + from + '"' : '')
    + (until ? ' data-until="' + until + '"' : '') + (from > through || until < date ? ' hidden=""' : '') + '>');
  const here = new Set([...dated.matchAll(SHOWN)].flatMap(([, kinds]) => kinds.split(' ')));
  return lessPast(dated, now)
    .replace(LIST, (all, before, between) => before + day + between + (here.has(show) ? show : '') + '"')
    .replace(NOTE, (all, open, id) => open + (notes[id] || ''))
    .replace(CHIP, (all, chip, id) => chip + (here.has(id) ? '' : ' hidden=""'));
}

export function forToday(html, now = new Date()) {
  const { date } = nightNow(now);
  return lessPast(html, now).replace(SEASON, (row, until) => (until < date ? '' : row));
}

const lessOver = (html, hour) => lessEmpty(html.replace(ENDS, (row, until) => (until <= hour ? '' : row)));
function lessEmpty(left) {
  const gone = [...left.matchAll(EMPTY)].map(([, id]) => id);
  return left.replace(EMPTY, '').replace(PART, (link, id) => (gone.includes(id) ? '' : link)).replace(ONE_PART, '');
}
// A month opens on as many things as the page draws (website/PlanPicks.js), however many are over.
const firstAndRest = (html) => html.replace(REST, (all, first, summary, rest) => {
  const rows = (first + rest).match(/<li class="tn-row".*?<\/li>/g) || [];
  return `<ul>${rows.slice(0, AT_FIRST).join('')}</ul>${rows.length > AT_FIRST ? `<details class="pk-rest">${summary}<ul>${rows.slice(AT_FIRST).join('')}</ul></details>` : ''}`;
});
export const forWinter = (html, now = new Date()) => lessEmpty(firstAndRest(forToday(html, now)));
export const forEve = (html, now = new Date()) => lessOver(html, hourOfEve(now));
export const forNewYearsDay = (html, now = new Date()) => {
  const left = lessOver(html.replace(DATED_LINK, (all) => (eveAhead(now) ? all : '')), hourOn(NEW_YEARS_DAY, now));
  return left.includes('<li class="tn-row"') ? left : left.replace('</h1>', '</h1><p class="tn-note">These are over for this year.</p>');
};

const WEEKEND_PART = /(<section class="tn-day" id="(weekend|fri|sat|sun)"[^>]*><h2[^>]*>)[^<]*(<\/h2><ul>)(.*?)(<\/ul><\/section>)/g;
const WEEKEND_ROW = /<li class="tn-row"(?: data-from="([\d-]+)")?(?: data-until="([\d-]+)")?>.*?<\/li>/g;
// "Jan 8 to 10" in the title, the description and the heading.
const SAID = /\b[A-Z][a-z][a-z] \d\d? to (?:[A-Z][a-z][a-z] )?\d\d?\b/g;
export function forWeekend(html, now = new Date()) {
  const { said, parts } = weekendNow(now);
  const left = lessEmpty(lessPast(html, now).replace(WEEKEND_PART, (all, open, id, between, rows, close) => {
    const part = parts.find((p) => p.id === id);
    return open + part.title + between + (part.over ? '' : rows.replace(WEEKEND_ROW, (row, from, until) => (isOn(part, from, until) ? row : ''))) + close;
  }));
  const top = left.indexOf('</h1>');
  return left.slice(0, top).replace(SAID, said) + left.slice(top);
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

// /tonight, /tonight/<area>, and /tonight/<area>/<kind>, whose file holds that kind alone. A kind
// with no page leads to its area.
export async function tonightPage(context, request, url) {
  const [, , area, kind] = url.pathname.toLowerCase().split('/');
  const page = await writtenPage(context, request, url, '/tonight', (html) => forTonight(html, kind ? '' : url.searchParams.get('show')));
  if (!kind || page.status !== 302) return page;
  const { status } = await context.env.ASSETS.fetch(new Request(new URL(`/tonight/${area}`, url), { method: 'HEAD' }));
  return status === 200 ? leadTo(`/tonight/${area}`) : page;
}
export const weekendPage = (context, request, url, now = new Date()) => writtenPage(context, request, url, '/this-weekend', (html) => forWeekend(html, now));
export const thingsPage = (context, request, url) => writtenPage(context, request, url, '/things-to-do', (html) => forToday(html));

// An event's page and the list it is on. The host goes on serving a file of an earlier release for
// some days, so a page taken off the site is known by its name (website/eventPages.json).
function eventAt(base, pathname) {
  const [, , kind, one] = pathname.toLowerCase().replace(/\.html$/, '').split('/');
  const ids = one && PAGES[base][kind];
  return Array.isArray(ids) ? { list: `/${base}/${kind}`, gone: !ids.includes(one) } : { list: `/${base}`, gone: false };
}

// Winter's festivals and shows (website/Winter.js, website/WinterEvent.js), without the ones that are
// over. An event with no page leads to its list.
export async function winterPage(context, request, url, now = new Date()) {
  if (!winterOn(now)) return leadTo('/this-weekend');
  const { list, gone } = eventAt('winter', url.pathname);
  return gone ? leadTo(list) : writtenPage(context, request, url, list, (html) => forWinter(html, now));
}

export async function newYearsEvePage(context, request, url, now = new Date()) {
  // A drop or a show has its page under its list's (website/NewYearsEveDrop.js).
  const { list, gone } = eventAt('new-years-eve', url.pathname);
  if (gone && eveAhead(now)) return leadTo(list);
  if (!hourOfEve(now)) return areaFile(context, request, url, list);
  if (eveAhead(now)) return writtenPage(context, request, url, list, (html) => forEve(html, now));
  // After the night, an area's address goes to its weekend.
  const area = url.pathname.toLowerCase().split('/')[2];
  return leadTo(EVE_AREAS.includes(area) ? `/this-weekend/${area}` : '/this-weekend');
}

export async function newYearsDayPage(context, request, url, now = new Date()) {
  if (!hourOn(NEW_YEARS_DAY, now)) return areaFile(context, request, url, '/new-years-day');
  if (dayAhead(now)) return writtenPage(context, request, url, '/new-years-day', (html) => forNewYearsDay(html, now));
  return leadTo('/this-weekend');
}
