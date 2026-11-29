#!/usr/bin/env node
/**
 * make-readme-banner.mjs: regenerates .github/readme/banner.png, the banner at
 * the top of the repository's README.
 *
 * It is the link-preview card (make-og-image.mjs) in a wider frame, which is
 * the home page's first screen made small: the night city behind the hero
 * under the hero's navy, the tagline in cream, one plain line, the address,
 * and three real screens of the app on the right, cropped by the bottom edge
 * the way the hero's carousel runs under the fold. The screens are the site's
 * own captures (public/screenshots, -v4), whose venue pictures are Flock's own
 * generated photographs, so the banner carries no Google Maps photo.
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
const LINE = 'Plan nights out with friends and bring people to venues.';
const SITE = 'flockcorp.com';
const SCREENS = ['nest', 'chat', 'vote'];

const W = 1280;
const H = 520;

const uri = (rel, type) => `data:${type};base64,${fs.readFileSync(path.join(FRONTEND_DIR, rel)).toString('base64')}`;
const logo = uri('public/flock-logo.png', 'image/png');
const city = uri('public/hero-city-still.webp', 'image/webp');
const shots = SCREENS.map((s) => uri(`public/screenshots/${s}-dark-v4@2x.webp`, 'image/webp'));
const display = uri('src/fonts/Fraunces-var.woff2', 'font/woff2');
const body = uri('src/fonts/HankenGrotesk-var.woff2', 'font/woff2');

const html = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  @font-face { font-family: 'Fraunces'; src: url(${display}) format('woff2'); font-weight: 100 900; }
  @font-face { font-family: 'Hanken Grotesk'; src: url(${body}) format('woff2'); font-weight: 100 900; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${W}px; height: ${H}px; overflow: hidden; }
  body { position: relative; background: #0b1a2e; font-family: 'Hanken Grotesk', -apple-system, sans-serif; }
  .city { position: absolute; inset: -12px; background: url(${city}) center 40% / cover no-repeat;
          filter: blur(1.5px) brightness(1.05) saturate(1.15); }
  .shade { position: absolute; inset: 0; background: linear-gradient(90deg, rgba(11, 26, 46, 0.95) 0%,
           rgba(11, 26, 46, 0.86) 42%, rgba(11, 26, 46, 0.4) 70%, rgba(11, 26, 46, 0.25) 100%); }
  .copy { position: absolute; left: 76px; top: 0; bottom: 0; width: 640px; display: flex; flex-direction: column; justify-content: center; }
  .logo { width: 76px; height: 76px; margin-bottom: 30px; }
  .logo img { width: 100%; height: 100%; display: block; border-radius: 50%; }
  h1 { font-family: 'Fraunces', Georgia, serif; font-variation-settings: 'opsz' 144; font-weight: 600;
       font-size: 60px; line-height: 1.08; letter-spacing: -0.4px; color: #f4efe3; }
  .line { font-size: 24px; font-weight: 500; line-height: 1.36; color: rgba(244, 239, 227, 0.88); margin-top: 20px; max-width: 600px; text-wrap: balance; }
  .site { font-size: 20px; font-weight: 600; color: #F4C6CF; margin-top: 20px; }
  .shot { position: absolute; width: 196px; border-radius: 24px; overflow: hidden; border: 1px solid rgba(244, 239, 227, 0.28); }
  .shot img { display: block; width: 100%; }
  .a { left: 712px; top: 112px; }
  .b { left: 896px; top: 64px; }
  .c { left: 1080px; top: 132px; }
</style></head>
<body>
  <div class="city"></div>
  <div class="shade"></div>
  <div class="shot a"><img src="${shots[0]}" alt=""></div>
  <div class="shot b"><img src="${shots[1]}" alt=""></div>
  <div class="shot c"><img src="${shots[2]}" alt=""></div>
  <div class="copy">
    <div class="logo"><img src="${logo}" alt=""></div>
    <h1>${HEADLINE.replace(', ', ',<br>')}</h1>
    <p class="line">${LINE}</p>
    <p class="site">${SITE}</p>
  </div>
</body></html>`;

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const ok = await page.evaluate(() => document.fonts.check('600 60px Fraunces') && document.fonts.check('500 24px "Hanken Grotesk"'));
  if (!ok) throw new Error('fonts did not load; refusing to write a banner in fallback type');
  const fits = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const range = document.createRange();
    range.selectNodeContents(h1);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1);
    return {
      lines: new Set(rects.map((r) => Math.round(r.top))).size,
      right: Math.ceil(Math.max(...rects.map((r) => r.right))),
      firstShot: Math.floor(document.querySelector('.shot.a').getBoundingClientRect().left),
    };
  });
  if (fits.lines > 2) throw new Error(`the headline must fit on two lines, measured ${fits.lines}`);
  if (fits.right > fits.firstShot - 8) throw new Error('the headline runs into the screens');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await page.screenshot({ path: OUT, type: 'png' });
  console.log(`wrote ${OUT} (${W * 2}x${H * 2}, ${Math.round(fs.statSync(OUT).size / 1024)} KB)`);
} finally {
  await browser.close();
}
