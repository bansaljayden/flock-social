'use strict';

const crypto = require('crypto');
const { esc, queryParam } = require('./_request.js');

// /api/invite-preview - per-request share tags for guest invite links.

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


const yearIn = (at) => new Intl.DateTimeFormat('en-US', { timeZone: DISPLAY_TZ, year: 'numeric' }).format(at);

// Returns '' for a missing or unparseable time, which every caller treats as "no time
// yet" rather than as an error.
function whenLabel(iso) {
  if (!iso) return '';
  const at = new Date(iso);
  if (isNaN(at.getTime())) return '';
  try {
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone: DISPLAY_TZ,
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(at);
    // Midnight is the end of the day before it, as the page has it (website/GuestInvite.js).
    const on = /^12:00\sAM/.test(time) ? new Date(at.getTime() - 60000) : at;
    const dayOpts = { timeZone: DISPLAY_TZ, weekday: 'short', month: 'short', day: 'numeric' };
    // A plan five months out reading "Fri, Jan 9" with no year is the kind of small
    // ambiguity that makes someone answer for the wrong night.
    if (yearIn(on) !== yearIn(new Date())) dayOpts.year = 'numeric';
    const day = new Intl.DateTimeFormat('en-US', dayOpts).format(on);
    return day + ' at ' + time.replace(/^12:00\sAM/, 'midnight').replace(/^12:00\sPM/, 'noon');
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
  if (weekly.time === '00:00') return 'Every ' + WEEKDAYS[(weekly.day + 6) % 7] + ' at midnight';
  if (weekly.time === '12:00') return 'Every ' + day + ' at noon';
  return 'Every ' + day + ' at ' + (((hour + 11) % 12) + 1) + ':' + clock[2] + (hour < 12 ? ' AM' : ' PM');
}

// What friends are asked to pick between, by name while there are two: "Vote: F1 Arcade or Bowlero".
function voteLabel(payload) {
  const places = ((payload && Array.isArray(payload.venues) && payload.venues) || [])
    .map((v) => clean(String((v && v.venue_name) || '').split(',')[0], 32))
    .filter(Boolean);
  if (places.length < 2) return '';
  return places.length === 2 && places[0] !== places[1] ? 'Vote: ' + places.join(' or ') : 'Vote on ' + places.length + ' places';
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

  // A plan that is off is not an invitation. One nobody locked in is 'cancelled' too, twelve hours
  // after its time (backend/services/flockSweep.js), so from then on it is only over.
  if (status === 'cancelled' && !(new Date(flock.when || NaN).getTime() + 12 * 60 * 60 * 1000 < Date.now())) {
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

  // Some chats show the title and nothing under it, so it says where too, unless that is up for a vote.
  const voting = status === 'planning' && Array.isArray(payload.venues) && payload.venues.length > 1;
  const place = voting ? '' : clean(clean(flock.chosenVenue, 255).split(',')[0], 40);
  const plan = place && !name.toLowerCase().includes(place.toLowerCase()) ? name + ' at ' + place : name;

  let title;
  if (host && name) title = host + ' invited you to ' + plan;
  else if (host) title = host + ' invited you to a plan';
  else if (name) title = "You're invited to " + plan;
  else title = DEFAULT_TITLE;

  // Date and time first, then where, then how many. Middot separated to match
  // how the invite page itself sets out the same three facts.
  const bits = [when || 'Time not set yet'];
  const vote = !venue && flock.status === 'planning' ? voteLabel(payload) : '';
  if (venue || vote) bits.push(venue || vote);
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

// A failed read is never cached: every later share of that link would preview as the plain page.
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

function readToken(req) {
  const value = queryParam(req, 'token');
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return TOKEN_RE.test(trimmed) ? trimmed : '';
}

// The backend's JSON answer, or null for anything but a 200.
async function askApi(path) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(API_BASE + path, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'FlockInvitePreview/1.0 (+https://www.flockcorp.com)' },
    });
    return upstream.status === 200 ? await upstream.json() : null;
  } finally {
    clearTimeout(timer);
  }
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

    const payload = await askApi('/api/guest/' + encodeURIComponent(token));

    // Revoked, rate limited, down or not the documented shape: a generic preview, never an error page.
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
  try {
    const body = await askApi('/api/venues/public-name/' + encodeURIComponent(place));
    return clean(body && body.name, 55);
  } catch (err) {
    return '';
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
