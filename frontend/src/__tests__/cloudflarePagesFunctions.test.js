/**
 * @jest-environment node
 */
/* Nothing here leaves the process: fetch is a stand-in for the backend. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// The Workers runtime has fetch's classes and Web Crypto as globals; Jest 27's node
// environment has neither.
const outer = require('vm').runInThisContext('globalThis');
global.Response = outer.Response;
global.Headers = outer.Headers;
global.Request = outer.Request;
global.crypto = crypto.webcrypto;

const { onRequest: middleware } = require('../../functions/_middleware.js');
const marketingFunction = require('../../functions/api/marketing-page.js');
const invitePreviewFunction = require('../../functions/api/invite-preview.js');
const demoRelayFunction = require('../../functions/api/demo-relay.js');
const appSiteAssociationFunction = require('../../functions/api/apple-app-site-association.js');
const inviteOgFunction = require('../../functions/api/invite-og.js');
const { withByteRanges } = require('../../functions/_lib/range.js');
const { forToday, forTonight, newYearsDayPage, newYearsEvePage, weekendPage } = require('../../functions/_lib/tonight.js');
const { edgeCached } = require('../../functions/_lib/edge-cache.js');
const { runNodeHandler } = require('../../functions/_lib/node-adapter.js');
const { cardSignature, sameSignature, MIN_SECRET } = require('../../functions/_lib/card-signature.js');
const marketing = require('../../api/marketing-page.js');
const preview = require('../../api/invite-preview.js');
const relay = require('../../api/demo-relay.js');
const build = require('../../scripts/build-cloudflare.js');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const vercel = JSON.parse(read('vercel.json'));
const VERCEL_CSP = vercel.headers.find((r) => r.source === '/(.*)').headers
  .find((h) => h.key === 'Content-Security-Policy').value;
const ROOT_LINK = vercel.headers.find((r) => r.source === '/').headers.find((h) => h.key === 'Link').value;
const SECURITY = JSON.parse(read('cloudflare/security-headers.json')).headers;
const AGENTS = JSON.parse(read('cloudflare/user-agents.json'));
const BANNER = fs.readFileSync(path.join(ROOT, 'public', 'og-image.png'));
const VIDEO = fs.readFileSync(path.join(ROOT, 'public', 'bg-city.mp4'));

const SITE = 'https://www.flockcorp.com';
// What Vercel sends a browser for any answer that carried s-maxage.
const BROWSER_CACHE = 'public, max-age=0, must-revalidate';
const SHELL = '<!doctype html><html><body><div id="root"></div></body></html>';
const UA = {
  person: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36',
  safari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  twitterbot: 'Twitterbot/1.0',
  imessage: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
  applebot: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15 (Applebot/0.1)',
  googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1)',
  snapchatIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.4 Mobile/15E148 Safari/604.1 Snapchat/11.9.0.45 (like Safari/604.1)',
  snapchatAndroid: 'Mozilla/5.0 (Linux; Android 12; Pixel 6 Pro; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0 Mobile Safari/537.36Snapchat/11.83.0.31 (Pixel 6 Pro; Android 12)',
  pinterestIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [Pinterest/iOS]',
  snapPreview: 'Snap URL Preview Service; bot; snapchat; https://developers.snap.com/robots',
  pinterestbot: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 (compatible; Pinterestbot/1.0; +http://www.pinterest.com/bot.html)',
  gptbot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.3)',
};

// What each app a group writes in sends when a link is pasted there.
const CHAT_READERS = {
  iMessage: UA.imessage,
  'Google Messages': 'GoogleMessages',
  WhatsApp: 'WhatsApp/2.23.20.0',
  Snapchat: UA.snapPreview,
  'Snapchat, compact': 'Mozilla/5.0 (compatible; SnapURLPreview/1.0; +https://www.snapchat.com)',
  Messenger: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Meta, renamed': 'Mozilla/5.0 (compatible; Meta-ExternalHit/1.1; +http://www.facebook.com/externalhit_uatext.php)',
  GroupMe: 'GroupMeBot/1.0',
  'Google Chat': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/56.0.2924.87 Safari/537.36 Google-PageRenderer Google (+https://developers.google.com/+/web/snippet/)',
  Viber: 'ViberUrlDownloader',
  Discord: 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
  Telegram: 'TelegramBot (like TwitterBot)',
};

const GOOD_TOKEN = 'GoodToken0123456789';
const PAYLOAD = {
  flock: { name: 'Friday Tacos', when: '2026-10-10T01:00:00Z', chosenVenue: 'El Vez', status: 'confirmed' },
  host: 'Sam',
  going: 4,
  venues: [],
};
const PLACE = 'ChIJFUTkSAAvxIkR_Ns7sFOyMBg';
const CARD_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), crypto.randomBytes(64)]);

// The preview page the handler renders for PAYLOAD, built the handler's way.
function invitePage(token) {
  const copy = preview.describe(PAYLOAD);
  return preview.renderPage({ title: copy.title, description: copy.description, card: copy.card || null, token });
}

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

// Stands in for the Railway API: the guest read, the two demo reads and the
// card renderer. Tests swap it for failures.
function railway(u) {
  if (u.pathname.startsWith('/api/guest/')) {
    return u.pathname === '/api/guest/' + GOOD_TOKEN ? json(200, PAYLOAD) : json(404, { error: 'This invite link is no longer active' });
  }
  if (u.pathname === '/api/venues/public-name/' + PLACE) return json(200, { name: 'Tom & Jo\'s Cafe' });
  if (u.pathname.startsWith('/api/public/demo/')) return json(200, { ok: true }, { 'Cache-Control': 'private, no-store' });
  if (u.pathname === '/api/og/invite') {
    return new Response(CARD_PNG, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable' } });
  }
  return json(404, { error: 'not found' });
}

// caches.default, holding a snapshot of each stored answer the way the Cache
// API does.
function memoryCache() {
  const store = new Map();
  return {
    store,
    match: jest.fn(async (request) => {
      const hit = store.get(request.url);
      return hit ? new Response(hit.body, { status: hit.status, headers: hit.headers }) : undefined;
    }),
    put: jest.fn(async (request, response) => {
      store.set(request.url, { status: response.status, headers: [...response.headers], body: Buffer.from(await response.arrayBuffer()) });
    }),
  };
}

// What a Pages Function receives. next() stands in for the rest of the chain:
// by default the static asset server answering with the app shell.
function pagesContext(url, { method = 'GET', headers = {}, env = {}, next } = {}) {
  const waits = [];
  const context = {
    request: new Request(url, { method, headers }),
    env: { ASSETS: { fetch: jest.fn(async () => new Response(BANNER, { headers: { 'Content-Type': 'image/png' } })) }, ...env },
    waitUntil: jest.fn((promise) => { waits.push(promise); }),
    passThroughOnException: jest.fn(),
    settled: () => Promise.all(waits),
    staticAnswer: new Response(SHELL, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
  };
  context.next = jest.fn(next ? () => next(context) : async () => context.staticAnswer);
  return context;
}

async function run(url, options) {
  const context = pagesContext(url, options);
  const res = await middleware(context);
  await context.settled();
  expect(context.passThroughOnException).toHaveBeenCalledTimes(1);
  return { context, res };
}

const bytes = async (res) => Buffer.from(await res.arrayBuffer());
const botUa = (name) => 'Mozilla/5.0 (compatible; ' + name + '/1.0; +https://example.com/bot)';

function expectSecurityHeaders(res, except = []) {
  for (const [name, value] of SECURITY) {
    if (!except.includes(name)) expect([name, res.headers.get(name)]).toEqual([name, value]);
  }
  expect(res.headers.get('Content-Security-Policy')).toBe(VERCEL_CSP);
}

function fakeTeamId() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let id = '';
  for (let i = 0; i < 10; i++) id += alphabet[crypto.randomInt(alphabet.length)];
  return id;
}

// A quiet machine still returns within a few turns, and three seconds stays inside Jest's
// five-second test timeout.
async function until(condition) {
  const deadline = Date.now() + 3000;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setImmediate(resolve));
  if (!condition()) throw new Error('the condition never held');
}

let upstream;
let backend;

beforeEach(() => {
  upstream = [];
  backend = railway;
  global.fetch = jest.fn(async (url, init = {}) => {
    const u = new URL(String(url));
    upstream.push({ url: String(url), path: u.pathname, init });
    return backend(u, init);
  });
  global.caches = { default: memoryCache() };
  process.env.RELAY_SIGNING_SECRET = crypto.randomBytes(24).toString('base64url');
});

afterEach(() => {
  jest.useRealTimers();
  delete global.fetch;
  delete global.caches;
  delete process.env.RELAY_SIGNING_SECRET;
  delete process.env.APPLE_TEAM_ID;
});

describe('who gets what', () => {
  test('"/" answers every AI crawler with the static home document, no redirect, and anyone else the prerendered home page', async () => {
    for (const name of AGENTS.aiCrawlers.split('|')) {
      const { context, res } = await run(SITE + '/?utm_source=x&b=2', { headers: { 'User-Agent': botUa(name) } });
      expect([name, res.status, res.headers.get('Location')]).toEqual([name, 200, null]);
      expect([name, await res.text()]).toEqual([name, marketing.renderPage('home')]);
      expect(res.headers.get('Link')).toBe('<' + SITE + '/>; rel="canonical"');
      expect(res.headers.get('Vary')).toBe('User-Agent');
      expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
      expectSecurityHeaders(res);
      expect(context.next).not.toHaveBeenCalled();
    }
    // Vercel matched the list case-sensitively, so "gptbot" is not GPTBot.
    for (const ua of [UA.person, UA.twitterbot, UA.applebot, UA.googlebot, botUa('gptbot'), '']) {
      const home = '<!DOCTYPE html><div id="root" data-prerendered=""><main><h1>home</h1></main></div>';
      const { context, res } = await run(SITE + '/?utm_source=x', {
        headers: ua ? { 'User-Agent': ua, 'If-None-Match': '"abc"' } : {},
        env: { ASSETS: { fetch: jest.fn(async () => new Response(home, { headers: { 'Content-Type': 'text/html; charset=utf-8', Link: '<https://www.flockcorp.com/>; rel="canonical"' } })) } },
      });
      expect(context.next).not.toHaveBeenCalled();
      expect(context.env.ASSETS.fetch).toHaveBeenCalledTimes(1);
      const asked = context.env.ASSETS.fetch.mock.calls[0][0];
      expect([ua, new URL(asked.url).pathname]).toEqual([ua, '/landing']);
      // The visitor's own conditional headers go along, so a 304 still works.
      if (ua) expect(asked.headers.get('If-None-Match')).toBe('"abc"');
      expect([ua, res.status, await res.text()]).toEqual([ua, 200, home]);
      expect(res.headers.get('Link')).toBe(ROOT_LINK);
      expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
    }
  });

  test('the five marketing paths give AI crawlers the static document, byte for byte', async () => {
    for (const [route, key] of [['/landing', 'home'], ['/about', 'about'], ['/support', 'support'], ['/privacy', 'privacy'], ['/terms', 'terms']]) {
      const { context, res } = await run(SITE + route, { headers: { 'User-Agent': UA.gptbot } });
      expect([route, res.status]).toEqual([route, 200]);
      expect([route, await res.text()]).toEqual([route, marketing.renderPage(key)]);
      expect(res.headers.get('Link')).toBe('<' + SITE + marketing.PAGE_META[key].path + '>; rel="canonical"');
      expect(res.headers.get('Vary')).toBe('User-Agent');
      expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
      expect(res.headers.get('X-Robots-Tag')).toBeNull();
      expectSecurityHeaders(res);
      expect(context.next).not.toHaveBeenCalled();
    }
  });

  test('people, preview bots and every other path or spelling keep the app', async () => {
    const cases = [
      ['/about', UA.person], ['/about', UA.twitterbot], ['/about', UA.applebot], ['/landing', UA.person],
      ['/about/', UA.gptbot], ['/About', UA.gptbot], ['/research', UA.gptbot],
    ];
    for (const [route, ua] of cases) {
      const { context, res } = await run(SITE + route, { headers: { 'User-Agent': ua } });
      expect([route, ua, res === context.staticAnswer]).toEqual([route, ua, true]);
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('an ambiguous ?page falls back to the home document, as Vercel\'s merged query did', async () => {
    let { res } = await run(SITE + '/about?page=privacy', { headers: { 'User-Agent': UA.gptbot } });
    expect(await res.text()).toBe(marketing.renderPage('home'));
    ({ res } = await run(SITE + '/about?page=about', { headers: { 'User-Agent': UA.gptbot } }));
    expect(await res.text()).toBe(marketing.renderPage('about'));
  });

  test('every preview bot gets the invite preview, and one backend read serves them all', async () => {
    const expected = invitePage(GOOD_TOKEN);
    for (const ua of [UA.imessage, ...AGENTS.previewBots.split('|').map(botUa)]) {
      const { context, res } = await run(SITE + '/i/' + GOOD_TOKEN, { headers: { 'User-Agent': ua } });
      expect([ua, res.status]).toEqual([ua, 200]);
      expect([ua, await res.text()]).toEqual([ua, expected]);
      expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, noarchive');
      expect(res.headers.get('Vary')).toBe('User-Agent');
      expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
      expectSecurityHeaders(res, ['Referrer-Policy']);
      expect(context.next).not.toHaveBeenCalled();
    }
    // The first answer is kept for its s-maxage ten minutes.
    expect(upstream.map((u) => u.path)).toEqual(['/api/guest/' + GOOD_TOKEN]);
  });

  test('every app a group writes in gets the plan\'s own card', async () => {
    const expected = invitePage(GOOD_TOKEN);
    for (const [app, ua] of Object.entries(CHAT_READERS)) {
      const { res } = await run(SITE + '/i/' + GOOD_TOKEN, { headers: { 'User-Agent': ua } });
      expect([app, await res.text()]).toEqual([app, expected]);
    }
  });

  test('a preview bot\'s HEAD fills the edge copy its GET then uses', async () => {
    let { res } = await run(SITE + '/i/' + GOOD_TOKEN, { method: 'HEAD', headers: { 'User-Agent': UA.twitterbot } });
    expect([res.status, res.headers.get('Content-Type')]).toEqual([200, 'text/html; charset=utf-8']);
    ({ res } = await run(SITE + '/i/' + GOOD_TOKEN, { headers: { 'User-Agent': UA.twitterbot } }));
    expect(await res.text()).toBe(invitePage(GOOD_TOKEN));
    expect(upstream.map((u) => u.path)).toEqual(['/api/guest/' + GOOD_TOKEN]);
  });

  test('preview fetches that arrive together, as from a group chat, make one backend read', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    backend = async (u) => { await gate; return railway(u); };
    const agents = [UA.imessage, UA.twitterbot, ...AGENTS.previewBots.split('|').slice(0, 2).map(botUa)];
    const pending = agents.map((ua) => run(SITE + '/i/' + GOOD_TOKEN, { headers: { 'User-Agent': ua } }));
    await until(() => upstream.length === 1);
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    release();
    for (const { res } of await Promise.all(pending)) {
      expect([res.status, await res.text()]).toEqual([200, invitePage(GOOD_TOKEN)]);
    }
    expect(upstream.map((u) => u.path)).toEqual(['/api/guest/' + GOOD_TOKEN]);
  });

  test('a query string on /i/<token> shares the token\'s edge copy: still one backend read', async () => {
    // The handler reads the token alone, so the copy is keyed on the token
    // alone; tracking parameters cannot turn every share into a backend read.
    for (const route of ['/i/' + GOOD_TOKEN, '/i/' + GOOD_TOKEN + '?utm=1', '/i/' + GOOD_TOKEN + '?utm_source=x&fbclid=abc&s=1']) {
      const { res } = await run(SITE + route, { headers: { 'User-Agent': UA.twitterbot } });
      expect([route, await res.text()]).toEqual([route, invitePage(GOOD_TOKEN)]);
    }
    expect(upstream.map((u) => u.path)).toEqual(['/api/guest/' + GOOD_TOKEN]);
    expect(global.caches.default.store.size).toBe(1);
  });

  test.each(['/i', '/w'])('%s: ?open, people, AI crawlers and anything but one path segment get the app, from the /i file', async (path) => {
    // Only /i is a file (build/i.html, the shell, under /i's headers, which are /i/*'s).
    const cases = [
      [path + '/' + GOOD_TOKEN + '?open=1', UA.twitterbot],
      [path + '/' + GOOD_TOKEN + '?open', UA.imessage],
      [path + '/' + GOOD_TOKEN, UA.person],
      [path + '/' + GOOD_TOKEN, UA.safari],
      [path + '/' + GOOD_TOKEN, UA.gptbot],
      [path + '/', UA.twitterbot],
      [path + '/' + GOOD_TOKEN + '/extra', UA.twitterbot],
      [path + '/' + GOOD_TOKEN + '/', UA.twitterbot],
    ];
    for (const [route, ua] of cases) {
      const shell = new Response(SHELL, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      const assets = jest.fn(async () => shell);
      const { context, res } = await run(SITE + route, {
        headers: { 'User-Agent': ua, 'If-None-Match': '"abc"' },
        env: { ASSETS: { fetch: assets } },
      });
      expect([route, ua, res === shell]).toEqual([route, ua, true]);
      expect(context.next).not.toHaveBeenCalled();
      const asked = assets.mock.calls[0][0];
      expect([route, new URL(asked.url).pathname]).toEqual([route, '/i']);
      // The visitor's own conditional headers go along, so a 304 still works.
      expect(asked.headers.get('If-None-Match')).toBe('"abc"');
    }
    // Bare /i and bare /w are files themselves.
    const { context, res } = await run(SITE + path, { headers: { 'User-Agent': UA.twitterbot } });
    expect(res === context.staticAnswer).toBe(true);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  // The card of a plan started on the website: the /i/ card but for where a tap on it lands.
  function webPlanPage(token) {
    const copy = preview.describe(PAYLOAD);
    return preview.renderPage({ title: copy.title, description: copy.description, card: copy.card || null, token, path: 'w' });
  }

  test('/w/<token> gets every preview bot the card /i/<token> gets, pointing back at /w/', async () => {
    const expected = webPlanPage(GOOD_TOKEN);
    expect(expected.split('/w/' + GOOD_TOKEN).join('/i/' + GOOD_TOKEN)).toBe(invitePage(GOOD_TOKEN));
    expect(expected).toContain('<meta property="og:url" content="' + SITE + '/w/' + GOOD_TOKEN + '">');
    expect(expected).toContain('href="/w/' + GOOD_TOKEN + '?open=1"');
    expect(expected).not.toContain('/i/');
    for (const ua of [UA.imessage, ...AGENTS.previewBots.split('|').map(botUa)]) {
      const { context, res } = await run(SITE + '/w/' + GOOD_TOKEN, { headers: { 'User-Agent': ua } });
      expect([ua, res.status]).toEqual([ua, 200]);
      expect([ua, await res.text()]).toEqual([ua, expected]);
      expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, noarchive');
      expect(res.headers.get('Vary')).toBe('User-Agent');
      expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
      expectSecurityHeaders(res, ['Referrer-Policy']);
      expect(context.next).not.toHaveBeenCalled();
    }
    expect(upstream.map((u) => u.path)).toEqual(['/api/guest/' + GOOD_TOKEN]);
  });

  test('the /w/ card and the /i/ card of one token are kept apart at the edge', async () => {
    const ask = async (route) => (await run(SITE + route, { headers: { 'User-Agent': UA.twitterbot } })).res.text();
    expect(await ask('/w/' + GOOD_TOKEN)).toBe(webPlanPage(GOOD_TOKEN));
    expect(await ask('/i/' + GOOD_TOKEN)).toBe(invitePage(GOOD_TOKEN));
    expect(await ask('/w/' + GOOD_TOKEN + '?utm=1')).toBe(webPlanPage(GOOD_TOKEN));
    expect(await ask('/i/' + GOOD_TOKEN + '?utm=1')).toBe(invitePage(GOOD_TOKEN));
    // One backend read each, then each from its own copy.
    expect(upstream.map((u) => u.path)).toEqual(['/api/guest/' + GOOD_TOKEN, '/api/guest/' + GOOD_TOKEN]);
    expect(global.caches.default.store.size).toBe(2);
  });

  test('a /w/ link the backend does not know gets the generic tags on its own path, never kept', async () => {
    const { res } = await run(SITE + '/w/RevokedToken123', { headers: { 'User-Agent': UA.twitterbot } });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('<title>Flock | Nurturing friendship, one flock at a time</title>');
    expect(html).toContain('<meta property="og:url" content="' + SITE + '/w/RevokedToken123">');
    expect(html).not.toContain('/i/');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(global.caches.default.store.size).toBe(0);
  });


  test("somebody in Snapchat's or Pinterest's own browser gets the page, and their preview bots get the card", async () => {
    for (const route of ['/i/' + GOOD_TOKEN, '/w/' + GOOD_TOKEN, '/plan/' + PLACE]) {
      for (const who of ['snapchatIphone', 'snapchatAndroid', 'pinterestIphone']) {
        const shell = new Response(SHELL);
        const { res } = await run(SITE + route, { headers: { 'User-Agent': UA[who] }, env: { ASSETS: { fetch: async () => shell } } });
        expect([route, who, res === shell]).toEqual([route, who, true]);
      }
      for (const who of ['snapPreview', 'pinterestbot']) {
        const { res } = await run(SITE + route, { headers: { 'User-Agent': UA[who] } });
        expect([route, who, (await res.text()).includes('og:url" content="' + SITE + route + '"')]).toEqual([route, who, true]);
      }
    }
  });

  test("a venue's /plan/ link previews with the venue's name, escaped, and is never kept", async () => {
    for (const ua of [UA.imessage, UA.snapPreview, UA.twitterbot]) {
      const { res } = await run(SITE + '/plan/' + PLACE + '?fbclid=1', { headers: { 'User-Agent': ua } });
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).toContain('<meta property="og:title" content="Plan a meetup at Tom &amp; Jo&#39;s Cafe with your friends">');
      expect(html).toContain('<meta property="og:url" content="' + SITE + '/plan/' + PLACE + '">');
      expect(html).toContain('href="/plan/' + PLACE + '?open=1">Start a plan here</a>');
      expect(html).not.toMatch(/Open the invite|\/i\//);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
      expectSecurityHeaders(res, ['Referrer-Policy']);
    }
    expect(global.caches.default.store.size).toBe(0);
  });

  test('a place with no verified venue, or a backend that is down, previews without a name', async () => {
    const title = async (place) => /og:title" content="([^"]*)"/.exec(await (await run(SITE + '/plan/' + place, { headers: { 'User-Agent': UA.twitterbot } })).res.text())[1];
    expect(await title('ChIJnobodyClaimed')).toBe('Plan a meetup here with your friends');
    backend = async () => { throw new Error('down'); };
    expect(await title(PLACE)).toBe('Plan a meetup here with your friends');
    const before = upstream.length;
    for (const bad of ['abc', 'not%20a%20place', '%3Cscript%3E']) expect(await title(bad)).toBe('Flock | Nurturing friendship, one flock at a time');
    expect(upstream).toHaveLength(before);
  });

  test('on /plan/, people, ?open and anything but one path segment get the page, from the /plan file', async () => {
    const cases = [
      ['/plan/' + PLACE, UA.person], ['/plan/' + PLACE, UA.safari], ['/plan/' + PLACE, UA.googlebot], ['/plan/' + PLACE, UA.gptbot],
      ['/plan/' + PLACE + '?open=1', UA.imessage], ['/plan/', UA.twitterbot], ['/plan/' + PLACE + '/', UA.twitterbot],
    ];
    for (const [route, ua] of cases) {
      const shell = new Response(SHELL);
      const assets = jest.fn(async () => shell);
      const { res } = await run(SITE + route, { headers: { 'User-Agent': ua, 'If-None-Match': '"abc"' }, env: { ASSETS: { fetch: assets } } });
      expect([route, ua, res === shell]).toEqual([route, ua, true]);
      const asked = assets.mock.calls[0][0];
      expect([route, new URL(asked.url).pathname, asked.headers.get('If-None-Match')]).toEqual([route, '/plan', '"abc"']);
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('"/" takes index.html if /landing has no file, never the 404 page', async () => {
    // The build always writes build/landing.html (the snapshot, or the shell
    // when prerendering fails); this is the backstop for one without it.
    const assets = jest.fn(async (req) => (new URL(req.url).pathname === '/landing'
      ? new Response(SHELL, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
      : new Response(SHELL, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
    const { res } = await run(SITE + '/', { headers: { 'User-Agent': UA.person }, env: { ASSETS: { fetch: assets } } });
    expect(assets.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/landing', '/']);
    expect([res.status, await res.text()]).toEqual([200, SHELL]);
    expect(res.headers.get('Link')).toBe(ROOT_LINK);
    expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
  });

  test('/404 and /404.html are the 404 page with a 404 and no-store, as every other unknown path is', async () => {
    // Pages would serve build/404.html at /404 with a 200 (and 308 /404.html
    // there), the one unknown path that would say it exists.
    for (const route of ['/404', '/404.html', '/404?x=1']) {
      const page = new Response(SHELL, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"shell"', 'Cache-Control': BROWSER_CACHE },
      });
      const assets = jest.fn(async () => page);
      const { context, res } = await run(SITE + route, {
        headers: { 'User-Agent': UA.person, 'If-None-Match': '"shell"' },
        env: { ASSETS: { fetch: assets } },
      });
      expect([route, res.status, await res.text()]).toEqual([route, 404, SHELL]);
      expect([route, res.headers.get('Cache-Control'), res.headers.get('ETag')]).toEqual([route, 'no-store', null]);
      expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expectSecurityHeaders(res);
      // Asked fresh: a 304 would have no page to send.
      const asked = assets.mock.calls[0][0];
      expect([new URL(asked.url).pathname, asked.headers.get('If-None-Match')]).toEqual(['/404', null]);
      expect(context.next).not.toHaveBeenCalled();
    }
  });

  test('a revoked link, a failed backend or an ambiguous token gives the generic tags, never kept', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    const generic = async (route) => {
      const { res } = await run(SITE + route, { headers: { 'User-Agent': UA.twitterbot } });
      expect([route, res.status]).toEqual([route, 200]);
      expect(await res.text()).toContain('<title>Flock | Nurturing friendship, one flock at a time</title>');
      expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    };
    await generic('/i/RevokedToken123');
    await generic('/i/RevokedToken123');
    expect(upstream.map((u) => u.path)).toEqual(['/api/guest/RevokedToken123', '/api/guest/RevokedToken123']);

    backend = () => { throw Object.assign(new Error('connect ECONNREFUSED'), { name: 'TypeError' }); };
    await generic('/i/' + GOOD_TOKEN);
    expect(quiet.mock.calls.flat().join(' ')).not.toContain(GOOD_TOKEN);

    // /i/AAA?token=BBB reaches the handler as two tokens, as Vercel's merge
    // did; it answers without asking the backend.
    upstream.length = 0;
    await generic('/i/' + GOOD_TOKEN + '?token=OtherToken99');
    expect(upstream).toEqual([]);
    expect(global.caches.default.store.size).toBe(0);
    quiet.mockRestore();
  });

  test('/get is the App Store on an iPhone, the sign-up screen elsewhere, and the home page for a link preview', async () => {
    const goes = async (path, ua) => {
      const { res } = await run(SITE + path, { headers: { 'User-Agent': ua } });
      expect([res.status, res.headers.get('Cache-Control')]).toEqual([302, 'no-store']);
      return res.headers.get('Location');
    };
    const store = 'https://apps.apple.com/app/id6781442127';
    expect(await goes('/get', UA.safari)).toBe(store);
    expect(await goes('/Get/', UA.snapchatIphone)).toBe(store);
    expect(await goes('/get', UA.person)).toBe(SITE + '/signup');
    expect(await goes('/get', UA.snapchatAndroid)).toBe(SITE + '/signup');
    expect(await goes('/get', UA.imessage)).toBe(SITE + '/');
  });

  test('/api/ answers get the security headers, and the marketing function URL is noindex', async () => {
    let { res } = await run(SITE + '/api/marketing-page?page=about', { next: (c) => marketingFunction.onRequest(c) });
    expect(await res.text()).toBe(marketing.renderPage('about'));
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
    expectSecurityHeaders(res);

    // A name with no function falls through to the asset server, which has no
    // file there either: its 404 page, kept a 404 and given the security headers.
    const notFound = () => new Response(SHELL, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    const { context, res: shell } = await run(SITE + '/api/nonexistent', { next: notFound });
    expect(context.next).toHaveBeenCalledTimes(1);
    expect([shell.status, await shell.text()]).toEqual([404, SHELL]);
    expect(shell.headers.get('Cache-Control')).toBe('no-store');
    expectSecurityHeaders(shell);

    // A Function's own header wins over the site-wide one: no-referrer stays.
    ({ res } = await run(SITE + '/api/invite-preview?token=' + GOOD_TOKEN, { next: (c) => invitePreviewFunction.onRequest(c) }));
    expect(await res.text()).toBe(invitePage(GOOD_TOKEN));
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expectSecurityHeaders(res, ['Referrer-Policy']);
  });

  test('on the pages.dev copy every Function answer is noindex; on www none is added', async () => {
    let { res } = await run('https://flockcorp.pages.dev/about', { headers: { 'User-Agent': UA.gptbot } });
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
    ({ res } = await run('https://flockcorp.pages.dev/?x=1', { headers: { 'User-Agent': UA.gptbot } }));
    expect([res.status, res.headers.get('X-Robots-Tag')]).toEqual([200, 'noindex']);
    ({ res } = await run('https://flockcorp.pages.dev/i/' + GOOD_TOKEN, { headers: { 'User-Agent': UA.twitterbot } }));
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, noarchive');
    ({ res } = await run(SITE + '/?x=1', { headers: { 'User-Agent': UA.gptbot } }));
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
  });

  test('a Function that throws has already handed the request back to Pages\' static answer', async () => {
    // A cache that fails to answer no longer throws (it is a miss), so the
    // failure here comes from the runtime itself.
    global.caches = { default: { match: async () => undefined, put: async () => {} } };
    const context = pagesContext(SITE + '/i/' + GOOD_TOKEN, { headers: { 'User-Agent': UA.twitterbot } });
    context.waitUntil = () => { throw new Error('runtime unavailable'); };
    await expect(middleware(context)).rejects.toThrow('runtime unavailable');
    expect(context.passThroughOnException).toHaveBeenCalledTimes(1);
  });

  test('a cache that fails to answer is a miss: the bot still gets its preview', async () => {
    global.caches = { default: { match: async () => { throw new Error('cache unavailable'); }, put: async () => {} } };
    const { res } = await run(SITE + '/i/' + GOOD_TOKEN, { headers: { 'User-Agent': UA.twitterbot } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type') || '').toMatch(/text\/html/);
  });
});

describe('the weekly nights pages (functions/_lib/tonight.js)', () => {
  const PAGE = '<!DOCTYPE html><div id="root" data-prerendered=""><main class="tn"><div class="tn-list" data-day="" data-show="">'
    + '<a class="tn-kind" data-kind="trivia" href="/tonight/poconos?show=trivia">Trivia</a><li class="tn-row" data-kind="trivia"></li></div></main></div>';
  const LINK = '<https://www.flockcorp.com/tonight/poconos>; rel="canonical"';
  const file = () => new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"', 'Content-Length': String(PAGE.length), Link: LINK } });

  test('everybody gets the file for today, asked for whole, with nothing left to match a stale copy by', async () => {
    for (const ua of [UA.person, UA.safari, UA.twitterbot, UA.gptbot, UA.googlebot]) {
      const assets = jest.fn(async () => file());
      const { context, res } = await run(SITE + '/tonight/poconos?show=trivia', {
        headers: { 'User-Agent': ua, 'If-None-Match': '"abc"' }, env: { ASSETS: { fetch: assets } },
      });
      expect(context.next).not.toHaveBeenCalled();
      const asked = assets.mock.calls[0][0];
      expect([ua, new URL(asked.url).pathname, asked.headers.get('If-None-Match'), asked.headers.get('User-Agent')]).toEqual([ua, '/tonight/poconos', null, ua]);
      const body = await res.text();
      expect(body).toBe(forTonight(PAGE, 'trivia'));
      expect(body).toMatch(/data-day="(mon|tue|wed|thu|fri|sat|sun)" data-show="trivia"/);
      expect([res.status, res.headers.get('ETag'), res.headers.get('Content-Length'), res.headers.get('Link')]).toEqual([200, null, null, LINK]);
    }
  });

  test('the page of one kind has today on it, and nothing in its address narrows it', async () => {
    const KIND = PAGE.replace('data-kind="trivia" href="/tonight/poconos?show=trivia"', 'href="/tonight/poconos/trivia" aria-current="page"');
    const assets = jest.fn(async () => new Response(KIND, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
    const { res } = await run(SITE + '/tonight/poconos/trivia?show=trivia', { env: { ASSETS: { fetch: assets } } });
    const body = await res.text();
    expect([res.status, body]).toEqual([200, forTonight(KIND, '')]);
    expect(body).toMatch(/data-day="(mon|tue|wed|thu|fri|sat|sun)" data-show=""/);
    expect(body).toContain('<a class="tn-kind" href="/tonight/poconos/trivia" aria-current="page">Trivia</a>');
  });

  test('a move, a HEAD and a file that is not a page go out as they are, and an area that is not one leads to the list', async () => {
    const moved = new Response(null, { status: 308, headers: { Location: '/tonight/poconos' } });
    let { res } = await run(SITE + '/tonight/poconos/', { env: { ASSETS: { fetch: async () => moved } } });
    expect(res === moved).toBe(true);
    const head = new Response(null, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    ({ res } = await run(SITE + '/tonight/poconos', { method: 'HEAD', env: { ASSETS: { fetch: async () => head } } }));
    expect(res === head).toBe(true);
    ({ res } = await run(SITE + '/tonight/atlantis', { env: { ASSETS: { fetch: async () => new Response(SHELL, { status: 404 }) } } }));
    expect([res.status, res.headers.get('Location')]).toEqual([302, '/tonight']);
    // Typed with a capital, an area moves to its page and anything else goes straight to the list.
    const area = async (asked) => new Response(SHELL, { status: new URL(asked.url).pathname === '/tonight/poconos' ? 200 : 404, headers: { 'Content-Type': 'text/html' } });
    const typed = async (path) => { const { res: moved } = await run(SITE + path, { env: { ASSETS: { fetch: area } } }); return [moved.status, moved.headers.get('Location')]; };
    expect(await typed('/tonight/Poconos?show=trivia')).toEqual([301, '/tonight/poconos?show=trivia']);
    expect(await typed('/tonight/Atlantis')).toEqual([302, '/tonight']);
    // A kind with no page goes to its area, if that is one.
    expect(await typed('/tonight/Poconos/karaoke')).toEqual([302, '/tonight/poconos']);
    expect(await typed('/tonight/atlantis/trivia')).toEqual([302, '/tonight']);
    // Only these paths: a longer word is not one of them.
    const { context, res: other } = await run(SITE + '/tonightly');
    expect(other === context.staticAnswer).toBe(true);
  });
});

describe('the things to do pages (functions/_lib/tonight.js)', () => {
  const row = (name, until) => `<li class="tn-row"${until ? ` data-until="${until}"` : ''}><span class="tn-words"><a class="tn-place" href="https://x.com">${name}</a></span></li>`;
  const PAGE = '<!DOCTYPE html><div id="root" data-prerendered=""><main class="tn pk"><p class="tn-eve"><a href="/new-years-eve/poconos">Eve</a></p>'
    + `<ul>${row('Bowl')}${row('Winter rink', '2027-02-28')}${row('Long rink', '2027-03-27')}</ul></main></div>`;
  const has = (html) => ['tn-eve', 'Bowl', 'Winter rink', 'Long rink'].filter((word) => html.includes(word));

  test('a place is taken out the day after its season, and New Year\'s Eve after the night', () => {
    const on = (iso) => has(forToday(PAGE, new Date(iso)));
    expect(forToday(PAGE, new Date('2026-12-24T17:00:00Z'))).toBe(PAGE);
    expect(on('2027-01-01T05:00:00Z')).toEqual(['Bowl', 'Winter rink', 'Long rink']);
    expect(on('2027-03-01T04:59:00Z')).toEqual(['Bowl', 'Winter rink', 'Long rink']);
    expect(on('2027-03-01T05:00:00Z')).toEqual(['Bowl', 'Long rink']);
    expect(on('2027-06-01T12:00:00Z')).toEqual(['Bowl']);
  });

  test('everybody gets the file written for today, and an area that is not one leads to the list', async () => {
    jest.useFakeTimers('modern').setSystemTime(new Date('2026-12-24T17:00:00Z'));
    const assets = jest.fn(async (req) => (new URL(req.url).pathname === '/things-to-do/poconos'
      ? new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"' } }) : new Response(SHELL, { status: 404 })));
    const { context, res } = await run(SITE + '/things-to-do/poconos', { headers: { 'If-None-Match': '"abc"' }, env: { ASSETS: { fetch: assets } } });
    expect(context.next).not.toHaveBeenCalled();
    expect(assets.mock.calls[0][0].headers.get('If-None-Match')).toBeNull();
    expect([res.status, res.headers.get('ETag'), await res.text()]).toEqual([200, null, PAGE]);
    const to = async (path) => { const { res: moved } = await run(SITE + path, { env: { ASSETS: { fetch: assets } } }); return [moved.status, moved.headers.get('Location')]; };
    expect(await to('/things-to-do/Poconos')).toEqual([301, '/things-to-do/poconos']);
    expect(await to('/things-to-do/atlantis')).toEqual([302, '/things-to-do']);
    const { context: longer, res: other } = await run(SITE + '/things-to-doing');
    expect(other === longer.staticAnswer).toBe(true);
  });
});

describe('the weekend pages (functions/_lib/tonight.js)', () => {
  const row = (date, name) => `<li class="tn-row"${date ? ` data-from="${date}" data-until="${date}"` : ''}>${name}</li>`;
  const part = (id, ...rows) => `<section class="tn-day" id="${id}" aria-labelledby="pk-${id}"><h2 id="pk-${id}">Then</h2><ul>${rows.join('')}</ul></section>`;
  const PAGE = '<title>In Media this weekend, Jan 1 to 3</title><h1>In Media this weekend, Jan 1 to 3</h1><nav class="tn-kinds" aria-label="Which day"><a class="tn-kind" href="#fri">Friday</a><a class="tn-kind" href="#sat">Saturday</a><a class="tn-kind" href="#sun">Sunday</a></nav>'
    + part('fri', row('2027-01-01', 'hike'), row('2027-01-08', 'expo'), row('', 'trivia')) + part('sat', row('2027-01-02', 'show'), row('', 'karaoke')) + part('sun', row('2027-01-10', 'fair'));
  const asked = async (address, iso) => {
    const file = async (req) => (new URL(req.url).pathname === '/this-weekend/poconos' ? new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"' } }) : new Response(SHELL, { status: 404 }));
    const context = pagesContext(SITE + address, { env: { ASSETS: { fetch: file } } });
    const res = await weekendPage(context, context.request, new URL(context.request.url), new Date(iso));
    return [res.status, res.headers.get('Location') || res.headers.get('ETag'), await res.text()];
  };

  test('each has the weekend it is, from Monday the next one, without the days that are over', async () => {
    const on = async (iso) => { const [status, tag, body] = await asked('/this-weekend/poconos', iso); return [status, tag, body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()]; };
    // Nothing weekly is counted on for New Year's Day.
    expect(await on('2026-12-30T17:00:00Z')).toEqual([200, null, 'In Media this weekend, Jan 1 to 3 In Media this weekend, Jan 1 to 3 Friday Saturday Friday, January 1 hike Saturday, January 2 show karaoke']);
    expect(await on('2027-01-02T17:00:00Z')).toEqual([200, null, 'In Media this weekend, Jan 1 to 3 In Media this weekend, Jan 1 to 3 Saturday, January 2 show karaoke']);
    expect(await on('2027-01-04T17:00:00Z')).toEqual([200, null, 'In Media this weekend, Jan 8 to 10 In Media this weekend, Jan 8 to 10 Friday Saturday Sunday Friday, January 8 expo trivia Saturday, January 9 karaoke Sunday, January 10 fair']);
  });

  test('an address typed in capitals, one that is no area and one that only begins the same', async () => {
    expect((await asked('/This-Weekend/Poconos', '2027-01-04T17:00:00Z')).slice(0, 2)).toEqual([301, '/this-weekend/poconos']);
    expect((await asked('/this-weekend/atlantis', '2027-01-04T17:00:00Z')).slice(0, 2)).toEqual([302, '/this-weekend']);
    const file = async () => new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    for (const address of ['/this-weekend', '/this-weekend/poconos']) expect((await (await run(SITE + address, { env: { ASSETS: { fetch: file } } })).res.text()).includes('Then')).toBe(false);
    const { context, res } = await run(SITE + '/this-weekender');
    expect(res === context.staticAnswer).toBe(true);
  });
});

describe("New Year's Eve's pages (functions/_lib/tonight.js)", () => {
  const BEFORE = new Date('2026-12-31T04:59:00Z');
  const LAST = new Date('2027-01-01T04:59:00Z');
  const OVER = new Date('2027-01-01T05:00:00Z');
  const FILES = ['/new-years-eve', '/new-years-eve/poconos', '/new-years-eve/drops/dillsburg-pickle-drop'];
  const file = async (req) => (FILES.includes(new URL(req.url).pathname)
    ? new Response('page', { headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"' } }) : new Response(SHELL, { status: 404 }));
  const asked = async (address, now, fetch = file, headers = {}) => {
    const context = pagesContext(SITE + address, { headers, env: { ASSETS: { fetch } } });
    return newYearsEvePage(context, context.request, new URL(context.request.url), now);
  };

  test('until that day each is its file as it was made', async () => {
    const assets = jest.fn(file);
    const res = await asked('/new-years-eve/poconos', BEFORE, assets, { 'If-None-Match': '"abc"' });
    expect([res.status, res.headers.get('ETag'), await res.text()]).toEqual([200, '"abc"', 'page']);
    expect(assets.mock.calls[0][0].headers.get('If-None-Match')).toBe('"abc"');
    const to = async (address) => { const moved = await asked(address, LAST); return [moved.status, moved.headers.get('Location')]; };
    expect(await to('/new-years-eve/Poconos')).toEqual([301, '/new-years-eve/poconos']);
    expect(await to('/new-years-eve/atlantis')).toEqual([302, '/new-years-eve']);
    expect((await asked('/new-years-eve/drops/dillsburg-pickle-drop', BEFORE)).status).toBe(200);
    expect(await to('/new-years-eve/drops/Dillsburg-Pickle-Drop')).toEqual([301, '/new-years-eve/drops/dillsburg-pickle-drop']);
    expect(await to('/new-years-eve/drops/atlantis')).toEqual([302, '/new-years-eve/drops']);
    expect(await to('/new-years-eve/fireworks/atlantis')).toEqual([302, '/new-years-eve/fireworks']);
  });

  test('a page taken off the site leads to its list, though the host still has its file', async () => {
    const kept = async () => new Response('page', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    const at = async (address, now) => { const res = await asked(address, now, kept); return [res.status, res.headers.get('Location')]; };
    for (const now of [BEFORE, new Date('2027-01-01T00:30:00Z')]) {
      expect(await at('/new-years-eve/drops/mystic-fish-camp', now)).toEqual([302, '/new-years-eve/drops']);
      expect(await at('/new-years-eve/drops/Mystic-Fish-Camp/', now)).toEqual([302, '/new-years-eve/drops']);
      expect(await at('/new-years-eve/drops/dillsburg-pickle-drop', now)).toEqual([200, null]);
      expect(await at('/new-years-eve/constructor/name', now)).toEqual([200, null]);
    }
    expect(await at('/new-years-eve/drops/mystic-fish-camp', new Date('2027-01-01T12:00:00Z'))).toEqual([302, '/this-weekend']);
  });

  test('on the day it is written without what is over by then', async () => {
    const row = (until) => `<li class="tn-row"${until ? ` data-until="${until}"` : ''}>${until || 'late'}</li>`;
    const part = (id, ...rows) => `<section class="tn-day" id="${id}" aria-labelledby="pk-${id}"><h2 id="pk-${id}">${id}</h2><ul>${rows.join('')}</ul></section>`;
    const link = (id) => `<a class="tn-kind" href="#${id}">${id}</a>`;
    const page = `<nav>${link('party')}${link('family')}</nav>${part('party', row(), row('14:00'))}${part('family', row('12:30'), row('13:00'))}`;
    const assets = jest.fn(async () => new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"' } }));
    const at = async (iso) => { const res = await asked('/new-years-eve/poconos', new Date(iso), assets, { 'If-None-Match': '"abc"' }); return [res.headers.get('ETag'), await res.text()]; };
    expect(await at('2026-12-31T05:00:00Z')).toEqual([null, page]);
    expect(await at('2026-12-31T17:30:00Z')).toEqual([null, page.replace(row('12:30'), '')]);
    expect(await at('2026-12-31T19:00:00Z')).toEqual([null, `<nav>${link('party')}</nav>${part('party', row())}`]);
    expect(assets.mock.calls[0][0].headers.get('If-None-Match')).toBeNull();
  });

  test.each([
    ['/new-years-eve', '/this-weekend'], ['/new-years-eve/', '/this-weekend'], ['/new-years-eve/atlantis', '/this-weekend'],
    ['/new-years-eve/poconos', '/this-weekend/poconos'], ['/New-Years-Eve/Poconos/', '/this-weekend/poconos'],
    ['/new-years-eve/drops', '/this-weekend'], ['/new-years-eve/drops/dillsburg-pickle-drop', '/this-weekend'],
  ])('after it, %s leads to %s', async (address, to) => {
    const assets = jest.fn(file);
    const res = await asked(address, OVER, assets);
    expect([res.status, res.headers.get('Location'), res.headers.get('Cache-Control')]).toEqual([302, to, 'no-store']);
    expect(assets).not.toHaveBeenCalled();
  });

  test('only these paths: a longer word is not one of them', async () => {
    const { context, res } = await run(SITE + '/new-years-event');
    expect(res === context.staticAnswer).toBe(true);
  });
});

describe("New Year's Day's pages (functions/_lib/tonight.js)", () => {
  const PAGE = '<ul><li class="tn-row" data-until="09:00">early</li><li class="tn-row" data-until="13:00">late</li></ul>';
  const file = async (req) => (['/new-years-day', '/new-years-day/runs'].includes(new URL(req.url).pathname)
    ? new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"abc"' } }) : new Response(SHELL, { status: 404 }));
  const asked = async (address, iso) => {
    const context = pagesContext(SITE + address, { env: { ASSETS: { fetch: file } } });
    const res = await newYearsDayPage(context, context.request, new URL(context.request.url), new Date(iso));
    return [res.status, res.headers.get('Location') || res.headers.get('ETag'), await res.text()];
  };

  test('each is its file until that day, without what is over on it, and leads to the weekend after it', async () => {
    expect(await asked('/new-years-day/runs', '2027-01-01T04:59:00Z')).toEqual([200, '"abc"', PAGE]);
    expect(await asked('/new-years-day/runs', '2027-01-01T15:00:00Z')).toEqual([200, null, '<ul><li class="tn-row" data-until="13:00">late</li></ul>']);
    expect(await asked('/New-Years-Day/Runs', '2026-12-26T17:00:00Z')).toEqual([301, '/new-years-day/runs', '']);
    expect(await asked('/new-years-day/atlantis', '2026-12-26T17:00:00Z')).toEqual([302, '/new-years-day', '']);
    for (const address of ['/new-years-day', '/new-years-day/runs', '/new-years-day/atlantis']) expect(await asked(address, '2027-01-02T05:00:00Z')).toEqual([302, '/this-weekend', '']);
  });

  test('the site hands them their addresses and no longer word', async () => {
    const { context } = await run(SITE + '/new-years-day/runs', { env: { ASSETS: { fetch: file } } });
    expect(context.next).not.toHaveBeenCalled();
    const { context: longer, res } = await run(SITE + '/new-years-daybreak');
    expect(res === longer.staticAnswer).toBe(true);
  });
});

describe('every route the app answers is a 200, and any other path a 404', () => {
  const ROUTES = JSON.parse(read('cloudflare/_routes.json'));
  const REWRITES = build.parseRedirects(read('cloudflare/_redirects'));
  const NO_REWRITES = build.parseRedirects('');
  const HOME = '<!DOCTYPE html><div id="root" data-prerendered=""><main><h1>home</h1></main></div>';

  // The samples for each APP_PATHS pattern in src/index.js, keyed by its source.
  const PATTERN_SAMPLES = {
    '^\\/app(\\/|$)': ['/app', '/app/', '/app/anything', '/app/venue/42/edit'],
    '^\\/signup$': ['/signup'],
    '^\\/checkin\\/.+': ['/checkin/ChIJabc-123_x', '/checkin/ChIJabc-123_x/'],
    '^\\/(?:f|flock)\\/\\d+$': ['/f/12', '/flock/12', '/f/12/'],
    '^\\/dm\\/\\d+$': ['/dm/9', '/dm/9/'],
    '^\\/reset-password$': ['/reset-password'],
  };

  // src/index.js's own normalisation, which it matches routes on: lowercase,
  // one slash at a time, no trailing slash.
  const routerPath = (raw) => {
    const lowered = String(raw || '/').toLowerCase().replace(/\/{2,}/g, '/');
    const trimmed = lowered.length > 1 ? lowered.replace(/\/+$/, '') : lowered;
    return trimmed || '/';
  };

  // Strict on purpose: a route written in a shape this cannot read fails here, so no
  // route reaches the site without its status checked.
  function declaredRoutes() {
    const src = read('src/index.js').replace(/\r\n/g, '\n');
    const block = (opening) => {
      const start = src.indexOf(opening);
      if (start === -1) throw new Error('src/index.js no longer has "' + opening + '"; teach this test where its routes went');
      return src.slice(start + opening.length, src.indexOf('\n];', start));
    };
    const exact = new Set();
    const prefixes = new Set();
    const pages = block('const PAGES = [');
    const tests = [...pages.matchAll(/^\s*test: \(p\) => (.+),$/gm)].map((m) => m[1]);
    const ids = [...pages.matchAll(/^\s*id: '([^']+)',$/gm)].map((m) => m[1]);
    if (tests.length !== ids.length) {
      throw new Error('src/index.js PAGES has ' + ids.length + ' pages (' + ids.join(', ') + ') and ' + tests.length
        + ' tests of the form "test: (p) => ...," on one line; this check reads only that form');
    }
    for (const test of tests) {
      for (const term of test.replace(/ && !isNativeShell$/, '').split(' || ')) {
        const is = /^p === '(\/[^']*)'$/.exec(term);
        const starts = /^p\.startsWith\('(\/[^']*)'\)$/.exec(term);
        // A page under one of a section's lists: /winter/<list>/<event>.
        const under = /^\/\^\\\/([a-z-]+)\\\/\[\^\/\]\+\\\/\.\/\.test\(p\)$/.exec(term);
        if (is) exact.add(is[1]);
        else if (starts) prefixes.add(starts[1]);
        else if (under) prefixes.add(`/${under[1]}/${{ winter: 'ice-festivals' }[under[1]]}/`);
        else throw new Error('src/index.js has a page test this check cannot read: ' + test);
      }
    }
    for (const m of src.matchAll(/\bpath === '(\/[^']*)'/g)) exact.add(m[1]);
    const patterns = [];
    for (const line of block('const APP_PATHS = [').split('\n')) {
      const code = line.trim();
      if (!code || code.startsWith('//')) continue;
      const literal = /^\/(.+?)\/,\s*(?:\/\/.*)?$/.exec(code);
      if (!literal) throw new Error('src/index.js APP_PATHS has a line this check cannot read: ' + code);
      patterns.push(new RegExp(literal[1]));
    }
    return { exact: [...exact], prefixes: [...prefixes], patterns };
  }

  // Each declared route at every spelling the router accepts for it.
  function routeSamples({ exact, prefixes, patterns }) {
    const samples = new Set();
    for (const route of exact) {
      samples.add(route);
      // The router forgives a trailing slash, and Pages answers one with a 308 to the
      // route.
      if (route !== '/' && !/\.[a-z]+$/.test(route)) samples.add(route + '/');
    }
    for (const prefix of prefixes) {
      samples.add(prefix + GOOD_TOKEN);
      samples.add(prefix + 'a/b');
    }
    expect(Object.keys(PATTERN_SAMPLES).sort()).toEqual(patterns.map((p) => p.source).sort());
    for (const pattern of patterns) {
      for (const sample of PATTERN_SAMPLES[pattern.source]) {
        expect([sample, pattern.test(routerPath(sample))]).toEqual([sample, true]);
        samples.add(sample);
      }
    }
    return [...samples];
  }

  let out;
  let files;
  // A day New Year's Eve's pages are up on.
  beforeEach(() => { jest.useFakeTimers('modern').setSystemTime(new Date('2026-12-24T17:00:00Z')); });
  afterEach(() => { jest.useRealTimers(); });
  beforeAll(() => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-cf-status-'));
    for (const file of build.servedFiles(path.join(ROOT, 'public'))) {
      fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
      fs.writeFileSync(path.join(out, file), '');
    }
    fs.writeFileSync(path.join(out, 'index.html'), SHELL);
    fs.writeFileSync(path.join(out, 'landing.html'), HOME);
    fs.mkdirSync(path.join(out, 'static', 'js'), { recursive: true });
    fs.writeFileSync(path.join(out, 'static', 'js', 'main.1a2b3c4d.js'), '');
    process.env.APPLE_TEAM_ID = fakeTeamId();
    try { build.finishOutput(out); } finally { delete process.env.APPLE_TEAM_ID; }
    files = new Set(build.servedFiles(out));
  });

  afterAll(() => {
    fs.rmSync(out, { recursive: true, force: true });
  });

  // Pages' asset server over that output. Every 404 it sends carries
  // no-store, whatever _headers says (handler.ts, after the headers rules).
  function assets(request, rewrites) {
    const u = new URL(request.url);
    const answer = build.pagesAnswer(u.pathname + u.search, { files, redirects: rewrites, method: request.method });
    if (answer.location) return new Response(null, { status: answer.status, headers: { Location: answer.location } });
    const headers = new Headers({ 'X-Served-File': answer.file || '' });
    if (answer.file) headers.set('Content-Type', answer.file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream');
    if (answer.status === 404) headers.set('Cache-Control', 'no-store');
    const body = answer.file && request.method !== 'HEAD' ? fs.readFileSync(path.join(out, answer.file)) : null;
    return new Response(body, { status: answer.status, headers });
  }

  // _routes.json matching, as wrangler's pages-dev-util.ts has it: /x also
  // matches /x/, and /x/* also matches /x.
  function routeRule(rule) {
    let r;
    if (rule === '/' || rule === '/*') r = rule;
    else if (rule.endsWith('/*')) r = rule.slice(0, -2) + '(/*)?';
    else if (rule.endsWith('/')) r = rule.slice(0, -1) + '(/)?';
    else if (rule.endsWith('*')) r = rule;
    else r = rule + '(/)?';
    return new RegExp('^' + r.replace(/\./g, '\\.').replace(/\*/g, '.*') + '$');
  }

  async function visit(target, { ua = UA.person, method = 'GET' } = {}) {
    const url = SITE + target;
    const pathname = new URL(url).pathname;
    const viaFunctions = !ROUTES.exclude.some((rule) => routeRule(rule).test(pathname))
      && ROUTES.include.some((rule) => routeRule(rule).test(pathname));
    if (!viaFunctions) return assets(new Request(url, { method }), REWRITES);
    const context = pagesContext(url, {
      method,
      headers: { 'User-Agent': ua },
      env: { ASSETS: { fetch: jest.fn(async (req) => assets(req, NO_REWRITES)) } },
      next: (c) => assets(c.request, NO_REWRITES),
    });
    const res = await middleware(context);
    await context.settled();
    return res;
  }

  // Follows redirects as a browser would, three at most.
  async function land(target, options) {
    let res = await visit(target, options);
    const hops = [];
    while (res.status >= 300 && res.status < 400 && hops.length < 3) {
      hops.push(res.headers.get('Location'));
      res = await visit(hops[hops.length - 1], options);
    }
    return { res, hops };
  }

  test('every route src/index.js declares answers 200 with a page, at every spelling its router accepts', async () => {
    const samples = routeSamples(declaredRoutes());
    for (const sample of samples) {
      const { res, hops } = await land(sample);
      expect([sample, res.status, res.headers.get('Content-Type')]).toEqual([sample, 200, 'text/html; charset=utf-8']);
      expect([sample, [SHELL, HOME].includes(await res.text())]).toEqual([sample, true]);
      // At most Pages' own move from /route/ to /route.
      expect([sample, hops.length <= 1]).toEqual([sample, true]);
    }
    // What the table reads today, so a reader can see the check has teeth.
    expect(samples).toEqual(expect.arrayContaining([
      '/', '/landing', '/index.html', '/about', '/research', '/how-it-works', '/flux', '/ai', '/venues', '/support', '/privacy',
      '/terms', '/guidelines', '/delete-account', '/pro', '/tap', '/admin/moderation', '/reset-password', '/verify-email',
      '/i', '/i/' + GOOD_TOKEN, '/tonight', '/tonight/' + GOOD_TOKEN, '/this-weekend', '/this-weekend/' + GOOD_TOKEN, '/things-to-do', '/things-to-do/' + GOOD_TOKEN, '/new-years-eve', '/new-years-eve/' + GOOD_TOKEN, '/new-years-day', '/new-years-day/' + GOOD_TOKEN, '/winter', '/winter/' + GOOD_TOKEN, '/winter/ice-festivals/' + GOOD_TOKEN, '/signup', '/app', '/app/anything', '/checkin/ChIJabc-123_x', '/f/12', '/flock/12', '/dm/9',
    ]));
  });

  test('every file the build serves answers as itself', async () => {
    expect(files.size).toBeGreaterThan(100);
    for (const file of files) {
      const { res, hops } = await land(file);
      if (file === '/404.html') {
        expect(res.status).toBe(404);
        continue;
      }
      expect([file, res.status]).toEqual([file, 200]);
      if (file === '/index.html') {
        // Pages moves /index.html to "/", which the middleware answers with the home page.
        expect([hops, res.headers.get('X-Served-File')]).toEqual([['/'], '/landing.html']);
      } else if (file.endsWith('.html')) {
        // A page at its clean URL: /about.html is /about.
        expect([file, hops, res.headers.get('X-Served-File')]).toEqual([file, [file.slice(0, -'.html'.length)], file]);
      } else {
        expect([file, hops, res.headers.get('X-Served-File')]).toEqual([file, [], file]);
      }
    }
    // The ones the site cannot do without, named.
    for (const file of ['/papers/flock-research-paper.pdf', '/.well-known/apple-app-site-association', '/llms.txt', '/robots.txt',
      '/sitemap.xml', '/manifest.json', '/favicon.ico', '/firebase-messaging-sw.js', '/bg-city.mp4', '/static/js/main.1a2b3c4d.js']) {
      expect([file, files.has(file)]).toEqual([file, true]);
    }
    // The paper's old addresses still move to it.
    expect((await land('/research/flock-research-paper.pdf')).hops).toEqual(['/papers/flock-research-paper.pdf']);
    expect((await land('/papers/flock-research-paper-full.pdf')).res.status).toBe(200);
  });

  test('anything else is a 404 that carries the app shell, so its not-found page still shows, and is never kept', async () => {
    const probes = [
      '/wp-login.php', '/.env', '/xmlrpc.php', '/.git/config', '/random-junk', '/wp-admin/', '/wp-includes/wlwmanifest.xml',
      '/phpinfo.php', '/config.json', '/.aws/credentials', '/server-status', '/index.php', '/login', '/admin', '/admin/',
      '/.well-known/security.txt', '/api/nonexistent', '/static/js/main.00000000.js', '/screenshots/never-published.avif',
      '/404', '/404.html', '/f', '/dm', '/checkin', '/flock', '/app.php', '/i.php',
    ];
    for (const probe of probes) {
      const { res, hops } = await land(probe);
      expect([probe, res.status, hops]).toEqual([probe, 404, []]);
      expect([probe, await res.text()]).toEqual([probe, SHELL]);
      expect([probe, res.headers.get('Cache-Control')]).toEqual([probe, 'no-store']);
    }
    // A spelling the router forgives but Pages cannot match (its files and rules are
    // case-sensitive) is a 404 as well.
    for (const variant of ['/PRIVACY', '/About', '/App/anything']) {
      const { res } = await land(variant);
      expect([variant, res.status, await res.text()]).toEqual([variant, 404, SHELL]);
    }
    // Anything but GET and HEAD is refused before a page is looked for.
    expect((await visit('/xmlrpc.php', { method: 'POST' })).status).toBe(405);
  });
});

describe('the demo relay signs CF-Connecting-IP and nothing a caller can write', () => {
  const DEMO = SITE + '/relay/public/demo/venues?lat=40.1&lng=-75.2';
  const signature = (ip, ts) => crypto.createHmac('sha256', process.env.RELAY_SIGNING_SECRET).update(ip + '.' + ts).digest('hex');
  const signedHeaders = (init) => Object.keys(init.headers).filter((k) => k.startsWith('x-flock-relay')).sort();

  test('CF-Connecting-IP wins over any X-Forwarded-For or X-Real-IP the caller sent', async () => {
    const { res } = await run(DEMO, {
      headers: {
        'User-Agent': UA.person,
        Accept: 'application/json',
        'CF-Connecting-IP': '203.0.113.7',
        'X-Forwarded-For': '198.51.100.88, 203.0.113.7',
        'X-Real-IP': '198.51.100.66',
        'X-Vercel-Forwarded-For': '198.51.100.99',
        'True-Client-IP': '198.51.100.77',
      },
    });
    expect(upstream).toHaveLength(1);
    const { url, init } = upstream[0];
    expect(url).toBe(relay.UPSTREAM + '/api/public/demo/venues?lat=40.1&lng=-75.2');
    // Accept, the relay's own User-Agent and the signature: no address header
    // the caller wrote goes upstream.
    expect(Object.keys(init.headers).sort()).toEqual(['Accept', 'User-Agent', 'x-flock-relay-ip', 'x-flock-relay-sig', 'x-flock-relay-ts']);
    expect(init.headers.Accept).toBe('application/json');
    expect(init.headers['x-flock-relay-ip']).toBe('203.0.113.7');
    expect(init.headers['x-flock-relay-sig']).toBe(signature('203.0.113.7', init.headers['x-flock-relay-ts']));
    expect(Math.abs(Number(init.headers['x-flock-relay-ts']) - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(2);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expectSecurityHeaders(res);
  });

  test('without CF-Connecting-IP nothing is signed, whatever address headers the caller sent', async () => {
    await run(DEMO, { headers: { 'X-Forwarded-For': '198.51.100.88', 'X-Real-IP': '198.51.100.66', 'X-Vercel-Forwarded-For': '198.51.100.99' } });
    expect(upstream).toHaveLength(1);
    expect(signedHeaders(upstream[0].init)).toEqual([]);
  });

  test('an unparseable CF-Connecting-IP is not signed; an IPv6 one is', async () => {
    await run(DEMO, { headers: { 'CF-Connecting-IP': 'unknown', 'X-Forwarded-For': '198.51.100.88' } });
    expect(signedHeaders(upstream[0].init)).toEqual([]);
    await run(DEMO, { headers: { 'CF-Connecting-IP': '2001:db8::7' } });
    const { init } = upstream[1];
    expect(init.headers['x-flock-relay-ip']).toBe('2001:db8::7');
    expect(init.headers['x-flock-relay-sig']).toBe(signature('2001:db8::7', init.headers['x-flock-relay-ts']));
  });

  test('GET only, the two demo paths only, and /api/demo-relay is the same relay', async () => {
    let { res } = await run(SITE + '/relay/public/demo/venues', { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.7' } });
    expect([res.status, res.headers.get('Allow')]).toEqual([405, 'GET']);
    expectSecurityHeaders(res);
    for (const route of ['/relay/public/secret/admin', '/relay/public', '/relay/public/', '/relay/public/demo']) {
      ({ res } = await run(SITE + route));
      expect([route, res.status, await res.json()]).toEqual([route, 404, { error: 'Not found' }]);
    }
    expect(upstream).toEqual([]);

    await run(SITE + '/relay/public/demo/venue/ChIJabc-123_x?localHour=9', { headers: { 'CF-Connecting-IP': '203.0.113.7' } });
    expect(upstream[0].url).toBe(relay.UPSTREAM + '/api/public/demo/venue/ChIJabc-123_x?localHour=9');

    ({ res } = await run(SITE + '/api/demo-relay?path=demo/venues&lat=1', {
      headers: { 'CF-Connecting-IP': '203.0.113.9', 'X-Forwarded-For': '198.51.100.88' },
      next: (c) => demoRelayFunction.onRequest(c),
    }));
    expect(res.status).toBe(200);
    expect(upstream[1].url).toBe(relay.UPSTREAM + '/api/public/demo/venues?lat=1');
    expect(upstream[1].init.headers['x-flock-relay-ip']).toBe('203.0.113.9');
  });

  test('a 429 and its Retry-After come back unchanged', async () => {
    backend = () => json(429, { error: 'The demo cannot answer right now. The full thing is in the app.' }, { 'Retry-After': '60' });
    const { res } = await run(DEMO, { headers: { 'CF-Connecting-IP': '203.0.113.7' } });
    expect([res.status, res.headers.get('Retry-After'), res.headers.get('Cache-Control')]).toEqual([429, '60', 'private, no-store']);
  });
});

describe('the app-site-association function', () => {
  test('/api/apple-app-site-association answers the bytes the build writes as a file', async () => {
    process.env.APPLE_TEAM_ID = fakeTeamId();
    const { res } = await run(SITE + '/api/apple-app-site-association', { next: (c) => appSiteAssociationFunction.onRequest(c) });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(await res.text()).toBe(build.appSiteAssociation());
    expectSecurityHeaders(res);
  });

  test('the file hands the iPhone app /i/ links and never /w/ ones', () => {
    process.env.APPLE_TEAM_ID = fakeTeamId();
    const { components } = JSON.parse(build.appSiteAssociation()).applinks.details[0];
    const pattern = (c) => new RegExp('^' + c['/'].split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    const claiming = (at) => components.filter((c) => !c.exclude && pattern(c).test(at)).map((c) => c['/']);
    expect(claiming('/i/' + GOOD_TOKEN)).toEqual(['/i/*']);
    // A plan started on the website has no account behind it, and the app cannot answer one.
    for (const at of ['/w/' + GOOD_TOKEN, '/w/', '/w', '/start', '/claim']) expect([at, claiming(at)]).toEqual([at, []]);
    expect(components.map((c) => c['/']).filter((p) => /^\/w(\/|\*|$)/.test(p))).toEqual([]);
    expect(read('api/apple-app-site-association.js')).not.toMatch(/['"]\/w[/*'"]/);
  });

  test('without a Team ID it says so with an uncached 503', async () => {
    const { res } = await run(SITE + '/api/apple-app-site-association', { next: (c) => appSiteAssociationFunction.onRequest(c) });
    expect([res.status, res.headers.get('Cache-Control')]).toEqual([503, 'no-store']);
    expect((await res.json()).error).toMatch(/APPLE_TEAM_ID/);
  });
});

describe('the share-card proxy draws only signed cards', () => {
  const CARD = { n: 'Friday Tacos', w: 'Fri, Oct 9 at 9:00 PM EDT', g: '4' };
  const sign = (secret, { n, w, g }) => crypto.createHmac('sha256', secret).update(n + '\n' + w + '\n' + g).digest('base64url').slice(0, 22);
  const cardUrl = (card, s) => SITE + '/api/invite-og?' + new URLSearchParams(s === undefined ? card : { ...card, s });
  const rendererUrl = (query) => 'https://api.flockcorp.com/api/og/invite?' + new URLSearchParams(query);
  const og = (url, env, options = {}) => run(url, {
    headers: { 'User-Agent': UA.imessage }, env, next: (c) => inviteOgFunction.onRequest(c), ...options,
  });
  const expectBanner = async (res) => {
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await bytes(res)).equals(BANNER)).toBe(true);
  };

  test('without an OG_CARD_SECRET of 32 characters every card is the static banner, and nothing goes upstream', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    for (const env of [{}, { OG_CARD_SECRET: 'short-secret' }, { OG_CARD_SECRET: ' '.repeat(40) }]) {
      const { res } = await og(cardUrl(CARD, 'A'.repeat(22)), env);
      await expectBanner(res);
      expectSecurityHeaders(res);
    }
    // Correctly signed with a secret one character short, trimmed or not:
    // the length alone refuses it.
    for (const secret of ['k'.repeat(31), ' ' + 'k'.repeat(31) + '\n', crypto.randomBytes(23).toString('base64url')]) {
      const { res } = await og(cardUrl(CARD, sign(secret.trim(), CARD)), { OG_CARD_SECRET: secret });
      await expectBanner(res);
    }
    expect(upstream).toEqual([]);
    quiet.mockRestore();
  });

  test('32 characters is enough, the floor the signer and the backend use', async () => {
    expect(MIN_SECRET).toBe(32);
    expect(preview.OG_CARD_SECRET_MIN).toBe(MIN_SECRET);
    const secret = 'k'.repeat(32);
    const { res } = await og(cardUrl(CARD, sign(secret, CARD)), { OG_CARD_SECRET: secret });
    expect(upstream.map((u) => u.url)).toEqual([rendererUrl({ ...CARD, s: sign(secret, CARD) })]);
    expect((await bytes(res)).equals(CARD_PNG)).toBe(true);
  });

  test('a secret that is set but short is named by its length once, never by its value', () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.isolateModules(() => {
      const { cardSecret } = require('../../functions/_lib/card-signature.js');
      expect(cardSecret({ OG_CARD_SECRET: 'k'.repeat(31) })).toBe('');
      expect(cardSecret({ OG_CARD_SECRET: 'k'.repeat(31) })).toBe('');
      expect(cardSecret({})).toBe('');
      expect(cardSecret(undefined)).toBe('');
      expect(cardSecret({ OG_CARD_SECRET: ' ' + 'k'.repeat(32) + '\n' })).toBe('k'.repeat(32));
    });
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(quiet.mock.calls[0].join(' ')).toContain('31 characters');
    expect(quiet.mock.calls[0].join(' ')).not.toContain('k'.repeat(31));
    quiet.mockRestore();
  });

  test('the signature the preview page puts in og:image is the one this Function draws', async () => {
    // The signer (api/invite-preview.js, reading process.env) and this check
    // (reading the Function's env) hold the same secret on Pages.
    const secret = crypto.randomBytes(32).toString('base64url');
    process.env.OG_CARD_SECRET = secret;
    try {
      const { res: page } = await run(SITE + '/i/' + GOOD_TOKEN, { headers: { 'User-Agent': UA.imessage } });
      const html = await page.text();
      const image = /<meta property="og:image" content="([^"]+)">/.exec(html)[1].replace(/&amp;/g, '&');
      const card = new URL(image).searchParams;
      expect([...card.keys()]).toEqual(['n', 'w', 'g', 's']);
      expect(card.get('s')).toBe(sign(secret, { n: card.get('n'), w: card.get('w'), g: card.get('g') }));
      expect(image.startsWith(SITE + '/api/invite-og?')).toBe(true);

      upstream.length = 0;
      const { res } = await og(image, { OG_CARD_SECRET: secret });
      expect(upstream.map((u) => u.url)).toEqual([rendererUrl(Object.fromEntries(card))]);
      expect((await bytes(res)).equals(CARD_PNG)).toBe(true);
    } finally {
      delete process.env.OG_CARD_SECRET;
    }
  });

  test('a signed card is drawn once by the backend and then served from the edge', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const s = sign(secret, CARD);
    // The secret is trimmed on both sides, as pasted values often carry a newline.
    const env = { OG_CARD_SECRET: ' ' + secret + '\n' };
    let { res } = await og(cardUrl(CARD, s), env);
    expect(upstream.map((u) => u.url)).toEqual([rendererUrl({ ...CARD, s })]);
    expect(upstream[0].init.headers.Accept).toBe('image/png');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe(BROWSER_CACHE);
    expect((await bytes(res)).equals(CARD_PNG)).toBe(true);
    expectSecurityHeaders(res);
    // Every input is in the URL, so the copy is kept for thirty days.
    const [stored] = [...global.caches.default.store.values()];
    expect(new Headers(stored.headers).get('Cache-Control')).toBe('public, max-age=2592000');

    ({ res } = await og(cardUrl(CARD, s), env));
    expect(upstream).toHaveLength(1);
    expect((await bytes(res)).equals(CARD_PNG)).toBe(true);
  });

  test('the caller cannot choose what is drawn: the renderer gets exactly the signed n, w, g and s', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const s = sign(secret, CARD);
    const env = { OG_CARD_SECRET: secret };
    // Repeated fields and extra parameters: the first n, w, g and s are the
    // card that was signed, and nothing else the caller wrote goes upstream.
    let { res } = await og(cardUrl(CARD, s) + '&n=Other&x=1', env);
    expect(upstream.map((u) => u.url)).toEqual([rendererUrl({ ...CARD, s })]);
    expect((await bytes(res)).equals(CARD_PNG)).toBe(true);

    upstream.length = 0;
    global.caches = { default: memoryCache() };
    const reordered = SITE + '/api/invite-og?' + new URLSearchParams([['s', s], ['g', CARD.g], ['ref', 'x'], ['w', CARD.w], ['n', CARD.n]]);
    ({ res } = await og(reordered, env));
    expect(upstream.map((u) => u.url)).toEqual([rendererUrl({ ...CARD, s })]);
    expect((await bytes(res)).equals(CARD_PNG)).toBe(true);
  });

  test('a HEAD of a signed card fills the edge copy the GET then uses: one render', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const s = sign(secret, CARD);
    const env = { OG_CARD_SECRET: secret };
    let { res } = await og(cardUrl(CARD, s), env, { method: 'HEAD' });
    expect([res.status, res.headers.get('Content-Type')]).toEqual([200, 'image/png']);
    expect(upstream).toHaveLength(1);
    // The renderer is always asked with GET, so the copy is the whole image.
    expect(upstream[0].init.method).toBeUndefined();
    ({ res } = await og(cardUrl(CARD, s), env));
    expect(upstream).toHaveLength(1);
    expect((await bytes(res)).equals(CARD_PNG)).toBe(true);
  });

  test('fetches of one uncached card that arrive together make one render', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const s = sign(secret, CARD);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    backend = async (u) => { await gate; return railway(u); };
    const pending = ['GET', 'HEAD', 'GET', 'GET'].map((method) => og(cardUrl(CARD, s), { OG_CARD_SECRET: secret }, { method }));
    await until(() => upstream.length === 1);
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    release();
    const answers = await Promise.all(pending);
    for (const { res } of answers) expect([res.status, res.headers.get('Content-Type')]).toEqual([200, 'image/png']);
    expect((await bytes(answers[0].res)).equals(CARD_PNG)).toBe(true);
    expect(upstream).toHaveLength(1);
  });

  test('junk parameters on a signed card are an edge-cache hit, not another render', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const s = sign(secret, CARD);
    const env = { OG_CARD_SECRET: secret };
    await og(cardUrl(CARD, s), env);
    expect(upstream).toHaveLength(1);
    const variants = [
      cardUrl(CARD, s) + '&utm_source=imessage',
      cardUrl(CARD, s) + '&x=1&y=2',
      cardUrl(CARD, s) + '&n=Other&s=' + 'A'.repeat(22),
      SITE + '/api/invite-og?' + new URLSearchParams([['s', s], ['g', CARD.g], ['w', CARD.w], ['n', CARD.n], ['cb', '123']]),
    ];
    for (const url of variants) {
      const { res } = await og(url, env);
      expect([url, res.status, (await bytes(res)).equals(CARD_PNG)]).toEqual([url, 200, true]);
    }
    expect(upstream).toHaveLength(1);
    expect(global.caches.default.store.size).toBe(1);
  });

  test('a tampered, truncated or foreign signature gets the banner without a backend call', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const s = sign(secret, CARD);
    const forged = [
      cardUrl({ ...CARD, g: '5' }, s),
      cardUrl({ ...CARD, n: 'Friday Tacos!' }, s),
      cardUrl(CARD),
      cardUrl(CARD, s.slice(0, 21)),
      cardUrl(CARD, s + 'A'),
      cardUrl(CARD, sign(crypto.randomBytes(32).toString('base64url'), CARD)),
    ];
    for (const url of forged) {
      const { res } = await og(url, { OG_CARD_SECRET: secret });
      await expectBanner(res);
    }
    expect(upstream).toEqual([]);
  });

  test('a refused, failed or wrong-typed render is the banner and is not kept', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    const secret = crypto.randomBytes(32).toString('base64url');
    const s = sign(secret, CARD);
    const failures = [
      () => json(403, { error: 'This card is not signed.' }),
      () => new Response('down', { status: 503 }),
      () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
      () => { throw Object.assign(new Error('connect ECONNREFUSED'), { name: 'TypeError' }); },
    ];
    for (const failure of failures) {
      upstream.length = 0;
      backend = failure;
      for (let i = 0; i < 2; i++) await expectBanner((await og(cardUrl(CARD, s), { OG_CARD_SECRET: secret })).res);
      // Not kept, so a later fetch of the same URL can still get the card.
      expect(upstream).toHaveLength(2);
    }
    expect(global.caches.default.store.size).toBe(0);
    const logged = quiet.mock.calls.flat().join(' ');
    expect(logged).not.toContain(s);
    expect(logged).not.toContain('Tacos');
    quiet.mockRestore();
  });

  test('a renderer slower than four seconds gets the banner', async () => {
    const timers = jest.spyOn(global, 'setTimeout');
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    backend = (u, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    });
    const secret = crypto.randomBytes(32).toString('base64url');
    const context = pagesContext(cardUrl(CARD, sign(secret, CARD)), {
      env: { OG_CARD_SECRET: secret }, next: (c) => inviteOgFunction.onRequest(c),
    });
    const pending = middleware(context);
    await until(() => upstream.length === 1);
    const deadline = timers.mock.calls.find(([, ms]) => ms === 4000);
    expect(deadline).toBeDefined();
    deadline[0]();
    await expectBanner(await pending);
    expect(quiet.mock.calls.flat().join(' ')).toContain('AbortError');
    timers.mockRestore();
    quiet.mockRestore();
  });

  test('only GET and HEAD', async () => {
    const { res } = await og(cardUrl(CARD, 'A'.repeat(22)), {}, { method: 'POST' });
    expect([res.status, res.headers.get('Allow')]).toEqual([405, 'GET, HEAD']);
  });

  test('the Function\'s check is the backend\'s: HMAC-SHA256 over name, when and going, base64url, 22 characters', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    // Built from code points so this file stays pure ASCII.
    const eAcute = String.fromCharCode(0xe9);
    const aAcute = String.fromCharCode(0xe1);
    const taco = String.fromCodePoint(0x1f32e);
    const cards = [
      CARD,
      { n: 'Caf' + eAcute + ' Ol' + eAcute, w: 'S' + aAcute + 'b, 12 de oct', g: '12' },
      { n: taco + ' Night', w: '', g: '0' },
      { n: '', w: '', g: '' },
      { n: 'a&b=c?d', w: 'x+y z', g: '999' },
    ];
    for (const card of cards) {
      expect([card.n, await cardSignature(secret, card.n, card.w, card.g)]).toEqual([card.n, sign(secret, card)]);
    }
    // A second secret is a second key, never the first one reused.
    const other = crypto.randomBytes(32).toString('base64url');
    expect(await cardSignature(other, CARD.n, CARD.w, CARD.g)).toBe(sign(other, CARD));
    // A fixed vector, pinned for the signer in inviteShareCard.test.js too.
    expect(await cardSignature('k'.repeat(43), 'Friday dinner', 'Fri 8:00 PM', '3 going')).toBe('vY2GCt-sA90cCCipNMEOKC');
    expect(preview.cardSignature('k'.repeat(43), 'Friday dinner', 'Fri 8:00 PM', '3 going')).toBe('vY2GCt-sA90cCCipNMEOKC');
    expect(sameSignature('abc', 'abc')).toBe(true);
    expect(sameSignature('abc', 'abd')).toBe(false);
    expect(sameSignature('abc', 'abcd')).toBe(false);
    expect(sameSignature(undefined, 'abc')).toBe(false);
  });
});

describe('byte ranges on the background video', () => {
  const BODY = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
  const VIDEO_CACHE = 'public, max-age=86400, stale-while-revalidate=604800';
  const file = (extra = {}) => new Response(BODY, {
    headers: { 'Content-Type': 'video/mp4', 'Cache-Control': VIDEO_CACHE, ETag: '"v1"', ...extra },
  });
  const ask = (range, method = 'GET') => new Request(SITE + '/bg-city.mp4', { method, headers: range ? { Range: range } : {} });

  test('a single range is a 206 cut from the file, keeping the file\'s own headers', async () => {
    const res = await withByteRanges(ask('bytes=0-1'), file({ 'Content-Encoding': 'identity' }));
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 0-1/1000');
    expect(res.headers.get('Content-Length')).toBe('2');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Cache-Control')).toBe(VIDEO_CACHE);
    expect(res.headers.get('ETag')).toBe('"v1"');
    expect(res.headers.get('Content-Encoding')).toBeNull();
    expect((await bytes(res)).equals(BODY.subarray(0, 2))).toBe(true);
  });

  test('open-ended, suffix and overlong ranges', async () => {
    const cases = [
      ['bytes=990-', 'bytes 990-999/1000', BODY.subarray(990)],
      ['bytes=-100', 'bytes 900-999/1000', BODY.subarray(900)],
      ['bytes=-5000', 'bytes 0-999/1000', BODY],
      ['bytes=500-99999', 'bytes 500-999/1000', BODY.subarray(500)],
      [' bytes=7-7 ', 'bytes 7-7/1000', BODY.subarray(7, 8)],
    ];
    for (const [range, contentRange, expected] of cases) {
      const res = await withByteRanges(ask(range), file());
      expect([range, res.status, res.headers.get('Content-Range')]).toEqual([range, 206, contentRange]);
      expect([range, (await bytes(res)).equals(expected)]).toEqual([range, true]);
    }
  });

  test('a range that starts past the end is a 416 that names the size', async () => {
    for (const range of ['bytes=1000-', 'bytes=5000-6000', 'bytes=-0', 'bytes=5-2']) {
      const res = await withByteRanges(ask(range), file());
      expect([range, res.status, res.headers.get('Content-Range')]).toEqual([range, 416, 'bytes */1000']);
      expect(await res.text()).toBe('');
    }
  });

  test('no range, HEAD, or a range it does not handle: the whole file', async () => {
    let res = await withByteRanges(ask(), file());
    expect([res.status, res.headers.get('Accept-Ranges')]).toEqual([200, 'bytes']);
    expect((await bytes(res)).equals(BODY)).toBe(true);
    res = await withByteRanges(ask('bytes=0-1', 'HEAD'), file());
    expect([res.status, res.headers.get('Accept-Ranges')]).toEqual([200, 'bytes']);
    for (const range of ['bytes=0-1,5-6', 'items=0-1', 'bytes=-', 'bytes=a-b']) {
      res = await withByteRanges(ask(range), file());
      expect([range, res.status]).toEqual([range, 200]);
      expect((await bytes(res)).equals(BODY)).toBe(true);
    }
  });

  test('an answer Pages already made partial, conditional or missing passes straight through', async () => {
    for (const status of [206, 304, 404]) {
      for (const range of ['bytes=0-1', undefined]) {
        const answer = new Response(status === 304 ? null : 'x', { status });
        expect([status, range, (await withByteRanges(ask(range), answer)) === answer]).toEqual([status, range, true]);
      }
    }
  });

  test('/bg-city.mp4 through the middleware: Safari\'s first probe gets bytes 0-1 of the real file', async () => {
    const { context, res } = await run(SITE + '/bg-city.mp4', {
      headers: { Range: 'bytes=0-1', 'User-Agent': UA.safari },
      next: async () => new Response(VIDEO, { headers: { 'Content-Type': 'video/mp4', 'Cache-Control': VIDEO_CACHE } }),
    });
    expect(context.next).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 0-1/' + VIDEO.length);
    expect(res.headers.get('Cache-Control')).toBe(VIDEO_CACHE);
    expect((await bytes(res)).equals(VIDEO.subarray(0, 2))).toBe(true);
  });
});

describe('the edge cache keeps what Vercel\'s CDN kept, and nothing else', () => {
  const KEY = SITE + '/__edge-cache/test';
  const answer = (status, cacheControl, extra = {}) => () => new Response('body ' + status, {
    status, headers: cacheControl ? { 'Cache-Control': cacheControl, ...extra } : extra,
  });

  test('a 200 with s-maxage is kept for that long and comes back with its own headers', async () => {
    const produce = jest.fn(answer(200, 'public, max-age=0, s-maxage=600, stale-while-revalidate=3600', { Vary: 'User-Agent', 'X-Robots-Tag': 'noindex' }));
    let context = pagesContext(SITE + '/x');
    const first = await edgeCached(context, KEY, produce);
    await context.settled();
    expect(await first.text()).toBe('body 200');
    const stored = new Headers(global.caches.default.store.get(KEY).headers);
    expect(stored.get('Cache-Control')).toBe('public, max-age=600');
    expect(stored.get('Vary')).toBeNull();

    context = pagesContext(SITE + '/x');
    const second = await edgeCached(context, KEY, produce);
    expect(produce).toHaveBeenCalledTimes(1);
    expect(await second.text()).toBe('body 200');
    expect(second.headers.get('Cache-Control')).toBe('public, max-age=0, s-maxage=600, stale-while-revalidate=3600');
    expect(second.headers.get('Vary')).toBe('User-Agent');
    expect(second.headers.get('X-Robots-Tag')).toBe('noindex');
    expect([...second.headers.keys()].filter((name) => name.startsWith('x-flock'))).toEqual([]);
  });

  test('no-store, no s-maxage, s-maxage=0 and anything but a 200 are never kept', async () => {
    const makers = [
      answer(200, 'private, no-store, max-age=0'),
      answer(200, 'public, max-age=3600'),
      answer(200, 'public, s-maxage=0'),
      answer(200, undefined),
      answer(404, 'public, s-maxage=600'),
      answer(503, 'public, max-age=0, s-maxage=600'),
    ];
    for (const make of makers) {
      const context = pagesContext(SITE + '/x');
      await edgeCached(context, KEY, make);
      await context.settled();
    }
    expect(global.caches.default.put).not.toHaveBeenCalled();
  });

  test('a HEAD miss fills the cache with the full GET answer; other methods never touch it', async () => {
    const produce = jest.fn(answer(200, 'public, s-maxage=600'));
    const call = async (method) => {
      const context = pagesContext(SITE + '/x', { method });
      const res = await edgeCached(context, KEY, produce);
      await context.settled();
      return res;
    };
    expect((await call('HEAD')).status).toBe(200);
    expect(global.caches.default.store.size).toBe(1);
    expect(global.caches.default.store.get(KEY).body.toString()).toBe('body 200');
    expect(await (await call('GET')).text()).toBe('body 200');
    await call('HEAD');
    expect(produce).toHaveBeenCalledTimes(1);
    const matches = global.caches.default.match.mock.calls.length;
    await call('POST');
    expect(produce).toHaveBeenCalledTimes(2);
    expect(global.caches.default.match.mock.calls.length).toBe(matches);
  });

  test('an answer with no body is never kept, so a HEAD-only answer cannot stand in for a GET', async () => {
    const context = pagesContext(SITE + '/x', { method: 'HEAD' });
    await edgeCached(context, KEY, async () => new Response(null, { status: 200, headers: { 'Cache-Control': 'public, s-maxage=600' } }));
    await context.settled();
    expect(global.caches.default.put).not.toHaveBeenCalled();
  });

  // Starts one miss for KEY per method, all at once, and holds the single
  // produce until every one of them is waiting on it.
  async function together(methods, make) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const produce = jest.fn(async () => { await gate; return make(); });
    const contexts = methods.map((method) => pagesContext(SITE + '/x', { method }));
    const looked = global.caches.default.match.mock.calls.length + methods.length;
    const pending = contexts.map((context) => edgeCached(context, KEY, produce).then(
      (res) => ({ res }),
      (error) => ({ error }),
    ));
    await until(() => global.caches.default.match.mock.calls.length === looked);
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
    release();
    const results = await Promise.all(pending);
    await Promise.all(contexts.map((context) => context.settled()));
    return { produce, contexts, results };
  }

  test('misses that arrive together share one produce, and each caller gets its own copy', async () => {
    const { produce, contexts, results } = await together(['GET', 'HEAD', 'GET', 'GET'],
      answer(200, 'public, max-age=0, s-maxage=600', { 'X-Robots-Tag': 'noindex' }));
    expect(produce).toHaveBeenCalledTimes(1);
    for (const { res } of results) {
      expect([res.status, res.headers.get('X-Robots-Tag'), await res.text()]).toEqual([200, 'noindex', 'body 200']);
    }
    expect(global.caches.default.put).toHaveBeenCalledTimes(1);
    // The request that produced it hands the shared work (and the put) to
    // waitUntil, so its client leaving cannot strand the ones waiting.
    expect(contexts.map((context) => context.waitUntil.mock.calls.length).sort()).toEqual([0, 0, 0, 2]);
  });

  test('an answer that is not kept is shared only with the callers already waiting', async () => {
    const first = await together(['GET', 'GET', 'HEAD'], answer(200, 'private, no-store'));
    expect(first.produce).toHaveBeenCalledTimes(1);
    for (const { res } of first.results) expect(await res.text()).toBe('body 200');
    const second = await together(['GET'], answer(200, 'private, no-store'));
    expect(second.produce).toHaveBeenCalledTimes(1);
    expect(global.caches.default.put).not.toHaveBeenCalled();
  });

  test('a produce that fails fails every caller waiting on it, and the next miss tries again', async () => {
    const { produce, results } = await together(['GET', 'GET', 'HEAD'], () => { throw new Error('backend down'); });
    expect(produce).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.error && r.error.message)).toEqual(['backend down', 'backend down', 'backend down']);
    const again = await together(['GET'], answer(200, 'public, s-maxage=600'));
    expect(again.produce).toHaveBeenCalledTimes(1);
    expect(await again.results[0].res.text()).toBe('body 200');
  });

  test('different keys never share an answer', async () => {
    const produce = jest.fn(async (n) => new Response('body ' + n, { headers: { 'Cache-Control': 'private, no-store' } }));
    const [a, b] = await Promise.all([
      edgeCached(pagesContext(SITE + '/x'), SITE + '/__edge-cache/a', () => produce('a')),
      edgeCached(pagesContext(SITE + '/x'), SITE + '/__edge-cache/b', () => produce('b')),
    ]);
    expect([await a.text(), await b.text()]).toEqual(['body a', 'body b']);
    expect(produce).toHaveBeenCalledTimes(2);
  });
});

describe('startup warms the time zone data a preview formats with', () => {
  // A cold Intl.DateTimeFormat for the preview's zone costs more CPU than the
  // Free plan gives a request; loading the Functions pays it instead.
  test('loading the Functions builds both of the preview\'s formatters before any request', () => {
    const zoneName = /const DISPLAY_TZ = '([^']+)';/.exec(read('api/invite-preview.js'))[1];
    const RealFormat = Intl.DateTimeFormat;
    const seen = [];
    const spy = jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locale, options) {
      seen.push({ locale, ...options });
      return new RealFormat(locale, options);
    });
    try {
      jest.isolateModules(() => {
        require('../../functions/_lib/handlers.js');
      });
    } finally {
      spy.mockRestore();
    }
    const zone = seen.filter((o) => o.timeZone === zoneName && o.locale === 'en-US');
    // The day ("Fri, Oct 9") and the time with its zone name ("9:00 PM EDT"),
    // exactly as whenLabel builds them for a request.
    expect(zone.some((o) => o.weekday === 'short' && o.month === 'short')).toBe(true);
    expect(zone.some((o) => o.hour === 'numeric' && o.timeZoneName === 'short')).toBe(true);
  });
});

describe('the node adapter runs an api/ handler unchanged', () => {
  test('statusCode, setHeader, getHeader, removeHeader and end become a Response', async () => {
    const res = await runNodeHandler((req, r) => {
      r.statusCode = 201;
      r.setHeader('X-One', 'a');
      r.setHeader('X-List', ['b', 'c']);
      r.setHeader('X-Gone', 'd');
      r.removeHeader('X-Gone');
      expect(r.getHeader('x-one')).toBe('a');
      expect(r.getHeader('X-Missing')).toBeUndefined();
      r.end('hello ' + req.url);
      r.end('a second end is ignored');
    }, { method: 'GET', url: '/api/x?y=1', query: { y: '1' }, headers: {} });
    expect(res.status).toBe(201);
    expect(res.headers.get('X-List')).toBe('b, c');
    expect(res.headers.get('X-Gone')).toBeNull();
    expect(await res.text()).toBe('hello /api/x?y=1');
  });

  test('status().json(), Buffer bodies, and a handler that returns without ending', async () => {
    let res = await runNodeHandler((req, r) => r.status(503).json({ error: 'x' }), {});
    expect([res.status, res.headers.get('Content-Type'), await res.text()]).toEqual([503, 'application/json; charset=utf-8', '{"error":"x"}']);
    res = await runNodeHandler((req, r) => {
      r.setHeader('Content-Type', 'application/json');
      r.status(200).json([1]);
    }, {});
    expect(res.headers.get('Content-Type')).toBe('application/json');
    res = await runNodeHandler((req, r) => r.end(Buffer.from([1, 2, 3])), {});
    expect((await bytes(res)).equals(Buffer.from([1, 2, 3]))).toBe(true);
    res = await runNodeHandler(async (req, r) => { r.statusCode = 204; }, {});
    expect([res.status, await res.text()]).toEqual([204, '']);
  });

  test('a handler that throws rejects, which hands the request to the static fallback', async () => {
    await expect(runNodeHandler(() => { throw new Error('boom'); }, {})).rejects.toThrow('boom');
    await expect(runNodeHandler(async () => { throw new Error('later'); }, {})).rejects.toThrow('later');
  });
});

// Follow-ups from the second review.
describe('card lifetime at the edge and a failing cache', () => {
  test('a card keeps the route\'s shorter lifetime, and an ordinary card keeps thirty days', async () => {
    const { cardCacheControl } = inviteOgFunction;
    expect(cardCacheControl('public, max-age=31536000, immutable')).toBe('public, max-age=86400, s-maxage=2592000');
    expect(cardCacheControl(null)).toBe('public, max-age=86400, s-maxage=2592000');
    expect(cardCacheControl('public, max-age=3600')).toBe('public, max-age=3600, s-maxage=3600');
  });

  test('the cache lookup is guarded, so a cache failure is a miss', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'functions', '_lib', 'edge-cache.js'), 'utf8');
    expect(src).toMatch(/try \{ hit = await caches\.default\.match\(cacheKey\); \} catch \(_\) \{ hit = null; \}/);
    expect(src).not.toMatch(/const hit = await caches\.default\.match/);
  });
});
