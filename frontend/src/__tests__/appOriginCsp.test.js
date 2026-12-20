/** The app origin's Content-Security-Policy, and the hosts it has to keep letting through. */

const fs = require('fs');
const path = require('path');

const FRONTEND = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), 'utf8');

const VERCEL = JSON.parse(read('vercel.json'));
const GLOBAL_RULE = VERCEL.headers.find((h) => h.source === '/(.*)');
const HEADERS = GLOBAL_RULE.headers;
const CSP = (HEADERS.find((h) => h.key === 'Content-Security-Policy') || {}).value || '';

// "script-src 'self' https://x" -> ["'self'", "https://x"]
const directiveOf = (policy, name) => {
  const found = policy.split(';')
    .map((d) => d.trim())
    .find((d) => d === name || d.startsWith(name + ' '));
  return found ? found.split(/\s+/).slice(1) : null;
};
const directive = (name) => directiveOf(CSP, name);

// The SECOND copy of this policy: the <meta http-equiv> in public/index.html.
const HTML = read('public', 'index.html');
const META = (
  HTML.match(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content="([^"]*)"/i) || []
)[1] || '';
const metaDirective = (name) => directiveOf(META, name);

// Directives a meta-delivered policy cannot express.
const META_IGNORED = ['frame-ancestors', 'report-uri', 'report-to', 'sandbox'];

const namesIn = (policy) => policy.split(';')
  .map((d) => d.trim())
  .filter(Boolean)
  .map((d) => d.split(/\s+/)[0]);

// CSP host matching, enough of it for the sources this app uses: exact host,
// or a leading `*.` wildcard that covers one or more leading labels.
const allows = (sources, url) => {
  const { protocol, host } = new URL(url);
  return (sources || []).some((src) => {
    if (!src.includes('://')) return false;
    const s = new URL(src.replace('wss://', 'https://').replace('*.', 'wildcard.'));
    if (s.protocol !== protocol.replace('wss:', 'https:')) return false;
    if (!src.includes('*.')) return s.host === host;
    const suffix = src.split('*.')[1];
    return host === suffix || host.endsWith('.' + suffix);
  });
};

describe('app origin CSP (vercel.json)', () => {
  it('sends an enforcing Content-Security-Policy on every path', () => {
    expect(GLOBAL_RULE).toBeTruthy();
    expect(CSP).not.toBe('');
    // Report-Only would log violations and block nothing.
    expect(HEADERS.some((h) => h.key === 'Content-Security-Policy-Report-Only')).toBe(false);
  });

  it('has a script-src, and it allows neither inline script nor eval', () => {
    const script = directive('script-src');
    expect(script).toBeTruthy();
    expect(script).toContain("'self'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
  });

  it('keeps the directives that were already there and the ones that close the classic escapes', () => {
    // frame-ancestors was the whole policy before. Losing it while adding the
    // rest would be a straight downgrade for clickjacking.
    expect(directive('frame-ancestors')).toEqual(["'self'"]);
    expect(directive('object-src')).toEqual(["'none'"]);
    expect(directive('base-uri')).toEqual(["'none'"]);
    expect(directive('form-action')).toEqual(["'self'"]);
    expect(directive('default-src')).toContain("'self'");
  });

  it("allows inline style, because React and the two serverless pages need it", () => {
    // 'unsafe-inline' on style-src does not give an attacker script execution; on
    // script-src it would.
    expect(directive('style-src')).toContain("'unsafe-inline'");
  });

  it('lets MapLibre build its worker from a blob', () => {
    // maplibre-gl creates its worker from a blob: URL.
    expect(directive('worker-src')).toContain('blob:');
    expect(directive('img-src')).toContain('blob:');
    expect(directive('img-src')).toContain('data:');
  });
});

describe('CSP covers the hosts the code actually talks to', () => {
  const API = read('src', 'services', 'api.js');
  const INDEX = read('src', 'index.js');
  const APP = read('src', 'App.js');
  const SW = read('public', 'firebase-messaging-sw.js');

  const firstUrl = (src, re) => {
    const m = src.match(re);
    return m && m[0];
  };

  it('connect-src covers the API origin, over https and over the socket', () => {
    // socket.js reuses BASE_URL, so the wss:// form of the same host has to be allowed
    // too.
    const base = firstUrl(API, /https:\/\/api\.flockcorp\.com/);
    expect(base).toBeTruthy();
    const connect = directive('connect-src');
    expect(allows(connect, base)).toBe(true);
    expect(allows(connect, base.replace('https://', 'wss://'))).toBe(true);
    // Venue photos and uploaded avatars are served from the same origin.
    expect(allows(directive('img-src'), base)).toBe(true);
    // Builds shipped BEFORE the flip still carry the railway default, so the
    // old origin must stay allowed until no such build is out in the world.
    const legacy = 'https://flock-app-production.up.railway.app';
    expect(allows(connect, legacy)).toBe(true);
    expect(allows(connect, legacy.replace('https://', 'wss://'))).toBe(true);
    expect(allows(directive('img-src'), legacy)).toBe(true);
  });

  it('covers PostHog on both of its hosts', () => {
    // posthog-js does not only POST events to api_host.
    const apiHost = firstUrl(INDEX, /https:\/\/us\.i\.posthog\.com/);
    expect(apiHost).toBeTruthy();
    expect(allows(directive('connect-src'), apiHost)).toBe(true);
    expect(allows(directive('script-src'), 'https://us-assets.i.posthog.com')).toBe(true);
    expect(allows(directive('connect-src'), 'https://us-assets.i.posthog.com')).toBe(true);
  });

  // Every file that names a map host.
  const MAP_SOURCES = [
    ['src', 'App.js'],
    ['src', 'components', 'map', 'MapLibreMapView.js'],
    // CARTO's keyless styles, which development builds fall back to.
    ['src', 'components', 'map', 'keylessBasemap.js'],
    ['src', 'website', 'LiveDemo.js'],
    ['src', 'components', 'map', 'flockStyle'],
    ['src', 'lib', 'staticMapUrl.js'],
  ];
  // The style directory and the static-map builder are being written beside this scan, so
  // a path that does not exist yet is skipped and named here rather than failing.
  const mapSourceTexts = () => {
    const texts = [];
    const skipped = [];
    for (const parts of MAP_SOURCES) {
      const full = path.join(FRONTEND, ...parts);
      if (!fs.existsSync(full)) {
        skipped.push(parts.join('/'));
        continue;
      }
      if (fs.statSync(full).isDirectory()) {
        for (const f of fs.readdirSync(full).filter((n) => n.endsWith('.js')).sort()) {
          texts.push(fs.readFileSync(path.join(full, f), 'utf8'));
        }
      } else {
        texts.push(fs.readFileSync(full, 'utf8'));
      }
    }
    return { texts, skipped };
  };

  it('scans the files that build map URLs, and the two that exist today are among them', () => {
    const { skipped } = mapSourceTexts();
    // Every map file exists now, the style directory and the static-map
    // builder included, so nothing may be skipped.
    expect(skipped).toEqual([]);
  });

  it('covers every map host the map files name, in the header and in the meta copy', () => {
    const hosts = new Set();
    for (const src of mapSourceTexts().texts) {
      // A credit link (href="...") is a page the person may open, not a host
      // the map fetches from, so it needs no CSP entry.
      const fetched = src.replace(/href="https:\/\/[^"]*"/g, '');
      for (const m of fetched.match(/https:\/\/[a-z0-9.-]+\.(?:com|net|org|eu)/g) || []) {
        if (/maptiler|cartocdn/.test(m)) hosts.add(m);
      }
    }
    // MapTiler hybrid is the only satellite imagery the app is licensed to draw.
    expect(hosts.size).toBeGreaterThanOrEqual(2);
    for (const host of hosts) {
      // Style JSON, tile JSON, vector tiles and glyph PBFs are all fetches.
      expect([host, allows(directive('connect-src'), host)]).toEqual([host, true]);
      // Sprites, raster tiles and static map images are images.
      expect([host, allows(directive('img-src'), host)]).toEqual([host, true]);
      // The iPhone build reads only the meta copy, so it has to allow the
      // same hosts or the map is blank there and nowhere else.
      expect([host, allows(metaDirective('connect-src'), host)]).toEqual([host, true]);
      expect([host, allows(metaDirective('img-src'), host)]).toEqual([host, true]);
    }
  });

  it('covers the avatar host App.js builds URLs against', () => {
    // Drawn avatars come from our own API (backend/services/avatarArt.js),
    // built against BASE_URL, whose production default is this origin.
    expect(APP).toMatch(/\$\{BASE_URL\}\/api\/avatars\//);
    expect(allows(directive('img-src'), 'https://api.flockcorp.com')).toBe(true);
    // A link saved before migration 116 that it did not rewrite still loads.
    expect(allows(directive('img-src'), 'https://api.dicebear.com')).toBe(true);
  });

  it('covers both hosts Ticketmaster serves seat maps from', () => {
    // backend/routes/events.js passes the Discovery API's seatmap.staticUrl through as
    // seatmap_url, and the event page puts it straight into an img.
    for (const host of ['https://maps.ticketmaster.com', 'https://mapsapi.tmol.io']) {
      expect([host, allows(directive('img-src'), host)]).toEqual([host, true]);
      expect([host, allows(metaDirective('img-src'), host)]).toEqual([host, true]);
    }
  });

  it('does not let a Google profile photo draw as an avatar', () => {
    const googlePhoto = 'https://lh3.googleusercontent.com/a/ACg8ocExample=s96-c';
    expect(allows(directive('img-src'), googlePhoto)).toBe(false);
    expect(allows(metaDirective('img-src'), googlePhoto)).toBe(false);
  });

  it('covers Google sign-in and the gstatic bundles the push worker imports', () => {
    // @react-oauth/google injects https://accounts.google.com/gsi/client.
    expect(read('package.json')).toContain('@react-oauth/google');
    expect(allows(directive('script-src'), 'https://accounts.google.com')).toBe(true);
    expect(allows(directive('frame-src'), 'https://accounts.google.com')).toBe(true);

    // The service worker's importScripts hosts. See the header of this file:
    // this one is load-bearing for web push, not for a page script.
    const imported = SW.match(/importScripts\('(https:\/\/[^']+)'\)/g) || [];
    expect(imported.length).toBeGreaterThan(0);
    for (const line of imported) {
      const url = line.match(/'(https:\/\/[^']+)'/)[1];
      expect([url, allows(directive('script-src'), url)]).toEqual([url, true]);
    }

    // Firebase installations / FCM registration, and Google's token endpoints.
    expect(allows(directive('connect-src'), 'https://fcmregistrations.googleapis.com')).toBe(true);
    expect(allows(directive('connect-src'), 'https://firebaseinstallations.googleapis.com')).toBe(true);
  });

  it("covers Sign in with Apple on the website: Apple's script, read from the file that loads it", () => {
    const APPLE = read('src', 'components', 'auth', 'AppleSignInButton.js');
    const src = firstUrl(APPLE, /https:\/\/appleid\.cdn-apple\.com\/[^'"\s]+/);
    expect(src).toBeTruthy();
    expect(allows(directive('script-src'), src)).toBe(true);
    expect(allows(metaDirective('script-src'), src)).toBe(true);
    expect(allows(directive('connect-src'), 'https://appleid.apple.com')).toBe(false);
    expect(allows(directive('frame-src'), 'https://appleid.apple.com')).toBe(false);
    // The popup answers through window.opener. An opener policy of
    // same-origin would cut it off, and Google's popup with it.
    const coop = HEADERS.find((h) => h.key === 'Cross-Origin-Opener-Policy');
    expect(coop ? coop.value : 'unsafe-none').not.toBe('same-origin');
  });

  it('covers Sentry, which is dark today and would otherwise fail on the day a DSN is set', () => {
    expect(INDEX).toContain('REACT_APP_SENTRY_DSN');
    expect(allows(directive('connect-src'), 'https://o1.ingest.us.sentry.io')).toBe(true);
  });
});

describe('nothing in the shipped HTML needs an inline script', () => {
  // script-src has no 'unsafe-inline', so an executable inline <script> anywhere in a
  // served document is a blank page in production.
  const executableInline = (html) =>
    (html.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || []).filter(
      (tag) => !/type\s*=\s*["'][^"']*(ld\+json|application\/json)["']/.test(tag)
    );

  it('public/index.html carries only the JSON-LD data block inline', () => {
    expect(executableInline(read('public', 'index.html'))).toEqual([]);
  });

  it('neither serverless page emits an inline script', () => {
    // These two functions render raw HTML strings and are covered by the same /(.*)
    // header rule, so the constraint is identical.
    for (const fn of ['invite-preview.js', 'marketing-page.js']) {
      const src = read('api', fn);
      const tags = (src.match(/<script[^>]*>/g) || []).filter(
        (tag) => !/ld\+json/.test(tag)
      );
      expect([fn, tags]).toEqual([fn, []]);
    }
  });
});

describe('invite-preview.js documents the CURRENT write path (I-2)', () => {
  const SRC = read('api', 'invite-preview.js');
  // The claims live in a wrapped block comment, so a sentence can straddle a line break
  // and a `// ` prefix.
  const PROSE = SRC.replace(/^\s*\/\/ ?/gm, '').replace(/\s+/g, ' ');

  it('no longer claims PUT /:id stores flock names raw', () => {
    expect(PROSE).not.toMatch(/PUT \/:id \(update\) validators do not/);
    expect(PROSE).not.toMatch(/RENAME a flock to markup and it is stored raw/);
    expect(PROSE).not.toMatch(/only thing standing between a renamed flock/);
    expect(PROSE).not.toMatch(/is NOT stripped on write on every path/);
  });

  it('says the strip is on both routes and that the escaping is defence in depth', () => {
    expect(PROSE).toMatch(/freeText/);
    expect(PROSE).toMatch(/PUT \/:id/);
    expect(PROSE).toMatch(/defence in depth/i);
  });

  it('still escapes regardless, which is the thing the comment must not talk anyone out of', () => {
    // The comment is documentation; this is the behaviour.
    expect(SRC).toMatch(/function esc\s*\(/);
    expect(SRC).toMatch(/const TOKEN_RE = \/\^\[A-Za-z0-9\]\{\d+,\d+\}\$\//);
  });
});

// A <meta http-equiv> is the only form that travels with the bundle.
describe('the meta CSP that ships inside the iOS binary', () => {
  it('exists in public/index.html, so the policy travels with the bundle', () => {
    expect(META).not.toBe('');
    // Not Report-Only: <meta> cannot express Report-Only at all, so a policy
    // here is always enforcing. Stated so nobody tries.
    expect(HTML).not.toMatch(/http-equiv=["']Content-Security-Policy-Report-Only["']/i);
  });

  it('has a script-src, and it allows neither inline script nor eval', () => {
    const script = metaDirective('script-src');
    expect(script).toBeTruthy();
    expect(script).toContain("'self'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(metaDirective('object-src')).toEqual(["'none'"]);
    expect(metaDirective('base-uri')).toEqual(["'none'"]);
  });

  it('is not NARROWER than the header for any directive both define', () => {
    // The whole risk in one assertion.
    const shared = namesIn(CSP).filter((n) => !META_IGNORED.includes(n));
    expect(shared.length).toBeGreaterThan(8);
    for (const name of shared) {
      const header = directiveOf(CSP, name) || [];
      const meta = metaDirective(name);
      // Require it to be present.
      expect([name, meta]).not.toEqual([name, null]);
      const missing = header.filter((src) => !meta.includes(src));
      expect([name, missing]).toEqual([name, []]);
    }
  });

  it('drops the directives a meta policy cannot carry, and the header still has them', () => {
    for (const name of META_IGNORED) {
      expect([name, metaDirective(name)]).toEqual([name, null]);
    }
    // frame-ancestors is the one of the four that is actually in use.
    expect(directive('frame-ancestors')).toEqual(["'self'"]);
  });

  it('names the native origin explicitly rather than loosening a directive', () => {
    // On native, 'self' is capacitor://localhost.
    for (const name of ['default-src', 'script-src', 'connect-src', 'img-src']) {
      expect([name, metaDirective(name)]).toEqual([
        name, expect.arrayContaining(['capacitor://localhost']),
      ]);
    }
    // Nothing was widened to a bare scheme or a bare wildcard to get there.
    expect(META.split(/[\s;]+/)).not.toContain('https:');
    expect(META.split(/[\s;]+/)).not.toContain('*');
    expect(META).not.toContain("'unsafe-eval'");
  });

  it('keeps the native app talking to its backend, over https and over the socket', () => {
    // The iOS shell has no same-origin API: every request is the absolute Railway URL,
    // and the socket is the wss:// form of it.
    const APISRC = read('src', 'services', 'api.js');
    const base = (APISRC.match(/https:\/\/api\.flockcorp\.com/) || [])[0];
    expect(base).toBeTruthy();
    const connect = metaDirective('connect-src');
    expect(allows(connect, base)).toBe(true);
    expect(allows(connect, base.replace('https://', 'wss://'))).toBe(true);
    expect(allows(metaDirective('img-src'), base)).toBe(true);
    // The build in App Store review predates the flip and talks to the
    // railway origin; the meta CSP must keep answering for it too.
    const legacy = 'https://flock-app-production.up.railway.app';
    expect(allows(connect, legacy)).toBe(true);
    expect(allows(connect, legacy.replace('https://', 'wss://'))).toBe(true);
    expect(allows(metaDirective('img-src'), legacy)).toBe(true);
  });

  it('keeps MapLibre and the push worker alive on both origins', () => {
    // Same two entries as the header suite above, asserted again on the copy that ships
    // in the binary.
    expect(metaDirective('worker-src')).toContain('blob:');
    expect(metaDirective('img-src')).toContain('blob:');
    expect(metaDirective('img-src')).toContain('data:');
    const SW = read('public', 'firebase-messaging-sw.js');
    const imported = SW.match(/importScripts\('(https:\/\/[^']+)'\)/g) || [];
    expect(imported.length).toBeGreaterThan(0);
    for (const line of imported) {
      const url = line.match(/'(https:\/\/[^']+)'/)[1];
      expect([url, allows(metaDirective('script-src'), url)]).toEqual([url, true]);
    }
  });

  it('is parsed before the subresources below it', () => {
    // A meta policy governs only what is parsed AFTER it. The icon and
    // manifest links are real subresource loads, so the tag has to come first.
    const at = HTML.search(/<meta\s+http-equiv=["']Content-Security-Policy["']/i);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(HTML.indexOf('rel="manifest"'));
    expect(at).toBeLessThan(HTML.indexOf('rel="icon"'));
  });
});
