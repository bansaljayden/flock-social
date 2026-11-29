#!/usr/bin/env node
/**
 * make-og-image.mjs: regenerates frontend/public/og-image.png.
 *
 * This is the 1200x630 card every link preview shows: iMessage, Slack,
 * Twitter, Discord, anything that reads og:image. It carries the headline as
 * BAKED PIXELS, which is the whole reason this script exists.
 *
 * The card was previously made by hand, once, in August 2026, and nothing in
 * the repo recorded how. So when the hero headline changed on 2026-09-05 the
 * image kept rendering the retired line while index.html, marketing-page.js
 * and invite-preview.js all advertised the new one in og:image:alt. Alt text
 * that disagrees with its own image is worse than no alt text: a screen
 * reader announces a sentence that is not on the card, and every human sees
 * dead copy on the most-shared surface the product has.
 *
 * So the rule is: THE HEADLINE BELOW AND THE ONE IN LandingPage.js ARE THE
 * SAME SENTENCE, and `src/__tests__/ogImageCopy.test.js` fails if they drift.
 * Change the hero, run this, commit the PNG.
 *
 * Since 2026-11-29 the card is the home page's first screen, made small: the
 * night city behind the hero (public/hero-city-still.webp) under the hero's
 * navy, the tagline in the hero's cream Fraunces, one plain line saying what
 * Flock does ("Plan nights out with friends and bring people to venues."),
 * the address, and two real screens of the app on the right, cropped by the
 * card's bottom edge the way the hero's carousel runs under the fold. The
 * screens are the site's own captures (public/screenshots, -v4), whose venue
 * pictures are Flock's own generated photographs, so the card carries no
 * Google Maps photo. Before, it was the tagline on the site's off-white beside
 * an earlier chat capture with drawn venue pictures.
 *
 * Run:  node scripts/make-og-image.mjs          (from frontend/)
 *       node scripts/make-og-image.mjs --out=/tmp/preview.png
 *
 * Needs no network: both faces are the site's own files in src/fonts, inlined.
 * It still waits on document.fonts.ready and asserts both loaded, because a
 * silent fallback to Georgia would produce a plausible-looking card in the
 * wrong typeface and nobody would notice until it was public. The PNG is
 * palette-compressed to stay under the 300 KB the test allows.
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '..');

const argOut = process.argv.find((a) => a.startsWith('--out='));
const OUT = argOut
  ? path.resolve(argOut.slice('--out='.length))
  : path.join(FRONTEND_DIR, 'public', 'og-image.png');

/* The card's copy. The headline is duplicated in the page and in the meta
   tags, and the test named in the header is what keeps the three in
   agreement. The address is plain text, never a button. */
const HEADLINE = 'Nurturing friendship, one flock at a time.';
/* What Flock does, in one plain line under the tagline (his words,
   2026-11-29: "plan nights out with friends and bring people to the
   venues"). */
const LINE = 'Plan nights out with friends and bring people to venues.';
const SITE = 'flockcorp.com';

/* The two screens: a chat where the group picks a place, and the vote. */
const SCREENS = ['screenshots/chat-dark-v4@2x.webp', 'screenshots/vote-dark-v4@2x.webp'];

/* Brand tokens, read off src/website/LandingPage.css. */
const NAVY = '#0b1a2e';
const CREAM = '#f4efe3';
const BLUSH = '#F4C6CF';

const dataUri = (rel, type) => `data:${type};base64,${fs
  .readFileSync(path.join(FRONTEND_DIR, rel))
  .toString('base64')}`;

const logo = dataUri('public/flock-logo.png', 'image/png');
const city = dataUri('public/hero-city-still.webp', 'image/webp');
const shots = SCREENS.map((s) => dataUri(path.join('public', s), 'image/webp'));
const display = dataUri('src/fonts/Fraunces-var.woff2', 'font/woff2');
const body = dataUri('src/fonts/HankenGrotesk-var.woff2', 'font/woff2');

const html = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  @font-face { font-family: 'Fraunces'; src: url(${display}) format('woff2'); font-weight: 100 900; }
  @font-face { font-family: 'Hanken Grotesk'; src: url(${body}) format('woff2'); font-weight: 100 900; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1200px; height: 630px; overflow: hidden; }
  body { position: relative; background: ${NAVY}; font-family: 'Hanken Grotesk', -apple-system, sans-serif; }
  .city {
    position: absolute; inset: -12px;
    background: url(${city}) center 40% / cover no-repeat;
    filter: blur(1.5px) brightness(1.05) saturate(1.15);
  }
  /* The hero's navy, heavier behind the words. */
  .shade {
    position: absolute; inset: 0;
    background: linear-gradient(90deg, rgba(11, 26, 46, 0.95) 0%, rgba(11, 26, 46, 0.86) 44%,
      rgba(11, 26, 46, 0.45) 72%, rgba(11, 26, 46, 0.3) 100%);
  }
  .copy {
    position: absolute; left: 64px; top: 0; bottom: 0; width: 640px;
    display: flex; flex-direction: column; justify-content: center;
  }
  .logo { width: 72px; height: 72px; margin-bottom: 30px; }
  .logo img { width: 100%; height: 100%; display: block; border-radius: 50%; }
  /* Two lines, broken after the comma, as the hero sets it. */
  h1 {
    font-family: 'Fraunces', Georgia, serif;
    font-variation-settings: 'opsz' 144;
    font-weight: 600; font-size: 64px; line-height: 1.08; letter-spacing: -0.4px;
    color: ${CREAM};
  }
  .line { font-size: 25px; font-weight: 500; line-height: 1.36; color: rgba(244, 239, 227, 0.88); margin-top: 22px; max-width: 540px; text-wrap: balance; }
  .site { font-size: 20px; font-weight: 600; color: ${BLUSH}; margin-top: 22px; }
  .shot {
    position: absolute; width: 214px; border-radius: 26px; overflow: hidden;
    border: 1px solid rgba(244, 239, 227, 0.28);
  }
  .shot img { display: block; width: 100%; }
  .a { left: 712px; top: 92px; }
  .b { left: 950px; top: 150px; }
</style></head>
<body>
  <div class="city"></div>
  <div class="shade"></div>
  <div class="shot a"><img src="${shots[0]}" alt=""></div>
  <div class="shot b"><img src="${shots[1]}" alt=""></div>
  <div class="copy">
    <div class="logo"><img src="${logo}" alt=""></div>
    <h1>${HEADLINE.replace(', ', ',<br>')}</h1>
    <p class="line">${LINE}</p>
    <p class="site">${SITE}</p>
  </div>
</body></html>`;

const { chromium } = await import('playwright');
const { default: sharp } = await import('sharp');

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);

  const loaded = await page.evaluate(() => ({
    display: document.fonts.check('600 64px Fraunces'),
    body: document.fonts.check('500 25px "Hanken Grotesk"'),
  }));
  if (!loaded.display || !loaded.body) {
    throw new Error(
      `fonts did not load (Fraunces: ${loaded.display}, Hanken Grotesk: ${loaded.body}). ` +
        'Refusing to write a card in fallback type.'
    );
  }

  /* The headline must hold to two lines, and nothing may spill out of the
     card. Both are silent failures in a PNG. */
  const fits = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const range = document.createRange();
    range.selectNodeContents(h1);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1);
    const copy = document.querySelector('.copy').getBoundingClientRect();
    return {
      lines: new Set(rects.map((r) => Math.round(r.top))).size,
      textRight: Math.ceil(Math.max(...rects.map((r) => r.right))),
      firstShot: Math.floor(document.querySelector('.shot.a').getBoundingClientRect().left),
      copyBottom: copy.bottom,
    };
  });
  if (fits.lines > 2) throw new Error(`the headline must fit on TWO lines, measured ${fits.lines}. Reduce font-size.`);
  if (fits.textRight > fits.firstShot - 8) throw new Error(`the headline runs into the screens (${fits.textRight} > ${fits.firstShot}).`);

  const raw = await page.screenshot({ type: 'png' });
  const png = await sharp(raw).png({ palette: true, quality: 90, colors: 256, dither: 0.6, compressionLevel: 9 }).toBuffer();
  fs.writeFileSync(OUT, png);
  const kb = Math.round(png.length / 1024);
  if (kb >= 300) throw new Error(`the card is ${kb} KB; the test allows under 300.`);
  console.log(`wrote ${path.relative(FRONTEND_DIR, OUT) || OUT} (1200x630, ${kb} KB)`);
} finally {
  await browser.close();
}
