'use strict';
// GET /api/og/invite?n&w&g&s: THE INVITE SHARE CARD, DRAWN HERE The 1200x630 PNG an
// invite link's preview shows: the plan's name, when it is, and how many are going.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { UPSTREAM_TIMEOUT_MS, upstreamSignal } = require('../utils/upstream');

// The card: a copy of frontend/api/_og-card.js Constants and functions verbatim, so the
// two can be compared as text.

const CARD_W = 1200;
const CARD_H = 630;

const NAVY = '#0d2847';
const CREAM = '#f7f3e8';
const CREAM_DIM = 'rgba(247, 243, 232, 0.72)';
const RULE = 'rgba(247, 243, 232, 0.28)';

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  // Control characters and newlines have no business in a one-line label, and
  // stripping them here means a hostile flock name cannot reshape the card.
  const flat = value.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + '…' : flat;
}

/** Query object -> the three clamped display fields. */
function cardParams(query) {
  const q = query || {};
  const going = parseInt(q.g, 10);
  return {
    name: cleanText(q.n, 60) || 'A night out',
    when: cleanText(q.w, 44) || 'Time not set yet',
    going: Number.isInteger(going) && going > 0 ? Math.min(going, 999) : 0,
  };
}

function text(content, style) {
  return { type: 'div', props: { style, children: content } };
}

/** The 1200x630 element tree. Pure data in, pure structure out. */
function cardTree(params) {
  const metaBits = [params.when];
  if (params.going > 0) metaBits.push(`${params.going} going`);
  return {
    type: 'div',
    props: {
      style: {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: NAVY,
        padding: '72px 80px',
        fontFamily: 'sans-serif',
      },
      children: [
        text('FLOCK', {
          display: 'flex',
          fontSize: 30,
          fontWeight: 800,
          letterSpacing: 10,
          color: CREAM_DIM,
        }),
        {
          type: 'div',
          props: {
            style: { display: 'flex', flexDirection: 'column' },
            children: [
              text(params.name, {
                display: 'flex',
                fontSize: 84,
                fontWeight: 800,
                lineHeight: 1.06,
                letterSpacing: -2,
                color: CREAM,
              }),
              text(metaBits.join(' · '), {
                display: 'flex',
                marginTop: 26,
                fontSize: 36,
                fontWeight: 500,
                color: CREAM_DIM,
              }),
            ],
          },
        },
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderTop: `2px solid ${RULE}`,
              paddingTop: 34,
            },
            children: [
              text("You're invited. Vote on where it lands.", {
                display: 'flex',
                fontSize: 30,
                fontWeight: 600,
                color: CREAM,
              }),
              text('No app needed', {
                display: 'flex',
                fontSize: 26,
                fontWeight: 500,
                color: CREAM_DIM,
              }),
            ],
          },
        },
      ],
    },
  };
}

// The signature Same contract as the signer in frontend/api/invite-preview.js and the
// website proxy's check.
const MIN_SECRET = 32;
const SIGNATURE_RE = /^[A-Za-z0-9_-]{22}$/;

const announced = new Set();
function announceOnce(key, message) {
  if (announced.has(key)) return;
  announced.add(key);
  console.error(message);
}

// The one reader of OG_CARD_SECRET.
function cardSecret() {
  const raw = process.env.OG_CARD_SECRET;
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return null;
  if (value.length < MIN_SECRET) {
    announceOnce(
      `short-secret:${value.length}`,
      `[og-card] OG_CARD_SECRET is ${value.length} characters. Every invite preview publishes the card's three `
      + `fields and a MAC of them, so a secret under ${MIN_SECRET} characters can be worked out offline from one `
      + 'shared preview, and with it anyone can sign their own text onto a Flock card. It is treated as UNSET: '
      + 'GET /api/og/invite refuses every card and invite previews show the static banner. Generate a new value '
      + "with node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\" and set it here and "
      + 'on the website.'
    );
    return null;
  }
  return value;
}

function cardSignature(secret, n, w, g) {
  return crypto.createHmac('sha256', secret).update(n + '\n' + w + '\n' + g).digest('base64url').slice(0, 22);
}

// One string per field, or nothing.
function oneValue(value) {
  return typeof value === 'string' ? value : '';
}

// Why not the library's ImageResponse.
let realRenderer = null;
let rendererForTests = null;

// The one font entry the library builds for itself on every render
// (dist/index.node.js): same name, weight and style.
function fontList(data) {
  return [{ name: 'sans serif', data, weight: 700, style: 'normal' }];
}

function loadRenderer() {
  if (rendererForTests) return Promise.resolve(rendererForTests);
  if (!realRenderer) {
    realRenderer = (async () => {
      const ogDist = path.join(path.dirname(require.resolve('@vercel/og/package.json')), 'dist');
      const [satori, resvg, fontData, wasm] = await Promise.all([
        import('satori'),
        import('@resvg/resvg-wasm'),
        fs.promises.readFile(path.join(ogDist, 'noto-sans-v27-latin-regular.ttf')),
        fs.promises.readFile(require.resolve('@resvg/resvg-wasm/index_bg.wasm')),
      ]);
      await resvg.initWasm(wasm);
      return { satori: satori.default, Resvg: resvg.Resvg, fontData, sharedFonts: fontList(fontData) };
    })().catch((err) => {
      realRenderer = null;
      throw err;
    });
  }
  return realRenderer;
}

// Text the bundled font draws by itself: printable ASCII, Latin-1, and the curly quotes,
// dashes, bullet and ellipsis that phones type for you.
const SHARED_FONT_TEXT = /^[\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]*$/;

function usesSharedFont(params) {
  return SHARED_FONT_TEXT.test(params.name + params.when);
}

// The shared list must never grow, so a shared card that asks for anything
// fails instead (the gate above says it cannot happen).
async function refuseFallback() {
  const err = new Error('A card on the shared font list asked for a fallback.');
  err.name = 'SharedFontFallback';
  throw err;
}

async function drawPng(params, sharedFont, signal) {
  const { satori, Resvg, fontData, sharedFonts } = await loadRenderer();
  const svg = await satori(cardTree(params), {
    width: CARD_W,
    height: CARD_H,
    debug: false,
    fonts: sharedFont ? sharedFonts : fontList(fontData),
    loadAdditionalAsset: sharedFont ? refuseFallback : fallbackAssets(signal),
  });
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: CARD_W } });
  try {
    const image = resvg.render();
    try {
      return Buffer.from(image.asPng());
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
}

// Text the bundled font cannot draw For an emoji satori asks for a picture, and for
// another script a font.
const EMOJI_SVG = 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/';
const FONT_CSS = 'https://fonts.googleapis.com/css2?';
const FONT_FILES = 'https://fonts.gstatic.com/';
const RANGES_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Safari/537.36';
const FONT_FILE_AGENT = 'Mozilla/5.0 (Macintosh; U; Intel Mac OS X 10_6_8; de-at) AppleWebKit/533.21.1 (KHTML, like Gecko) Version/5.0.5 Safari/533.21.1';

// The Google Fonts families for each script code satori names, the table the library
// uses.
const FALLBACK_FAMILIES = Object.freeze({
  'ja-JP': ['Noto+Sans+JP'],
  'ko-KR': ['Noto+Sans+KR'],
  'zh-CN': ['Noto+Sans+SC'],
  'zh-TW': ['Noto+Sans+TC'],
  'zh-HK': ['Noto+Sans+HK'],
  'th-TH': ['Noto+Sans+Thai'],
  'bn-IN': ['Noto+Sans+Bengali'],
  'ar-AR': ['Noto+Sans+Arabic'],
  'ta-IN': ['Noto+Sans+Tamil'],
  'ml-IN': ['Noto+Sans+Malayalam'],
  'he-IL': ['Noto+Sans+Hebrew'],
  'te-IN': ['Noto+Sans+Telugu'],
  devanagari: ['Noto+Sans+Devanagari'],
  kannada: ['Noto+Sans+Kannada'],
  symbol: ['Noto+Sans+Symbols', 'Noto+Sans+Symbols+2'],
  math: ['Noto+Sans+Math'],
  unknown: ['Noto+Sans'],
});

// family -> the code points it covers, from its stylesheet. Keys come only
// from FALLBACK_FAMILIES, so this holds at most one entry per family there.
const familyRanges = new Map();

// Every download goes through this.
function downloadOnce(url, { headers, signal } = {}) {
  return fetch(url, { headers, signal: signal || upstreamSignal('cardAssets') });
}
let download = downloadOnce;

function refused(message) {
  const err = new Error(message);
  err.name = 'DownloadRefused';
  return err;
}

async function fetchOk(url, init) {
  const res = await download(url, init);
  if (!res || !res.ok) {
    try { await res.body.cancel(); } catch { /* nothing to free */ }
    throw refused('A font or emoji download was not answered with its file.');
  }
  return res;
}

async function loadRanges(families, signal) {
  const missing = families.filter((f) => !familyRanges.has(f));
  if (!missing.length) return;
  const url = FONT_CSS + missing.map((f) => `family=${f}&`).join('') + 'display=swap';
  const css = await (await fetchOk(url, { headers: { 'User-Agent': RANGES_AGENT }, signal })).text();
  const found = new Map();
  for (const block of css.split('@font-face').slice(1)) {
    const family = /font-family:\s*'([^']+)'/.exec(block);
    const ranges = /unicode-range:\s*([^;]+);/.exec(block);
    if (!family || !ranges) continue;
    const name = family[1].replace(/ /g, '+');
    const list = found.get(name) || [];
    for (const part of ranges[1].split(',')) {
      const [from, to] = part.trim().replace(/U\+/g, '').split('-').map((hex) => parseInt(hex, 16));
      list.push(to === undefined || Number.isNaN(to) ? from : [from, to]);
    }
    found.set(name, list);
  }
  if (missing.some((f) => !found.has(f))) throw refused('A font stylesheet left out a family it was asked for.');
  for (const f of missing) familyRanges.set(f, found.get(f));
}

function covers(family, ch) {
  const ranges = familyRanges.get(family);
  const point = ch.codePointAt(0);
  return !!ranges && !!point && ranges.some((r) => (typeof r === 'number' ? r === point : r[0] <= point && point <= r[1]));
}

async function fontFile(family, part, signal) {
  const url = `${FONT_CSS}family=${family}&text=${encodeURIComponent(part)}`;
  const css = await (await fetchOk(url, { headers: { 'User-Agent': FONT_FILE_AGENT }, signal })).text();
  const src = /src:\s*url\(([^)]+)\)\s*format\('(?:opentype|truetype)'\)/.exec(css);
  // Only Google's own font host: the API makes outside calls to the three
  // hosts named above and to nothing a stylesheet could point it at.
  if (!src || !src[1].startsWith(FONT_FILES)) throw refused('A font stylesheet named no font file.');
  return (await fetchOk(src[1], { signal })).arrayBuffer();
}

function twemojiName(grapheme) {
  const bare = grapheme.includes('\u200d') ? grapheme : grapheme.replace(/\ufe0f/g, '');
  return [...bare].map((ch) => ch.codePointAt(0).toString(16)).join('-');
}

// satori's loadAdditionalAsset for one render: (code, text) -> an emoji picture as a data
// URL, or the fallback fonts for that text.
function fallbackAssets(signal) {
  return async (code, chars) => {
    if (code === 'emoji') {
      const res = await fetchOk(`${EMOJI_SVG}${twemojiName(chars)}.svg`, { signal });
      return 'data:image/svg+xml;base64,' + btoa(await res.text());
    }
    const codes = code.split('|');
    const families = codes.flatMap((c) => (Object.hasOwn(FALLBACK_FAMILIES, c) ? FALLBACK_FAMILIES[c] : []));
    if (!families.length) return [];
    await loadRanges(families, signal);
    const partFor = new Map();
    for (const ch of chars) {
      const family = families.find((f) => covers(f, ch));
      if (family) partFor.set(family, (partFor.get(family) || '') + ch);
    }
    const files = await Promise.all([...partFor].map(([family, part]) => fontFile(family, part, signal)));
    return files.map((data, i) => ({
      name: `satori_${codes[i]}_fallback_${chars}`,
      data,
      weight: 400,
      style: 'normal',
      lang: codes[i] === 'unknown' ? undefined : codes[i],
    }));
  };
}

// Swapped only by __tests__/ogCard.test.js, to watch the lines below without
// drawing anything.
let drawCard = drawPng;

// A deadline for a card that downloads A shared card is CPU alone, 15 to 30 ms, and needs
// none.
const FALLBACK_DEADLINE_MS = UPSTREAM_TIMEOUT_MS.cardAssets;
let fallbackDeadlineMs = FALLBACK_DEADLINE_MS;

async function drawWithDeadline(params, shared) {
  if (shared) return drawCard(params, true);
  const controller = new AbortController();
  let timer = null;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('The card took too long to draw.');
      err.name = 'TimeoutError';
      controller.abort(err);
      reject(err);
    }, fallbackDeadlineMs);
    timer.unref();
  });
  const drawing = drawCard(params, false, controller.signal);
  // A render cut off by the deadline settles after nobody is listening.
  drawing.catch(() => {});
  try {
    return await Promise.race([drawing, deadline]);
  } finally {
    clearTimeout(timer);
    // Whatever this render still has in flight stops now, success or not.
    controller.abort();
  }
}

// Each kind of card gets its own line, because only a fallback render waits on the
// network: a slow download holds up other emoji and non-Latin cards, never the rest.
const MAX_WAITING = 8;
const PROXY_TIMEOUT_MS = 4000;
const FALLBACK_WAIT_MS = PROXY_TIMEOUT_MS - FALLBACK_DEADLINE_MS;
let fallbackWaitMs = FALLBACK_WAIT_MS;

function renderLine(maxWaitMs) {
  let running = false;
  const waiting = [];
  return {
    // Resolves true once this request holds the line, or false when the line
    // is already full or the wait runs out first.
    enter() {
      if (!running) {
        running = true;
        return Promise.resolve(true);
      }
      if (waiting.length >= MAX_WAITING) return Promise.resolve(false);
      return new Promise((resolve) => {
        const turn = { resolve, timer: null };
        const limit = maxWaitMs();
        if (Number.isFinite(limit)) {
          turn.timer = setTimeout(() => {
            const at = waiting.indexOf(turn);
            if (at !== -1) waiting.splice(at, 1);
            resolve(false);
          }, limit);
          turn.timer.unref();
        }
        waiting.push(turn);
      });
    },
    // The turn passes straight to the next in line, so a newcomer can never
    // overtake somebody who was already waiting.
    leave() {
      const next = waiting.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve(true);
      } else {
        running = false;
      }
    },
    state() {
      return { running: running ? 1 : 0, waiting: waiting.length };
    },
  };
}

const sharedLine = renderLine(() => Infinity);
const fallbackLine = renderLine(() => fallbackWaitMs);

// Recently drawn cards Every input is in the URL, so a card URL always draws the same
// picture.
const CACHE_MAX = 64;
const drawnCards = new Map();

function rememberCard(key, png) {
  drawnCards.delete(key);
  drawnCards.set(key, png);
  while (drawnCards.size > CACHE_MAX) drawnCards.delete(drawnCards.keys().next().value);
}

// The entry lives exactly as long as its render and is deleted when it settles, success
// or not.
const rendering = new Map();

// Resolves with the PNG, or with null when the line had no room for it.
async function drawInLine(key, params, shared) {
  const line = shared ? sharedLine : fallbackLine;
  if (!(await line.enter())) return null;
  try {
    const png = await drawWithDeadline(params, shared);
    rememberCard(key, png);
    return png;
  } finally {
    line.leave();
  }
}

function cardFor(key, params, shared) {
  let pending = rendering.get(key);
  if (!pending) {
    pending = drawInLine(key, params, shared).finally(() => rendering.delete(key));
    rendering.set(key, pending);
  }
  return pending;
}

// What the answer tells the website's proxy, Cloudflare and the preview bots.
const SHARED_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const FALLBACK_CACHE_CONTROL = 'public, max-age=3600';

const router = express.Router();

router.get('/invite', async (req, res) => {
  const refuse = (status, error) => res.status(status).set('Cache-Control', 'no-store').json({ error });
  try {
    const secret = cardSecret();
    const n = oneValue(req.query.n);
    const w = oneValue(req.query.w);
    const g = oneValue(req.query.g);
    const s = oneValue(req.query.s);
    // Checked here in the handler, the route's own authentication. The shape
    // test first, so the comparison always sees two 22-byte buffers.
    if (!secret || !SIGNATURE_RE.test(s)
      || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(cardSignature(secret, n, w, g)))) {
      return refuse(403, 'This card is not signed.');
    }

    const key = n + '\n' + w + '\n' + g;
    const params = cardParams({ n, w, g });
    const shared = usesSharedFont(params);
    // A card already drawn is served without queueing, so a full line never
    // turns a replayed real card into a 503.
    const png = drawnCards.get(key) || await cardFor(key, params, shared);
    if (!png) {
      res.set('Retry-After', '5');
      return refuse(503, 'Too many cards are being drawn. Try again in a moment.');
    }

    res.set({
      'Content-Type': 'image/png',
      'Cache-Control': shared ? SHARED_CACHE_CONTROL : FALLBACK_CACHE_CONTROL,
    });
    return res.send(png);
  } catch (err) {
    // The error's name only: a message from the renderer or a download can
    // carry card text.
    console.error('[og-card] could not draw a card:', (err && err.name) || 'Error');
    return refuse(503, 'The card could not be drawn.');
  }
});

module.exports = router;

module.exports.__testables = {
  CARD_W,
  CARD_H,
  cleanText,
  cardParams,
  cardTree,
  cardSignature,
  cardSecret,
  MIN_SECRET,
  usesSharedFont,
  loadRenderer,
  drawPng,
  fallbackAssets,
  FALLBACK_FAMILIES,
  MAX_WAITING,
  CACHE_MAX,
  FALLBACK_DEADLINE_MS,
  FALLBACK_WAIT_MS,
  SHARED_CACHE_CONTROL,
  FALLBACK_CACHE_CONTROL,
  lineState: () => ({
    shared: sharedLine.state(),
    fallback: fallbackLine.state(),
    cards: drawnCards.size,
    rendering: rendering.size,
    families: familyRanges.size,
  }),
  setDrawForTests: (fn) => { drawCard = fn || drawPng; },
  setRendererForTests: (renderer) => { rendererForTests = renderer || null; },
  setDownloadForTests: (fn) => { download = fn || downloadOnce; },
  setTimingForTests: (timing) => {
    fallbackDeadlineMs = (timing && timing.deadlineMs) || FALLBACK_DEADLINE_MS;
    fallbackWaitMs = (timing && timing.waitMs) || FALLBACK_WAIT_MS;
  },
  forgetCardsForTests: () => drawnCards.clear(),
  forgetRangesForTests: () => familyRanges.clear(),
};

// SAY IT AT BOOT. cardSecret() names a short secret the first time a card is
// asked for, which can be hours after a deploy, and the deploy log is where
// somebody looks when a variable has just changed. So production asks once at
// require time, the way routes/checkin.js does for NFC_TAG_SECRET, and here an
// unset secret is named too: until it is set on this service and on the
// website, every invite preview shows the static banner instead of its card,
// and nothing else would ever say why.
if (process.env.NODE_ENV === 'production') {
  const raw = process.env.OG_CARD_SECRET;
  if (typeof raw !== 'string' || !raw.trim()) {
    announceOnce(
      'unset',
      '[og-card] OG_CARD_SECRET is not set, so GET /api/og/invite refuses every card and invite previews show the '
      + 'static banner. Set the same value here and on the website (backend/.env.example says how) to draw them.'
    );
  } else {
    cardSecret();
  }
}
