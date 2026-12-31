// The vercel.json rules that look at the User-Agent or the query string, and the security
// headers on every response a Function builds.
import SECURITY from '../cloudflare/security-headers.json';
import USER_AGENTS from '../cloudflare/user-agents.json';
import { marketingPage, invitePreview, venuePreview, demoRelay } from './_lib/handlers.js';
import { withByteRanges } from './_lib/range.js';
import { newYearsDayPage, newYearsEvePage, thingsPage, tonightPage, weekendPage, winterPage } from './_lib/tonight.js';

const PREVIEW_BOT_UA = new RegExp('(?:' + USER_AGENTS.previewBots + ')');
// Snapchat's and Pinterest's own browsers carry the app's name, which is also in the list of
// preview bots. Somebody holding a phone gets the page.
const IN_APP_UA = /(?:iPhone|iPad|iPod|Android).*(?:Snapchat\/|\[Pinterest\/)/;
const wantsPreview = (ua) => PREVIEW_BOT_UA.test(ua) && !IN_APP_UA.test(ua);
const AI_CRAWLER_UA = new RegExp('(?:' + USER_AGENTS.aiCrawlers + ')');

// The one link to hand somebody: the App Store on an iPhone, the web app everywhere else.
const GET = /^\/get\/?$/i;
const APP_STORE = 'https://apps.apple.com/app/id6781442127';
function getFlock(url, ua) {
  let to = new URL('/signup', url).href;
  if (wantsPreview(ua) || AI_CRAWLER_UA.test(ua)) to = new URL('/', url).href;
  else if (/iPhone|iPad|iPod/.test(ua)) to = APP_STORE;
  return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
}

// vercel.json "/i/:token": exactly one path segment, so /i, /i/ and /i/a/b
// get the app and its "that link isn't complete" state, never a preview.
// /w/<token> is the same page for a plan started on the website, on a path
// the iPhone app does not claim.
const INVITE = /^\/([iw])\/([^/]+)$/;

// A venue's link (website/PlanLink.js).
const VENUE = /^\/plan\/([^/]+)$/;

// vercel.json "/relay/public/:path*": zero or more segments.
const RELAY = /^\/relay\/public(?:\/(.*))?$/;

// vercel.json "/landing" and "/:page(about|support|privacy|terms)".
const MARKETING = {
  '/landing': 'home',
  '/about': 'about',
  '/support': 'support',
  '/privacy': 'privacy',
  '/terms': 'terms',
};

// vercel.json:74-80, the "/" rule.
const ROOT_HEADERS = {
  Link: '<https://www.flockcorp.com/>; rel="canonical", </screenshots/home-reel-v4.avif>; rel=preload; as=image; type="image/avif"; fetchpriority=high',
  'Cache-Control': 'public, max-age=0, must-revalidate',
};

// Plus noindex on any *.pages.dev host, which is a duplicate of the site.
function finish(response, url) {
  const res = new Response(response.body, response);
  const headers = res.headers;
  for (const [name, value] of SECURITY.headers) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (/(?:^|[,\s])s-maxage=/i.test(headers.get('Cache-Control') || '')) {
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  }
  if (url.pathname === '/api/marketing-page' && !headers.has('X-Robots-Tag')) {
    headers.set('X-Robots-Tag', 'noindex');
  }
  if (url.hostname.endsWith('.pages.dev') && !/noindex/i.test(headers.get('X-Robots-Tag') || '')) {
    headers.set('X-Robots-Tag', 'noindex');
  }
  return res;
}

// The guest invite page, for every path under /i/ and /w/ (src/index.js
// routes both to it). The answer is the /i file: build/i.html, the app
// shell, served under /i's own block in _headers, which is the /i/* block
// line for line (private, no-store, noindex, no-referrer). A token is a path
// no file has, and a _redirects rewrite is not applied to a request a
// Function serves, so without this every invite link would get
// build/404.html and a 404.
function inviteShell(context, request) {
  return context.env.ASSETS.fetch(new Request(new URL('/i', request.url), request));
}

// A venue's link for everybody but a preview bot: the /plan file, the shell under /plan's headers.
function venueShell(context, request) {
  return context.env.ASSETS.fetch(new Request(new URL('/plan', request.url), request));
}

// build/404.html at its own two URLs.
async function notFoundPage(context, url) {
  const page = await context.env.ASSETS.fetch(new Request(new URL('/404', url)));
  const res = new Response(page.body, { status: 404, statusText: 'Not Found', headers: page.headers });
  res.headers.set('Cache-Control', 'no-store');
  res.headers.delete('ETag');
  return finish(res, url);
}

export async function onRequest(context) {
  context.passThroughOnException();

  const { request } = context;
  const url = new URL(request.url);
  const path = url.pathname;
  const ua = request.headers.get('User-Agent') || '';

  // The home page for an AI crawler, at "/" itself.
  if (path === '/' && AI_CRAWLER_UA.test(ua)) {
    return finish(await marketingPage(request, 'home', url.searchParams), url);
  }

  // "/" for everyone else: the home page as real HTML.
  if (path === '/') {
    let home = await context.env.ASSETS.fetch(new Request(new URL('/landing', url), request));
    if (home.status === 404) home = await context.env.ASSETS.fetch(new Request(new URL('/', url), request));
    const res = new Response(home.body, home);
    for (const [name, value] of Object.entries(ROOT_HEADERS)) res.headers.set(name, value);
    return res;
  }

  if (GET.test(path)) return finish(getFlock(url, ua), url);

  if (path === '/404' || path === '/404.html') return notFoundPage(context, url);

  // vercel.json:288-303, in that order: ?open wins over the bot check.
  const invite = INVITE.exec(path);
  if (invite && !url.searchParams.has('open') && wantsPreview(ua)) {
    return finish(await invitePreview(context, invite[2], url.searchParams, invite[1] === 'w'), url);
  }
  if (path.startsWith('/i/') || path.startsWith('/w/')) return inviteShell(context, request);

  const venue = VENUE.exec(path);
  if (venue && !url.searchParams.has('open') && wantsPreview(ua)) {
    return finish(await venuePreview(request, venue[1]), url);
  }
  if (path.startsWith('/plan/')) return venueShell(context, request);

  if (path === '/tonight' || path.startsWith('/tonight/')) return tonightPage(context, request, url);
  if (path === '/this-weekend' || path.startsWith('/this-weekend/')) return weekendPage(context, request, url);
  if (path === '/things-to-do' || path.startsWith('/things-to-do/')) return thingsPage(context, request, url);
  if (path === '/new-years-eve' || path.startsWith('/new-years-eve/')) return newYearsEvePage(context, request, url);
  if (path === '/new-years-day' || path.startsWith('/new-years-day/')) return newYearsDayPage(context, request, url);
  if (path === '/winter' || path.startsWith('/winter/')) return winterPage(context, request, url);

  // vercel.json:304-325
  if (Object.prototype.hasOwnProperty.call(MARKETING, path)) {
    if (!AI_CRAWLER_UA.test(ua)) return context.next();
    return finish(await marketingPage(request, MARKETING[path], url.searchParams), url);
  }

  // vercel.json:326-329. The raw remainder; the handler decodes and
  // allowlists it in demoPath().
  const relay = RELAY.exec(path);
  if (relay) return finish(await demoRelay(request, relay[1] || '', url.searchParams), url);

  // The background video: byte ranges for Safari (see _lib/range.js).
  if (path === '/bg-city.mp4') return withByteRanges(request, await context.next());

  const res = await context.next();
  return path.startsWith('/api/') ? finish(res, url) : res;
}
