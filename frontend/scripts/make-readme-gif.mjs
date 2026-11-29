#!/usr/bin/env node
/**
 * make-readme-gif.mjs: .github/readme/flock-demo.gif, the README's short walk
 * through a plan: start it, pick a place, vote, share a budget, see how busy
 * it will be, lock it in.
 *
 * Each step is one of the site's own captures (public/screenshots, -v4: the
 * real interface on a seeded account, invented places, Flock's own generated
 * venue photographs, no Google Maps photo) in a phone on the site's navy, with
 * the step named beside it. Steps hold for a beat and cross-fade into the next.
 * The frames are drawn here with Playwright in the site's own faces, and
 * Python (Pillow) joins them into the GIF.
 *
 * Run:  node scripts/make-readme-gif.mjs        (from frontend/)
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '..');
const OUT = path.resolve(FRONTEND_DIR, '..', '.github', 'readme', 'flock-demo.gif');

const STEPS = [
  { shot: 'create', title: 'Start a plan', line: 'Name it, pick a night, invite your people.' },
  { shot: 'chat', title: 'Pick a place together', line: 'Drop venues into the group chat.' },
  { shot: 'vote', title: 'Vote on where to go', line: 'Everyone gets a vote. The group picks.' },
  { shot: 'budget', title: 'Share a budget, privately', line: 'The group only sees one rounded number.' },
  { shot: 'crowd-dial', title: 'See how busy it will be', line: 'Flock’s own model forecasts the crowd.' },
  { shot: 'still-in', title: 'Lock it in', line: 'See who is still in on the night.' },
];

const W = 820;
const H = 560;
const uri = (rel, type) => `data:${type};base64,${fs.readFileSync(path.join(FRONTEND_DIR, rel)).toString('base64')}`;
const logo = uri('public/flock-logo.png', 'image/png');
const display = uri('src/fonts/Fraunces-var.woff2', 'font/woff2');
const body = uri('src/fonts/HankenGrotesk-var.woff2', 'font/woff2');

const scene = (step, i) => `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face { font-family: 'Fraunces'; src: url(${display}) format('woff2'); font-weight: 100 900; }
  @font-face { font-family: 'Hanken Grotesk'; src: url(${body}) format('woff2'); font-weight: 100 900; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: #0b1a2e; font-family: 'Hanken Grotesk', sans-serif; }
  .brand { position: absolute; left: 48px; top: 40px; display: flex; align-items: center; gap: 12px; color: #f4efe3; font-weight: 700; font-size: 19px; }
  .brand img { width: 40px; height: 40px; border-radius: 50%; }
  .copy { position: absolute; left: 48px; top: 0; bottom: 0; width: 430px; display: flex; flex-direction: column; justify-content: center; }
  .count { color: #F4C6CF; font-weight: 700; font-size: 15px; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 14px; }
  h1 { font-family: 'Fraunces', Georgia, serif; font-variation-settings: 'opsz' 144; font-weight: 600; font-size: 44px; line-height: 1.08; color: #f4efe3; }
  p { margin-top: 16px; font-size: 20px; line-height: 1.4; color: rgba(244, 239, 227, 0.82); }
  .dots { position: absolute; left: 48px; bottom: 44px; display: flex; gap: 8px; }
  .dots i { width: 8px; height: 8px; border-radius: 50%; background: rgba(244, 239, 227, 0.25); }
  .dots i.on { background: #F4C6CF; }
  .phone { position: absolute; right: 70px; top: 26px; width: 236px; height: 510px; border-radius: 36px;
           background: #05101e; border: 1px solid rgba(244, 239, 227, 0.22); padding: 9px; }
  .phone img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; border-radius: 28px; }
</style></head><body>
  <div class="brand"><img src="${logo}" alt="">Flock</div>
  <div class="copy">
    <div class="count">Step ${i + 1} of ${STEPS.length}</div>
    <h1>${step.title}</h1>
    <p>${step.line}</p>
  </div>
  <div class="dots">${STEPS.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('')}</div>
  <div class="phone"><img src="${uri(`public/screenshots/${step.shot}-dark-v4@2x.webp`, 'image/webp')}" alt=""></div>
</body></html>`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-gif-'));
const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  for (const [i, step] of STEPS.entries()) {
    await page.setContent(scene(step, i), { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const ok = await page.evaluate(() => document.fonts.check('600 44px Fraunces') && document.fonts.check('500 20px "Hanken Grotesk"'));
    if (!ok) throw new Error('fonts did not load; refusing to draw the GIF in fallback type');
    await page.screenshot({ path: path.join(tmp, `step-${i}.png`) });
  }
} finally {
  await browser.close();
}

// Join: each step holds 1.9 s, then five frames cross-fade into the next.
const py = `
import glob, os, sys
from PIL import Image
d, out, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
steps = [Image.open(os.path.join(d, f'step-{i}.png')).convert('RGB') for i in range(n)]
frames, durations = [], []
for i, s in enumerate(steps):
    frames.append(s); durations.append(1900)
    nxt = steps[(i + 1) % n]
    for k in range(1, 6):
        frames.append(Image.blend(s, nxt, k / 6)); durations.append(70)
# one palette drawn from every step, so no step's photos lose their colours
w, h = steps[0].size
sheet = Image.new('RGB', (w, h * n))
for i, s in enumerate(steps):
    sheet.paste(s, (0, h * i))
pal = sheet.quantize(colors=256, method=Image.Quantize.MEDIANCUT)
q = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
q[0].save(out, save_all=True, append_images=q[1:], duration=durations, loop=0, optimize=True, disposal=1)
print(os.path.getsize(out))
`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
const size = execFileSync('python', ['-I', '-c', py, tmp, OUT, String(STEPS.length)], { encoding: 'utf8' }).trim();
console.log(`wrote ${OUT} (${W}x${H}, ${Math.round(Number(size) / 1024)} KB)`);
fs.rmSync(tmp, { recursive: true, force: true });
