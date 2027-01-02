// `npm run build:cloudflare`: the Cloudflare Pages build command.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CONFIG = path.join(ROOT, 'cloudflare');

// Pages default for every static response
// (developers.cloudflare.com/pages/configuration/serving-pages/), with the value
// vercel.json sets.
const PAGES_DEFAULT_ONLY = new Set(['referrer-policy']);

// Past either _headers limit Pages does not fail the deploy: it skips the long line, or
// every rule after the hundredth, and the site quietly loses those headers.
const MAX_HEADER_RULES = 100;
const MAX_HEADER_LINE = 2000;
const MAX_ROUTE_RULES = 100;
const MAX_ROUTE_LENGTH = 100;

// react-scripts/config/paths.js resolves BUILD_PATH against the app directory.
function outputDir(env) {
  return path.resolve(ROOT, env.BUILD_PATH || 'build');
}

function checkHeaders(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  const rules = lines.filter((line) => /^(\S+:\/\/|\/)/.test(line));
  if (rules.length > MAX_HEADER_RULES) {
    throw new Error('_headers has ' + rules.length + ' rules; Pages reads at most ' + MAX_HEADER_RULES);
  }
  const long = lines.find((line) => line.length > MAX_HEADER_LINE);
  if (long) throw new Error('_headers has a line over ' + MAX_HEADER_LINE + ' characters: ' + long.slice(0, 60));
  return rules.length;
}

// A text input of the build, with \r\n folded to \n.
const textOf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function headersFile() {
  const { headers } = JSON.parse(fs.readFileSync(path.join(CONFIG, 'security-headers.json'), 'utf8'));
  const block = ['/*'];
  for (const [name, value] of headers) {
    if (!PAGES_DEFAULT_ONLY.has(name.toLowerCase())) block.push('  ' + name + ': ' + value);
  }
  const text = block.join('\n') + '\n\n' + textOf(path.join(CONFIG, '_headers'));
  checkHeaders(text);
  return text;
}

function checkRoutes(routes) {
  const include = Array.isArray(routes.include) ? routes.include : [];
  const exclude = Array.isArray(routes.exclude) ? routes.exclude : [];
  if (routes.version !== 1 || include.length < 1 || include.length + exclude.length > MAX_ROUTE_RULES) {
    throw new Error('_routes.json is outside Pages limits');
  }
  if ([...include, ...exclude].some((rule) => rule.length > MAX_ROUTE_LENGTH)) {
    throw new Error('_routes.json has a rule over ' + MAX_ROUTE_LENGTH + ' characters');
  }
}

// The handler's own body, byte for byte, so the file and the function cannot disagree.
function appSiteAssociation() {
  const handler = require(path.join(ROOT, 'api', 'apple-app-site-association.js'));
  let status = 200;
  let body = '';
  const res = {
    setHeader() {},
    status(code) { status = code; return this; },
    json(value) { body = JSON.stringify(value); return this; },
  };
  handler({ method: 'GET', headers: {} }, res);
  if (status !== 200) throw new Error('APPLE_TEAM_ID is unset or not a ten character Apple Team ID: ' + body);
  return body;
}

function filesUnder(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) filesUnder(full, found);
    else found.push(full);
  }
  return found;
}

// The marketing routes whose page chunk is named in src/index.js, so its
// hashed file can be found in asset-manifest.json after every build.
const ROUTE_CHUNKS = [
  { route: '/', chunk: 'landing' },
  { route: '/how-it-works', chunk: 'howitworks' },
  { route: '/flux', chunk: 'flux' },
  { route: '/ai', chunk: 'aipage' },
  { route: '/venues', chunk: 'venuespage' },
];

// The routes with a copy of the shell to themselves (APP_ROUTES) whose first chunk is named in
// src/index.js. The copy asks for the chunk with the HTML. /i's copy also answers /i/<token>
// and /w/<token>, and /plan's answers /plan/<place id> (functions/_middleware.js).
const SHELL_CHUNKS = [
  { route: '/start', chunk: 'startplan' },
  { route: '/app', chunk: 'app' },
  { route: '/signup', chunk: 'app' },
  { route: '/claim', chunk: 'claimvenue' },
  { route: '/i', chunk: 'guestinvite' },
  { route: '/w', chunk: 'guestinvite' },
  { route: '/plan', chunk: 'planlink' },
];

// Preloaded with the HTML below and in each prerendered page.
const DISPLAY_FONT = /\/static\/media\/Fraunces-var\.[0-9a-f]+\.woff2$/;

// Preload hints for those routes, appended to _headers. Without them a first visit finds the page
// chunk only after main.js has run, and the display face only after that chunk has drawn.
// joinHeaderBlocks below folds them into the route's own block. A file not found (a renamed chunk,
// a fixture without a manifest) is skipped: a missing hint costs speed, a failed build costs the
// deploy.
function manifestUrls(out) {
  const manifestPath = path.join(out, 'asset-manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  const { files = {} } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return Object.values(files).filter((u) => typeof u === 'string');
}

const chunkFile = (urls, chunk, type) => urls.find((u) => new RegExp('/static/' + type + '/' + chunk + '\\.[0-9a-f]+\\.chunk\\.' + type + '$').test(u));

function routePreloads(out, prerendered = []) {
  const urls = manifestUrls(out);
  if (!urls) return '';
  const font = urls.find((u) => DISPLAY_FONT.test(u));
  const blocks = [];
  for (const { route, chunk } of ROUTE_CHUNKS) {
    const static_ = prerendered.includes(route);
    const js = !static_ && chunkFile(urls, chunk, 'js');
    const css = !static_ && chunkFile(urls, chunk, 'css');
    const links = [];
    if (css) links.push('<' + css + '>; rel=preload; as=style');
    if (js) links.push('<' + js + '>; rel=preload; as=script');
    if (font && (links.length || static_)) links.push('<' + font + '>; rel=preload; as=font; type="font/woff2"; crossorigin');
    if (links.length) blocks.push(route + '\n  Link: ' + links.join(', '));
  }
  return blocks.length ? '\n' + blocks.join('\n\n') + '\n' : '';
}

// Pages joins a header that two DIFFERENT patterns both name ("/*" and "/flux"), but a
// second block for the SAME path replaces the first one whole.
function joinHeaderBlocks(base, extra) {
  if (!extra.trim()) return base;
  const lines = base.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  const added = [];
  for (const block of extra.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)) {
    const [route, ...rest] = block.split('\n');
    const at = lines.indexOf(route);
    if (at === -1) { added.push(block); continue; }
    let end = at + 1;
    while (end < lines.length && /^\s+\S/.test(lines[end])) end += 1;
    for (const line of rest.map((l) => l.trim())) {
      const name = line.slice(0, line.indexOf(':'));
      const value = line.slice(line.indexOf(':') + 1).trim();
      const own = lines.slice(at + 1, end).findIndex((l) => l.trim().startsWith(name + ':'));
      if (own === -1) {
        lines.splice(end, 0, '  ' + name + ': ' + value);
        end += 1;
      } else {
        lines[at + 1 + own] += ', ' + value;
      }
    }
  }
  return lines.join('\n') + '\n' + (added.length ? '\n' + added.join('\n\n') + '\n' : '');
}

// The marketing routes as real HTML, so the first paint does not wait on main.js and the page's
// chunk. The build is served locally and each route is loaded in headless Chromium, with every
// request off the build refused and the consent already answered. The document goes to
// build/landing.html for "/" (index.html must stay the shell, because every app route is answered
// with it) and <route>.html for the rest. Only this Pages build does it; the iOS build runs
// scripts/build.js alone.
const PRERENDER = [
  { route: '/', file: 'landing.html' },
  { route: '/how-it-works', file: 'how-it-works.html' },
  { route: '/about', file: 'about.html' },
  { route: '/research', file: 'research.html' },
  { route: '/survey', file: 'survey.html' },
  // In public/papers/, beside the PDF its page names: Google Scholar takes a paper's PDF
  // only from the folder its abstract page is in (src/website/owlPaper.js).
  { route: '/papers/owl', file: 'papers/owl.html' },
  { route: '/flux', file: 'flux.html' },
  { route: '/ai', file: 'ai.html' },
  { route: '/venues', file: 'venues.html' },
  ...['support', 'privacy', 'terms', 'guidelines', 'delete-account'].map((id) => ({ route: '/' + id, file: id + '.html' })),
  { route: '/tonight', file: 'tonight.html' },
  ...require('../src/website/tonight.json').areas.flatMap(({ id, pages }) => [id, ...pages.map((kind) => id + '/' + kind)]).map((page) => ({ route: '/tonight/' + page, file: 'tonight/' + page + '.html' })),
  { route: '/this-weekend', file: 'this-weekend.html' },
  ...require('../src/website/tonight.json').areas.map(({ id }) => ({ route: '/this-weekend/' + id, file: 'this-weekend/' + id + '.html' })),
  { route: '/things-to-do', file: 'things-to-do.html' },
  ...require('../src/website/thingsToDo.json').areas.map(({ id }) => ({ route: '/things-to-do/' + id, file: 'things-to-do/' + id + '.html' })),
  { route: '/new-years-eve', file: 'new-years-eve.html' },
  ...['drops', 'fireworks', 'kids'].map((id) => ({ route: '/new-years-eve/' + id, file: 'new-years-eve/' + id + '.html' })),
  ...require('../src/website/newYearsEveAreas.json').map((id) => ({ route: '/new-years-eve/' + id, file: 'new-years-eve/' + id + '.html' })),
  { route: '/new-years-day', file: 'new-years-day.html' },
  ...require('../src/website/newYearsDay.json').lists.map(({ id }) => ({ route: '/new-years-day/' + id, file: 'new-years-day/' + id + '.html' })),
  { route: '/winter', file: 'winter.html' },
  ...require('../src/website/winter.json').lists.map(({ id }) => ({ route: '/winter/' + id, file: 'winter/' + id + '.html' })),
  ...require('../src/website/winterPages.json').map(({ list, id }) => ({ route: '/winter/' + list + '/' + id, file: 'winter/' + list + '/' + id + '.html' })),
  ...require('../src/website/newYearsEveDropPages.json').map(({ list, id }) => ({ route: '/new-years-eve/' + list + '/' + id, file: 'new-years-eve/' + list + '/' + id + '.html' })),
];

// Scripts: the HTML is already the page, so nothing has to run before the first paint,
// and nothing should share the connection with what that paint needs.
function servableSnapshot(html, { scripts = [], font = null, css = () => null, loader } = {}) {
  if (!loader) throw new Error('servableSnapshot needs the paint-first loader\'s URL');
  const chunks = [];
  const name = (src) => { if (!chunks.includes(src)) chunks.push(src); };
  let out = html.replace(/<script\b[^>]*\bdata-webpack="[^"]*"[^>]*><\/script>/g, (tag) => {
    const src = /\bsrc="([^"]+)"/.exec(tag);
    if (src) name(src[1]);
    return '';
  });
  scripts.forEach(name);

  const entry = /<script defer="defer" src="(\/static\/js\/main\.[0-9a-f]+\.js)"><\/script>/.exec(out);
  if (!entry) throw new Error('the snapshot has no main.js <script> to hand to the loader');
  out = out.replace(entry[0], () => '<script defer="defer" src="' + loader + '" data-main="' + entry[1]
    + '" data-chunks="' + chunks.join(' ') + '"></script>');

  // The loader asks for main.js again itself.
  out = out.replace(/<script\b[^>]*\bsrc="\/start-again\.js"[^>]*><\/script>/, '');

  // The list or the article is in the file, and reads with scripting off.
  out = out.replace(/<noscript>[\s\S]*?<\/noscript>\s*/g, '');

  out = inlineStylesheets(out, css);

  if (font && !out.includes('href="' + font + '"')) {
    out = out.replace('</head>', () => '<link rel="preload" as="font" type="font/woff2" href="' + font + '" crossorigin="anonymous"></head>');
  }
  out = out.replace('<div id="root">', '<div id="root" data-prerendered="">');
  if (!out.includes('<div id="root" data-prerendered="">')) throw new Error('no <div id="root"> in the snapshot');
  if (!/<h1[\s>]/.test(out)) throw new Error('the snapshot has no h1');
  return out;
}

// Each stylesheet the page links from static/css, as a <style> with the file's text.
function inlineStylesheets(html, css) {
  return html.replace(/<link\b[^>]*>/g, (tag) => {
    const href = /\bhref="(\/static\/css\/[^"]+\.css)"/.exec(tag);
    if (!href || !/\brel="stylesheet"/.test(tag)) return tag;
    const text = css(href[1]);
    if (typeof text !== 'string' || /<\/style/i.test(text)) return tag;
    return '<style data-href="' + href[1] + '">' + text + '</style>';
  });
}

// The text of a stylesheet in the build, for inlineStylesheets.
const stylesheetIn = (out) => (href) => {
  const file = path.join(out, href);
  return file.startsWith(path.join(out, 'static', 'css')) && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
};

// The shell with no stylesheet to wait for, and with `preload` asked for beside main.js instead
// of after it has run. The hints follow the main.js <script> at its priority, so the script that
// draws the loading screen is not queued behind a larger chunk.
function shellPage(html, { css = () => null, preload = [], last = '' } = {}) {
  const hints = preload.filter((url) => !html.includes('href="' + url + '"')).map((url) => (url.endsWith('.css')
    ? '<link rel="preload" as="style" href="' + url + '">'
    : '<link rel="preload" as="script" href="' + url + '" fetchpriority="low">')).join('');
  return inlineStylesheets(html, css).replace('</head>', () => hints + last + '</head>');
}

// The shell's copy for a page people are sent straight to, with that page's own title and link
// preview: a chat app or a search engine reads them before any script has run.
const SHELL_HEADS = {
  '/start': require('../src/website/startPlanHead.json'),
  '/pro': require('../src/website/proHead.json'),
};

function withHead(html, route) {
  const head = SHELL_HEADS[route];
  if (!head) return html;
  const text = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  let out = html.replace(/<title>[^<]*<\/title>/, () => '<title>' + text(head.title) + '</title>');
  for (const [key, value] of [
    ['name="description"', head.description],
    ['property="og:title"', head.title], ['property="og:description"', head.description],
    ['name="twitter:title"', head.title], ['name="twitter:description"', head.description],
  ]) {
    out = out.replace(new RegExp('(<meta ' + key + ' content=")[^"]*'), (all, start) => start + text(value));
  }
  return out;
}

// What the pages people are sent links to draw first, in the file itself, so a slow phone is not
// shown a blank page until main.js has run. Nothing here needs a script: a tap or a word typed
// before then would be lost. One with a stylesheet of its own (`css`) needs it beside it, or it
// would be drawn bare.
const START = SHELL_HEADS['/start'];
const LETTERHEAD = '<p class="gi-brand"><a class="gi-mark hit44" href="/">'
  + '<img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true">Flock</a>'
  + '<span class="gi-brand-line">' + START.line + '</span></p>';
const INVITE_OPENING = '<main class="gi"><a class="gi-skip" href="#gi-content">Skip to the invitation</a><div class="gi-wrap">'
  + LETTERHEAD + '<div id="gi-content" tabindex="-1"><p class="gi-sr" role="status">Loading the plan.</p>'
  + ['h1', 'meta', 'row', 'row', 'block'].map((bar) => '<span class="gi-skel gi-skel-' + bar + '"></span>').join('')
  + '</div></div></main>';
// A sign-in screen's (src/components/auth/AuthOpening.js). The file holds every one its address
// could open, and cloudflare/auth-opening.js shows one of them to somebody with no session. An
// address with one screen for everybody (`always`) has nothing to pick.
const AUTH_OPENINGS = require('../src/components/auth/authOpenings.json');
const authOpening = (screen, picked = true) => {
  const { title, line, terms, rest } = AUTH_OPENINGS[screen];
  return '<div class="auth-root auth-opening"' + (picked === false ? '' : ' data-opening-for="' + screen + '"') + '><div class="auth-col"><header class="auth-hero">'
    + '<div class="auth-bg" aria-hidden="true"></div><img class="auth-mark" src="/logo192.png" alt="" loading="lazy" aria-hidden="true">'
    + '<h1 class="auth-h1">' + title + '</h1>' + (line ? '<p class="auth-sub">' + line + '</p>' : '') + '</header>'
    + '<div class="auth-sheet" aria-hidden="true">' + (terms ? '<div class="auth-wait-terms"></div>' : '')
    + '<div class="auth-wait"></div><div class="auth-wait"></div><div style="height:' + rest + 'px"></div></div>'
    + '<div class="auth-wait-bar" aria-hidden="true"><div class="auth-wait"></div></div></div>'
    + '<p class="sr-only" role="status">Loading Flock.</p></div>';
};
const OPENINGS = {
  '/app': { auth: true, html: ['login', 'venue', 'setup'].map((screen) => authOpening(screen)).join('') },
  '/signup': { auth: true, html: authOpening('signup') },
  '/claim': { auth: true, always: true, html: authOpening('claim', false) },
  '/start': {
    css: 'guestinvite',
    html: '<main class="gi gi-start"><div class="gi-wrap">' + LETTERHEAD
      + '<header class="gi-header"><h1>' + START.heading + '</h1></header></div></main>',
  },
  '/i': { css: 'guestinvite', html: INVITE_OPENING },
  '/w': { css: 'guestinvite', html: INVITE_OPENING },
  '/plan': { css: 'planlink', html: '<main class="pl"><div class="pl-wrap"><a class="pl-mark hit44" href="/">Flock</a></div></main>' },
};

function withOpening(html, route, out) {
  const opening = OPENINGS[route];
  if (!opening || !html.includes('<div id="root"></div>')) return html;
  let head = html;
  if (opening.auth) {
    if (!hidesAuthOpenings(out)) return html;
  } else {
    const css = chunkFile(manifestUrls(out) || [], opening.css, 'css');
    if (!css || !fs.existsSync(path.join(out, css))) return html;
    head = html.replace('</head>', () => '<link href="' + css + '" rel="stylesheet"></head>');
  }
  return head.replace('<div id="root"></div>', () => '<div id="root" data-prerendered="">' + opening.html + '</div>');
}

// The main stylesheet keeps every sign-in opening hidden until one is picked. Without that rule
// they would all be on the page at once, so none is written.
function hidesAuthOpenings(out) {
  const css = (manifestUrls(out) || []).find((u) => /^\/static\/css\/main\.[0-9a-f]+\.css$/.test(u));
  return Boolean(css) && /\[data-opening-for\]\{display:none\}/.test(stylesheetIn(out)(css) || '');
}

// The script tag that picks one. The last thing in the head: Chrome asks for nothing past a script
// it is waiting on, so main.js and the hints have to come first.
function openingScript(route, out) {
  if (!OPENINGS[route] || !OPENINGS[route].auth || OPENINGS[route].always || !hidesAuthOpenings(out)) return '';
  const venue = chunkFile(manifestUrls(out) || [], 'venuelogin', 'js');
  return '<script src="' + authOpeningScript().url + '"' + (venue ? ' data-venue="' + venue + '"' : '') + '></script>';
}

// What a SHELL_CHUNKS route's copy preloads: the named chunk's files, when the manifest lists
// them and the build holds them. The chunks it shares come too on a page that opens the same way
// for everybody. On the app's pages they would only hold main.js back.
function shellPreloads(out, route) {
  const named = SHELL_CHUNKS.find((s) => s.route === route);
  const urls = named && manifestUrls(out);
  if (!urls) return [];
  const opening = OPENINGS[route];
  return [chunkFile(urls, named.chunk, 'css'), chunkFile(urls, named.chunk, 'js'), ...(opening && (!opening.auth || opening.always) ? sharedChunks(out, urls, named.chunk) : [])]
    .filter((url) => url && fs.existsSync(path.join(out, url)));
}

// The other chunks a named one is loaded with. Only main.js knows them, as webpack wrote it:
// {3432:"startplan"} for the names, Promise.all([n.e(9234),n.e(3432)]) for each import.
function sharedChunks(out, urls, name) {
  const main = urls.find((u) => /^\/static\/js\/main\.[0-9a-f]+\.js$/.test(u));
  if (!main || !fs.existsSync(path.join(out, main))) return [];
  const source = fs.readFileSync(path.join(out, main), 'utf8');
  const listed = /\{((?:\d+:"[\w-]+",?)+)\}\[[\w$]+\]\|\|/.exec(source);
  const names = new Map([...(listed ? listed[1] : '').matchAll(/(\d+):"([\w-]+)"/g)].map((m) => [m[1], m[2]]));
  const [id] = [...names].find((entry) => entry[1] === name) || [];
  const [group = []] = [...source.matchAll(/Promise\.all\(\[((?:[\w$]+\.e\(\d+\),?)+)\]\)/g)]
    .map((m) => [...m[1].matchAll(/\((\d+)\)/g)].map((n) => n[1]))
    .filter((ids) => ids.includes(id))
    .sort((a, b) => a.length - b.length);
  return group.filter((other) => other !== id).map((other) => chunkFile(urls, names.get(other) || other, 'js'));
}

// A script of cloudflare/ under a name that changes with its bytes, since
// /static/ is cached for a year as immutable.
function siteScript(name) {
  const source = textOf(path.join(CONFIG, name + '.js'));
  const hash = require('crypto').createHash('sha256').update(source).digest('hex').slice(0, 8);
  return { source, file: path.join('static', 'js', name + '.' + hash + '.js'), url: '/static/js/' + name + '.' + hash + '.js' };
}
const paintFirst = () => siteScript('paint-first');
const authOpeningScript = () => siteScript('auth-opening');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain', '.pdf': 'application/pdf', '.mp4': 'video/mp4',
  '.avif': 'image/avif',
};

// The build over HTTP, with the fallback Pages has: a path that is not a file
// gets index.html.
function serveBuild(out) {
  const http = require('http');
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    let file = path.join(out, pathname);
    if (!file.startsWith(out) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(out, 'index.html');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(server)); });
}

// Pages open at the same time while they are written out.
const AT_ONCE = 4;

async function prerender(out) {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch (err) {
    console.warn('build:cloudflare: playwright is not installed, so the marketing routes stay client-rendered');
    return [];
  }
  const server = await serveBuild(out);
  const base = 'http://127.0.0.1:' + server.address().port;
  let font = null;
  try {
    const { files = {} } = JSON.parse(fs.readFileSync(path.join(out, 'asset-manifest.json'), 'utf8'));
    font = Object.values(files).find((u) => DISPLAY_FONT.test(u)) || null;
  } catch (err) { /* no manifest: no font hint */ }
  const loader = paintFirst();
  const css = stylesheetIn(out);
  const snapshots = [];
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: 'block' });
    await context.addInitScript(() => {
      try { window.localStorage.setItem('flock_analytics_consent', 'no'); } catch (e) { /* no storage */ }
      window.flockWritesFile = true;
      window.IntersectionObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() { return []; }
      };
    });
    await context.route('**/*', (route) => (route.request().url().startsWith(base + '/') ? route.continue() : route.abort()));
    const snapshotOf = async ({ route, file }) => {
      const page = await context.newPage();
      try {
        await page.goto(base + route, { waitUntil: 'load' });
        await page.waitForSelector('main h1', { timeout: 20000 });
        await page.waitForTimeout(400);
        // The chunks the first render needs, read off the page's own resource timeline.
        const snap = await page.evaluate(() => {
          const scripts = performance.getEntriesByType('resource')
            .map((e) => new URL(e.name).pathname)
            .filter((p) => /^\/static\/js\/.+\.js$/.test(p) && !/^\/static\/js\/main\./.test(p));
          return { html: document.documentElement.outerHTML, scripts };
        });
        snapshots.push({ route, file, html: servableSnapshot('<!DOCTYPE html>' + snap.html, { scripts: snap.scripts, font, css, loader: loader.url }) });
      } catch (err) {
        console.warn('build:cloudflare: no snapshot for ' + route + ' (' + err.message.split('\n')[0] + '); it stays client-rendered');
      } finally {
        await page.close();
      }
    };
    const left = [...PRERENDER];
    const next = async () => {
      while (left.length) await snapshotOf(left.shift());
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
  } catch (err) {
    console.warn('build:cloudflare: prerendering stopped (' + err.message.split('\n')[0] + '); the marketing routes stay client-rendered');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
  // Written only now, so no snapshot was taken from another one.
  if (snapshots.length) fs.writeFileSync(path.join(out, loader.file), loader.source);
  for (const { file, html } of snapshots) {
    fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    fs.writeFileSync(path.join(out, file), html);
  }
  return snapshots.map((s) => s.file);
}

// A file is found either way.
const APP_ROUTES = [
  // The web-only pages (PAGES in src/index.js).
  '/pro', '/tap', '/start', '/claim',
  // The app's own entry, signup, and the two standalone pages the reset and
  // verification emails link to (APP_PATHS and their branches).
  '/app', '/signup', '/reset-password', '/verify-email',
  // The invite page with no token ("that link isn't complete"), which the
  // middleware also answers /i/<token> and /w/<token> with, its /w twin, and
  // the moderation console.
  '/i', '/w', '/admin/moderation',
  // What the middleware answers a venue's /plan/<place id> with.
  '/plan',
  // Sign in with Apple's registered return URL for the website.
  '/auth/apple/callback',
];

// The build checks its rewrites with it (checkRedirects) and the tests hold the output to
// it.
const REDIRECT_STATUSES = new Set([200, 301, 302, 303, 307, 308]);

// pages-shared generateRuleRegExp: * is the splat, :name one path segment.
function ruleRegExp(rule) {
  const source = rule.split('*').map((part) => part.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')).join('(?<splat>.*)')
    .replace(/:([A-Za-z]\w*)/g, '(?<$1>[^/]+)');
  return new RegExp('^' + source + '$');
}

// The rules as Pages keeps them: exact ones by path, the rest in order.
function parseRedirects(text) {
  const staticRules = new Map();
  const rules = [];
  const seen = new Set();
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const tokens = line.replace(/\s+#.*$/, '').split(/\s+/);
    if (tokens.length < 2 || tokens.length > 3) continue;
    const [from, to, code = '302'] = tokens;
    const status = Number(code);
    const relative = !/^https:\/\//.test(to);
    const loops = relative && /\/index(\.html)?$/.test(to) && (from.endsWith('/*') || from.endsWith('/'));
    if (!from.startsWith('/') || !REDIRECT_STATUSES.has(status) || loops || seen.has(from)) continue;
    seen.add(from);
    const exact = !from.includes('*') && !/:[A-Za-z]\w*/.test(from);
    if (exact && !rules.length) staticRules.set(from, { from, to, status });
    else rules.push({ from, to, status, test: ruleRegExp(from) });
  }
  return { staticRules, rules };
}

function matchRedirect({ staticRules, rules }, pathname) {
  if (staticRules.has(pathname)) return { ...staticRules.get(pathname), groups: {} };
  for (const rule of rules) {
    const match = rule.test.exec(pathname);
    if (match) return { ...rule, groups: match.groups || {} };
  }
  return null;
}

// Returns { status, file } for a file served and { status, location } for a redirect.
function pagesAnswer(target, { files, redirects, method = 'GET' }) {
  const url = new URL(target, 'https://pages.invalid');
  const parsed = typeof redirects === 'string' ? parseRedirects(redirects) : redirects;
  let pathname = url.pathname;
  const rule = matchRedirect(parsed, pathname);
  if (rule) {
    let to = rule.to;
    for (const [name, value] of Object.entries(rule.groups)) to = to.split(':' + name).join(value);
    const destination = new URL(to, url);
    if (rule.status !== 200) return { status: rule.status, location: destination.pathname + (destination.search || url.search) };
    pathname = destination.pathname;
  }
  if (!/^(GET|HEAD)$/i.test(method)) return { status: 405 };
  try { pathname = decodeURIComponent(pathname); } catch (err) { /* looked up as sent, as Pages does */ }
  const has = (p) => files.has(p);
  const moved = (p) => ({ status: 308, location: p + url.search });
  if (pathname.endsWith('/')) {
    if (has(pathname + 'index.html')) return { status: 200, file: pathname + 'index.html' };
    if (pathname.endsWith('/index/')) return moved(pathname.slice(0, -'index/'.length));
    if (has(pathname.slice(0, -1) + '.html')) return moved(pathname.slice(0, -1));
    return notFound(pathname, files);
  }
  if (has(pathname)) {
    if (!pathname.endsWith('.html')) return { status: 200, file: pathname };
    const clean = pathname.slice(0, -'.html'.length);
    if (clean.endsWith('/index')) return moved(clean.slice(0, -'index'.length));
    if (has(clean) || clean === '/') return { status: 200, file: pathname };
    return moved(clean);
  }
  if (pathname.endsWith('/index')) return moved(pathname.slice(0, -'index'.length));
  if (has(pathname + '.html')) return { status: 200, file: pathname + '.html' };
  if (has(pathname + '/index.html')) return moved(pathname + '/');
  return notFound(pathname, files);
}

function notFound(pathname, files) {
  for (let dir = pathname; dir;) {
    dir = dir.slice(0, dir.lastIndexOf('/'));
    if (files.has(dir + '/404.html')) return { status: 404, file: dir + '/404.html' };
  }
  return files.has('/index.html') ? { status: 200, file: '/index.html' } : { status: 404 };
}

// A 200 rule is a rewrite that Pages runs before it looks for a file, so one
// that matched a file's URL would hide the file: "/* / 200" would answer
// main.js with the HTML shell, and "/about / 200" would put the shell over
// the prerendered page. `files` are the served paths the output holds.
function checkRedirects(text, files) {
  const parsed = parseRedirects(text);
  for (const file of files) {
    const urls = [file];
    if (file.endsWith('/index.html')) urls.push(file.slice(0, -'index.html'.length));
    else if (file.endsWith('.html')) urls.push(file.slice(0, -'.html'.length));
    for (const url of urls) {
      const rule = matchRedirect(parsed, url);
      if (rule && rule.status === 200) {
        throw new Error('_redirects rewrites ' + url + ' ("' + rule.from + ' ' + rule.to + ' 200"), and the output serves ' + file + ' there');
      }
    }
  }
}

// The Pages files themselves are read at deploy time, never served.
const PAGES_CONFIG = new Set(['/_headers', '/_redirects', '/_routes.json', '/_worker.js']);

function servedFiles(out) {
  return filesUnder(out)
    .map((file) => '/' + path.relative(out, file).split(path.sep).join('/'))
    .filter((file) => !PAGES_CONFIG.has(file));
}

// Everything after react-scripts: the pages, the 404 page and the Pages files go into
// `out`, then the output is refused if Pages would serve it wrong.
function finishOutput(out, { prerendered = [] } = {}) {
  const index = path.join(out, 'index.html');
  if (!fs.existsSync(index)) throw new Error(index + ' is missing');

  // index.html is rewritten too: it answers every app path that has no file of its own.
  const plain = fs.readFileSync(index, 'utf8');
  const css = stylesheetIn(out);
  const shell = (file, preload = [], html = plain, last = '') => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, shellPage(html, { css, preload, last }));
  };
  shell(index);
  for (const { file } of PRERENDER) {
    if (!fs.existsSync(path.join(out, file))) shell(path.join(out, file));
  }
  const picks = authOpeningScript();
  fs.mkdirSync(path.join(out, path.dirname(picks.file)), { recursive: true });
  fs.writeFileSync(path.join(out, picks.file), picks.source);
  for (const route of APP_ROUTES) {
    shell(path.join(out, route.slice(1) + '.html'), shellPreloads(out, route), withOpening(withHead(plain, route), route, out), openingScript(route, out));
  }
  shell(path.join(out, '404.html'));

  const headers = joinHeaderBlocks(headersFile(), routePreloads(out, prerendered));
  checkHeaders(headers);
  fs.writeFileSync(path.join(out, '_headers'), headers);
  fs.copyFileSync(path.join(CONFIG, '_redirects'), path.join(out, '_redirects'));

  checkRoutes(JSON.parse(fs.readFileSync(path.join(CONFIG, '_routes.json'), 'utf8')));
  fs.copyFileSync(path.join(CONFIG, '_routes.json'), path.join(out, '_routes.json'));

  fs.mkdirSync(path.join(out, '.well-known'), { recursive: true });
  fs.writeFileSync(path.join(out, '.well-known', 'apple-app-site-association'), appSiteAssociation());

  const files = servedFiles(out);
  checkRedirects(fs.readFileSync(path.join(CONFIG, '_redirects'), 'utf8'), files);
  const maps = files.filter((file) => file.endsWith('.map'));
  if (process.env.CF_PAGES && maps.length) {
    throw new Error(maps.length + ' source maps in the output; leave GENERATE_SOURCEMAP unset (or false) on a Pages build');
  }
}

module.exports = {
  outputDir, checkHeaders, headersFile, checkRoutes, appSiteAssociation, finishOutput, routePreloads, joinHeaderBlocks,
  servableSnapshot, shellPage, paintFirst, authOpeningScript, prerender, ROUTE_CHUNKS, SHELL_CHUNKS, DISPLAY_FONT, PRERENDER, MAX_HEADER_RULES, MAX_HEADER_LINE,
  APP_ROUTES, withHead, OPENINGS, parseRedirects, pagesAnswer, checkRedirects, servedFiles,
};

if (require.main === module) {
  (async () => {
    try {
      if (!process.argv.includes('--skip-build')) {
        // From the app directory: react-scripts reads package.json, src/ and
        // BUILD_PATH relative to its working directory.
        const result = spawnSync(process.execPath, [path.join(__dirname, 'build.js')], { cwd: ROOT, stdio: 'inherit', env: process.env });
        if (result.status !== 0) process.exit(result.status || 1);
      }
      const out = outputDir(process.env);
      const written = process.argv.includes('--no-prerender') ? [] : await prerender(out);
      if (written.length) console.log('build:cloudflare: prerendered ' + written.join(', '));
      finishOutput(out, { prerendered: PRERENDER.filter((p) => written.includes(p.file)).map((p) => p.route) });
      console.log('build:cloudflare: _headers, _redirects, _routes.json and the app-site-association file are in ' + out);
    } catch (err) {
      console.error('build:cloudflare: ' + err.message);
      process.exit(1);
    }
  })();
}
