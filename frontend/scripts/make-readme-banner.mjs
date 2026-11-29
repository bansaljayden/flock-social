#!/usr/bin/env node
/**
 * make-readme-banner.mjs: regenerates .github/readme/banner.png, the banner at
 * the top of the repository's README.
 *
 * It is the link-preview card (make-og-image.mjs) in a wider frame: the
 * tagline and the plain line under it on the site's off-white, beside two
 * real screens of the app on the navy panel. Both screens are the earlier
 * captures in frontend/screenshots/, with invented venues and drawn pictures,
 * so the banner carries no Google Maps photo.
 *
 * Run:  node scripts/make-readme-banner.mjs        (from frontend/)
 *
 * Needs no network: both faces are the site's own files in src/fonts,
 * inlined, and the script refuses to write a banner in fallback type.
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '..');
const OUT = path.resolve(FRONTEND_DIR, '..', '.github', 'readme', 'banner.png');

const HEADLINE = 'Nurturing friendship, one flock at a time.';
const LINE = 'Flock is how a group decides where to go out.';
const SITE = 'flockcorp.com';

// The same tokens as the card and src/website/LandingPage.css.
const PAPER = '#f9f8f4';
const INK = '#16283d';
const STEEL = '#2d5a87';
const NAVY = '#0b1a2e';

const W = 1280;
const H = 520;

const dataUri = (rel, type) => `data:${type};base64,${fs
  .readFileSync(path.join(FRONTEND_DIR, rel))
  .toString('base64')}`;

const logo = dataUri('public/flock-logo.png', 'image/png');
const chat = dataUri('screenshots/chat-dark@2x.webp', 'image/webp');
const nest = dataUri('screenshots/nest-light@2x.webp', 'image/webp');
const display = dataUri('src/fonts/Fraunces-var.woff2', 'font/woff2');
const body = dataUri('src/fonts/HankenGrotesk-var.woff2', 'font/woff2');

const html = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  @font-face { font-family: 'Fraunces'; src: url(${display}) format('woff2'); font-weight: 100 900; }
  @font-face { font-family: 'Hanken Grotesk'; src: url(${body}) format('woff2'); font-weight: 100 900; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${W}px; height: ${H}px; overflow: hidden; }
  body {
    background: ${PAPER};
    display: grid;
    grid-template-columns: minmax(0, 1fr) 600px;
    font-family: 'Hanken Grotesk', -apple-system, sans-serif;
  }
  .copy { padding: 0 32px 0 76px; display: flex; flex-direction: column; justify-content: center; }
  .logo { width: 84px; height: 84px; margin-bottom: 34px; }
  .logo img { width: 100%; height: 100%; display: block; border-radius: 50%; }
  h1 {
    font-family: 'Fraunces', Georgia, serif;
    font-variation-settings: 'opsz' 144;
    font-weight: 600;
    font-size: 60px;
    line-height: 1.1;
    letter-spacing: -0.4px;
    color: ${INK};
  }
  .line { font-size: 24px; font-weight: 500; line-height: 1.35; color: ${INK}; margin-top: 22px; }
  .site { font-size: 21px; font-weight: 600; color: ${STEEL}; margin-top: 22px; }
  /* Two screens on the navy panel, cropped by the bottom edge like a plate. */
  .panel { background: ${NAVY}; position: relative; overflow: hidden; }
  .panel .shot {
    position: absolute;
    width: 250px;
    border-radius: 26px;
    overflow: hidden;
    border: 1px solid rgba(244, 239, 227, 0.18);
  }
  .panel .shot img { display: block; width: 100%; }
  .a { left: 52px; top: 60px; }
  .b { left: 326px; top: 104px; }
  /* The home screen starts just above "Start a flock", below the demo
     greeting and the Tonight row. */
  .b img { margin-top: -122px; }
</style></head>
<body>
  <div class="copy">
    <div class="logo"><img src="${logo}" alt=""></div>
    <h1>${HEADLINE.replace(', ', ',<br>')}</h1>
    <p class="line">${LINE}</p>
    <p class="site">${SITE}</p>
  </div>
  <div class="panel">
    <div class="shot a"><img src="${chat}" alt=""></div>
    <div class="shot b"><img src="${nest}" alt=""></div>
  </div>
</body></html>`;

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => ({
    display: document.fonts.check('600 60px Fraunces'),
    body: document.fonts.check('500 24px "Hanken Grotesk"'),
  }));
  if (!loaded.display || !loaded.body) {
    throw new Error(`fonts did not load (Fraunces: ${loaded.display}, Hanken Grotesk: ${loaded.body})`);
  }
  const fits = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const range = document.createRange();
    range.selectNodeContents(h1);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1);
    return {
      lines: new Set(rects.map((r) => Math.round(r.top))).size,
      textRight: Math.ceil(Math.max(...rects.map((r) => r.right))),
      columnRight: Math.floor(h1.getBoundingClientRect().right),
      scrollH: document.body.scrollHeight,
      scrollW: document.body.scrollWidth,
    };
  });
  if (fits.lines > 2) throw new Error(`the headline must fit on two lines, measured ${fits.lines}`);
  if (fits.textRight > fits.columnRight) throw new Error('the headline runs past its column');
  if (fits.scrollH > H || fits.scrollW > W) throw new Error(`content overflows (${fits.scrollW}x${fits.scrollH})`);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await page.screenshot({ path: OUT, type: 'png' });
  console.log(`wrote ${OUT} (${W * 2}x${H * 2}, ${Math.round(fs.statSync(OUT).size / 1024)} KB)`);
} finally {
  await browser.close();
}
