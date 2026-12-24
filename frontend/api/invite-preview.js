'use strict';

const crypto = require('crypto');

// /api/invite-preview - per-request share tags for guest invite links.
//
// 2. HTML-escape every interpolated value. `flocks.name` and `venue_name` are
//    user-authored, and the write path strips markup on BOTH routes that can
//    set them: backend/routes/flocks.js applies `freeText` (= scalarOnly ->
//    trim -> stripHtml -> trim) to `name` / `venue_name` / `venue_address` on
//    POST / (create) and, since the rename fix, on PUT /:id (update) as well,
//    so a host cannot store a tag by renaming a flock. That is the write-side
//    control and it is deliberately NOT the control this file leans on.
//
//    esc() runs on every single interpolated value anyway, and that is defence
//    in depth on purpose. A serverless OG renderer builds raw HTML out of
//    values it did not write, fetched over the network from a service that can
//    change without this file changing, so it has to be safe on its own: the
//    only assumption that survives a refactor on the other side of that
//    request is "trust nothing". It is the same principle the map popup fix
//    applied: harden the sink whether or not the source is already clean.

// The bound the server actually enforces, which is LINK_TOKEN_PARAM_MIN 8 to
// LINK_TOKEN_PARAM_MAX 64 in backend/routes/guest.js.
const TOKEN_RE = /^[A-Za-z0-9]{8,64}$/;

// A venue's /plan/<place id> link: the shape in src/lib/planLink.js.
const PLACE_RE = /^[A-Za-z0-9_-]{6,128}$/;

const CANONICAL_HOST = 'https://www.flockcorp.com';

// Absolute, on the canonical host, because several scrapers do not follow the apex -> www
// redirect when fetching an image.
const OG_IMAGE = CANONICAL_HOST + '/og-image.png?v=b3512f5c';
const OG_IMAGE_ALT = 'Flock. Nurturing friendship, one flock at a time.';

// The per-flock card URL carries a signature when OG_CARD_SECRET is set.
const OG_CARD_SECRET_MIN = 32;

let shortCardSecretLogged = false;

// The trimmed secret, or '' when it is unset or too short. The line it logs
// names the length and never the value.
function cardSecret() {
  const raw = typeof process !== 'undefined' && process.env ? process.env.OG_CARD_SECRET : undefined;
  const secret = typeof raw === 'string' ? raw.trim() : '';
  if (secret.length >= OG_CARD_SECRET_MIN) return secret;
  if (secret && !shortCardSecretLogged) {
    shortCardSecretLogged = true;
    console.error('invite-preview: OG_CARD_SECRET is ' + secret.length + ' characters; under '
      + OG_CARD_SECRET_MIN + ' it counts as unset, so card URLs go out unsigned.');
  }
  return '';
}

function cardSignature(secret, name, when, going) {
  return crypto.createHmac('sha256', secret)
    .update(name + '\n' + when + '\n' + going)
    .digest('base64url')
    .slice(0, 22);
}

// { n, w, g } plus s when the secret is set; the same object, untouched,
// when it is not.
function signedCardQuery(query) {
  const secret = cardSecret();
  if (!secret) return query;
  return Object.assign({}, query, { s: cardSignature(secret, query.n, query.w, query.g) });
}

// Preview bots give up fast.
const UPSTREAM_TIMEOUT_MS = 2500;

// "9:00 PM EDT" read in California is correct and legible; a bare "9:00 PM" would have
// been a guess.
const DISPLAY_TZ = 'America/New_York';

// Verbatim from public/index.html, so a fallback preview is indistinguishable
// from what the site serves today (flockDescription.test.js holds it there).
const DEFAULT_TITLE = 'Flock | Nurturing friendship, one flock at a time';
const DEFAULT_DESCRIPTION =
  'Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for '
  + 'bringing friends together and venues to life.';

// Escaped rather than literal so this file stays pure ASCII and cannot pick up mojibake
// from a tool that guesses the encoding wrong.
const DOT = String.fromCharCode(0xb7);
const ELLIPSIS = String.fromCharCode(0x2026);

const API_BASE = String(
  process.env.REACT_APP_API_URL || 'https://api.flockcorp.com'
).replace(/\/+$/, '');


// Every value that reaches the document goes through this.
function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// C0 controls, DEL, and C1 controls become spaces.
function stripControls(text) {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    out += (code < 0x20 || (code >= 0x7f && code <= 0x9f)) ? ' ' : ch;
  }
  return out;
}

// Cutting an escaped string can slice "&amp;" into "&am", which is a broken entity in an
// attribute.
function clean(value, max) {
  // Anything that is not already text is treated as absent rather than stringified.
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const normalized = stripControls(String(value))
    .replace(/\s+/g, ' ')
    .trim();
  const points = Array.from(normalized);
  if (points.length <= max) return normalized;
  return points.slice(0, max - 1).join('').trimEnd() + ELLIPSIS;
}


// Returns '' for a missing or unparseable time, which every caller treats as "no time
// yet" rather than as an error.
function whenLabel(iso) {
  if (!iso) return '';
  const at = new Date(iso);
  if (isNaN(at.getTime())) return '';
  try {
    const dayOpts = { timeZone: DISPLAY_TZ, weekday: 'short', month: 'short', day: 'numeric' };
    // A plan five months out reading "Fri, Jan 9" with no year is the kind of small
    // ambiguity that makes someone answer for the wrong night.
    if (at.getUTCFullYear() !== new Date().getUTCFullYear()) dayOpts.year = 'numeric';
    const day = new Intl.DateTimeFormat('en-US', dayOpts).format(at);
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone: DISPLAY_TZ,
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(at);
    return day + ' at ' + time;
  } catch (err) {
    // A Node build without full ICU throws RangeError on a named timezone. The
    // date alone still beats saying nothing, and never throws.
    return at.toISOString().slice(0, 10);
  }
}

// A plan that is on every week, on its own clock: chat apps keep the first card a link got, so
// it names no one date.
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function weeklyLabel(weekly) {
  const day = weekly ? WEEKDAYS[weekly.day] : '';
  const clock = weekly ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(weekly.time)) : null;
  if (!day || !clock) return '';
  const hour = Number(clock[1]);
  return 'Every ' + day + ' at ' + (((hour + 11) % 12) + 1) + ':' + clock[2] + (hour < 12 ? ' AM' : ' PM');
}

// Build the title and description a bot will show.
const MAX_TITLE = 90;
const MAX_DESCRIPTION = 160;

function composed(title, description) {
  return { title: clean(title, MAX_TITLE), description: clean(description, MAX_DESCRIPTION) };
}

function describe(payload) {
  const flock = (payload && payload.flock) || {};
  // flocks.name and flocks.venue_name are both VARCHAR(255); users.name feeds
  // `host`, which the server has already reduced to a first name.
  const name = clean(flock.name, 60);
  const host = clean(payload && payload.host, 24);
  const venue = clean(flock.chosenVenue, 48);
  const status = String(flock.status || '');
  const date = whenLabel(flock.when);
  const when = weeklyLabel(flock.weekly) || date;

  const going = Number(payload && payload.going);
  const goingLabel = Number.isFinite(going) && going > 0 ? going + ' going' : '';

  // A plan that is off is not an invitation. One nobody locked in is 'cancelled' the morning after
  // too (backend/services/flockSweep.js), so past its time it is only over.
  if (status === 'cancelled' && !(new Date(flock.when || NaN).getTime() < Date.now())) {
    return composed(
      (name || 'This plan') + ' was called off',
      date ? 'Nothing to answer. It was set for ' + date + '.' : 'Nothing to answer.'
    );
  }
  if (status === 'cancelled' || status === 'completed') {
    return composed(
      (name || 'This plan') + (status === 'completed' ? ' already happened' : ' is over'),
      date ? 'It was ' + date + '. Answers and votes are closed.' : 'Answers and votes are closed.'
    );
  }

  let title;
  if (host && name) title = host + ' invited you to ' + name;
  else if (host) title = host + ' invited you to a plan';
  else if (name) title = "You're invited to " + name;
  else title = DEFAULT_TITLE;

  // Date and time first, then where, then how many. Middot separated to match
  // how the invite page itself sets out the same three facts.
  const bits = [when || 'Time not set yet'];
  if (venue) bits.push(venue);
  if (goingLabel) bits.push(goingLabel);

  // The card fields for the per-flock og:image (/api/invite-og).
  const out = composed(title, bits.join(' ' + DOT + ' '));
  out.card = {
    name: name || 'A night out',
    when: when || 'Time not set yet',
    going: Number.isFinite(going) && going > 0 ? going : 0,
  };
  return out;
}


// Values mirror src/website/GuestInvite.css so the rare human who lands here sees the
// same paper, not an unstyled document.
const PAGE_CSS = ''
  + ':root{--ip-paper:#f1ede0;--ip-ink:#16283d;--ip-ink-3:#55637a;--ip-accent:#2d5a87;--ip-on-accent:#f4efe3}'
  + '@media (prefers-color-scheme:dark){:root{--ip-paper:#0f172a;--ip-ink:#f4efe3;--ip-ink-3:#9aa4b2;'
  + '--ip-accent:#8fb4d6;--ip-on-accent:#0f172a;color-scheme:dark}}'
  + '*{box-sizing:border-box}'
  + 'body{margin:0;background:var(--ip-paper);color:var(--ip-ink-3);'
  + "font-family:'Hanken Grotesk',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.6;overflow-wrap:break-word}"
  + '.ip{max-width:34rem;margin:0 auto;padding:clamp(20px,5vw,48px) clamp(16px,5vw,40px) 72px}'
  + '.ip-brand{margin:0 0 clamp(24px,6vw,40px);font-size:15px;font-weight:800;letter-spacing:-.02em}'
  + '.ip-brand a{color:var(--ip-ink);text-decoration:none}'
  + 'h1{margin:0 0 12px;font-size:clamp(26px,6vw,38px);line-height:1.15;letter-spacing:-.02em;color:var(--ip-ink)}'
  + '.ip-meta{margin:0 0 28px;font-size:16px}'
  + '.ip-cta{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 20px;'
  + 'border-radius:10px;background:var(--ip-accent);color:var(--ip-on-accent);font-weight:600;text-decoration:none}'
  + '.ip-foot{margin:28px 0 0;font-size:14px}';

// og:url is the field that decides where the tap lands.
function renderPage(opts) {
  const title = esc(opts.title);
  const description = esc(opts.description);
  // Per-flock image when the copy carries a card, the static banner otherwise.
  const ogImage = opts.card
    ? CANONICAL_HOST + '/api/invite-og?' + new URLSearchParams(signedCardQuery({
        n: opts.card.name,
        w: opts.card.when,
        g: String(opts.card.going),
      })).toString()
    : OG_IMAGE;
  const ogImageAlt = opts.card ? opts.card.name + ' on Flock' : OG_IMAGE_ALT;
  // A plan started on the website is shared as /w/<token>, a path the iPhone app does not claim.
  const at = opts.path === 'w' ? '/w/' : opts.path === 'plan' ? '/plan/' : '/i/';
  const url = opts.token ? esc(CANONICAL_HOST + at + opts.token) : '';
  // Relative so it stays on whichever host served the page (www, or a preview
  // deployment).
  const href = opts.token ? esc(at + opts.token + '?open=1') : '/';

  return '<!doctype html>\n'
    + '<html lang="en">\n'
    + '<head>\n'
    + '<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<meta name="robots" content="noindex, noarchive">\n'
    + '<title>' + title + '</title>\n'
    + '<meta name="description" content="' + description + '">\n'
    + '<meta property="og:type" content="website">\n'
    + '<meta property="og:site_name" content="Flock">\n'
    + '<meta property="og:locale" content="en_US">\n'
    + '<meta property="og:title" content="' + title + '">\n'
    + '<meta property="og:description" content="' + description + '">\n'
    + (url ? '<meta property="og:url" content="' + url + '">\n' : '')
    + '<meta property="og:image" content="' + esc(ogImage) + '">\n'
    + '<meta property="og:image:width" content="1200">\n'
    + '<meta property="og:image:height" content="630">\n'
    + '<meta property="og:image:type" content="image/png">\n'
    + '<meta property="og:image:alt" content="' + esc(ogImageAlt) + '">\n'
    + '<meta name="twitter:card" content="summary_large_image">\n'
    + '<meta name="twitter:title" content="' + title + '">\n'
    + '<meta name="twitter:description" content="' + description + '">\n'
    + '<meta name="twitter:image" content="' + esc(ogImage) + '">\n'
    + '<meta name="twitter:image:alt" content="' + esc(OG_IMAGE_ALT) + '">\n'
    + '<style>' + PAGE_CSS + '</style>\n'
    + '</head>\n'
    + '<body>\n'
    + '<main class="ip">\n'
    + '<p class="ip-brand"><a href="/">Flock</a></p>\n'
    + '<h1>' + title + '</h1>\n'
    + '<p class="ip-meta">' + description + '</p>\n'
    + '<p><a class="ip-cta" href="' + href + '">' + (opts.path === 'plan' ? 'Start a plan here' : 'Open the invite') + '</a></p>\n'
    + '<p class="ip-foot">Flock is a free app for sorting out where a group is going.</p>\n'
    + '</main>\n'
    + '</body>\n'
    + '</html>\n';
}

//   MISS -> private, no-store, unconditionally. This is the whole point. A
//           Railway cold start, a 429, or a two second blip must not be written
//           into a shared cache under the invite's URL, because every later
//           share of that same link would then preview generically for as long
//           as the entry lived. Per Vercel's cacheable-response rules `private`
//           and `no-store` each independently disqualify a response from the
//           CDN, so this is belt and braces on purpose.
function cacheHeaders(res, cacheable) {
  if (cacheable) {
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=600, stale-while-revalidate=3600');
    res.setHeader('Vary', 'User-Agent');
  } else {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  }
}

// Vercel applies a function's own headers over the ones vercel.json sets for the same
// route, so the /i/(.*) security headers are restated here rather than assumed.
function send(res, html, cacheable) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Robots-Tag', 'noindex, noarchive');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  cacheHeaders(res, cacheable);
  // Node suppresses the body itself on a HEAD request, so this is correct for
  // both of the methods preview bots actually use.
  res.end(html);
}

function sendGeneric(res, token, path) {
  send(res, renderPage({
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    token: token || '',
    path,
  }), false);
}

// The rewrite supplies ?token=<path segment>, and Vercel merges the request's original
// query string in alongside it.
function pickOne(values) {
  const distinct = values.filter((v, i) => values.indexOf(v) === i);
  return distinct.length === 1 ? distinct[0] : undefined;
}

function readToken(req) {
  let value;

  const raw = req && req.query ? req.query.token : undefined;
  if (Array.isArray(raw)) value = pickOne(raw);
  else if (typeof raw === 'string') value = raw;

  // req.query is supplied by Vercel's Node runtime.
  if (value === undefined && req && typeof req.url === 'string') {
    try {
      const all = new URL(req.url, 'http://localhost').searchParams.getAll('token');
      if (all.length === 1) value = all[0];
      else if (all.length > 1) value = pickOne(all);
    } catch (err) {
      // An unparseable url is just a missing token.
    }
  }

  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return TOKEN_RE.test(trimmed) ? trimmed : '';
}

// path is 'i', or 'w' for the link of a plan started on the website.
async function serve(req, res, path) {
  let token = '';
  try {
    token = readToken(req);

    // Malformed, missing, or ambiguous.
    if (!token) {
      sendGeneric(res, '', path);
      return;
    }

    if (typeof fetch !== 'function') {
      sendGeneric(res, token, path);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    let payload = null;
    try {
      // The token is proven /^[A-Za-z0-9]{8,64}$/ above, so there is nothing here that
      // could alter the path.
      const upstream = await fetch(API_BASE + '/api/guest/' + encodeURIComponent(token), {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'FlockInvitePreview/1.0 (+https://www.flockcorp.com)',
        },
      });
      // 400 malformed, 404 revoked or unknown, 429 rate limited, 5xx down.
      // Every one of them is a generic preview, never an error page.
      if (upstream.status !== 200) {
        sendGeneric(res, token, path);
        return;
      }
      payload = await upstream.json();
    } finally {
      clearTimeout(timer);
    }

    // A 200 whose body is not the documented shape is treated exactly like a failed
    // fetch.
    if (!payload || typeof payload !== 'object'
      || !payload.flock || typeof payload.flock !== 'object') {
      sendGeneric(res, token, path);
      return;
    }

    const copy = describe(payload);
    send(res, renderPage({ title: copy.title, description: copy.description, card: copy.card || null, token: token, path }), true);
  } catch (err) {
    // Aborts, DNS failures, malformed JSON, anything at all.
    console.error('invite-preview: falling back to default tags:', (err && err.name) || 'Error');
    try {
      sendGeneric(res, token, path);
    } catch (sendErr) {
      // Headers are already flushed. Nothing useful is left to do, and throwing
      // from here would be the 500 this whole file exists to avoid.
    }
  }
}

// The verified venue's name, or '' when there is none or the read fails.
async function venueNameOf(place) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(API_BASE + '/api/venues/public-name/' + encodeURIComponent(place), {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'FlockInvitePreview/1.0 (+https://www.flockcorp.com)' },
    });
    if (upstream.status !== 200) return '';
    const body = await upstream.json();
    return clean(body && body.name, 55);
  } catch (err) {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function venue(req, res) {
  const raw = req && req.query ? req.query.place : '';
  const place = typeof raw === 'string' && PLACE_RE.test(raw) ? raw : '';
  if (!place) {
    sendGeneric(res, '', 'plan');
    return;
  }
  const name = await venueNameOf(place);
  const copy = composed(
    name ? 'Plan a meetup at ' + name + ' with your friends' : 'Plan a meetup here with your friends',
    'Pick a time and send one link. Your friends answer and vote without downloading an app.'
  );
  send(res, renderPage({ title: copy.title, description: copy.description, token: place, path: 'plan' }), false);
}

function handler(req, res) {
  return serve(req, res, 'i');
}

module.exports = handler;
// The same card for /w/<token> (functions/_middleware.js).
module.exports.webPlan = (req, res) => serve(req, res, 'w');
// A venue's /plan/<place id> link.
module.exports.venue = venue;

// Named handles for unit testing. Vercel treats the function itself as the
// handler and ignores extra properties hung off it.
module.exports.describe = describe;
module.exports.esc = esc;
module.exports.clean = clean;
module.exports.whenLabel = whenLabel;
module.exports.renderPage = renderPage;
module.exports.readToken = readToken;
module.exports.TOKEN_RE = TOKEN_RE;
module.exports.cardSignature = cardSignature;
module.exports.signedCardQuery = signedCardQuery;
module.exports.OG_CARD_SECRET_MIN = OG_CARD_SECRET_MIN;
