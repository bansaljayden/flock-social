#!/usr/bin/env node
/**
 * make-readme-art.mjs: the two 3D drawings in the README's research section.
 *
 *   .github/readme/starling-3d.png  the Starling drawing from /ai (StarlingGraphic.js),
 *                                   captured from the live page, so it is the same
 *                                   drawing the site shows
 *   .github/readme/owl-3d.png       Owl, drawn here in the same isometric style: one
 *                                   thermal frame, the network's layers, and the
 *                                   counted room
 *
 * Run:  node scripts/make-readme-art.mjs        (from frontend/; the Starling capture
 *       needs the network, the Owl drawing does not)
 *
 * The Owl frame is drawn, not recorded: three warm people and a hot mug in a cool
 * room, in a thermal palette, at the camera's 4:3 shape.
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.resolve(FRONTEND_DIR, '..', '.github', 'readme');

const T = {
  paper: '#f9f8f4', plate: '#fdfcf9', ink: '#16283d', ink3: '#586473', navy: '#0b1a2e',
  steel: '#2d5a87', steelLift: '#6d9ac3', cream2: '#c8c3b2', cream3: '#98937f',
  amber: '#b97a12', rule: 'rgba(22, 40, 61, 0.12)', band: '#efede8',
};

// The /ai page's projection: x runs down to the right, y down to the left, z up.
const CX = 25;
const SY = 14.5;
const K = 29;
const iso = (x, y, z = 0) => [(x - y) * CX, (x + y) * SY - z * K];
const pts = (list) => list.map(([x, y, z]) => iso(x, y, z).map((v) => v.toFixed(1)).join(',')).join(' ');
const poly = (list, attrs) => `<polygon points="${pts(list)}" ${attrs}/>`;
const EDGE = `stroke="${T.ink}" stroke-opacity="0.5" stroke-width="0.8" stroke-linejoin="round"`;
const lineAttrs = ([x1, y1], [x2, y2]) => `x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"`;

// A box from (x0,y0,z0) to (x1,y1,z1): the three faces the viewer sees.
function box([x0, y0, z0], [x1, y1, z1], fill) {
  return [
    poly([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], `fill="${fill.left}" ${EDGE}`),
    poly([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], `fill="${fill.right}" ${EDGE}`),
    poly([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], `fill="${fill.top}" ${EDGE}`),
  ].join('\n');
}

// The thermal frame: a 4:3 panel standing at x = 0, y 0..FW, z above its base.
const FW = 5.6;
const FH = 4.2;
const BASE = 0.12;
const COLS = 32;
const ROWS = 24;
// u runs along y, which reads right to left on screen; v runs top to bottom.
const PEOPLE = [
  { u: 0.2, v: 0.56 },
  { u: 0.47, v: 0.5 },
  { u: 0.74, v: 0.6 },
];
const MUG = { u: 0.9, v: 0.84 };
const INFERNO = ['#1b0c41', '#3b0f70', '#641a80', '#8c2981', '#b73779', '#de4968', '#f7705c', '#fe9f6d', '#fecf92', '#fcfdbf'];
function heat(u, v) {
  let h = 0.12 + 0.05 * Math.sin(u * 23 + v * 7) * Math.cos(v * 17);
  for (const p of PEOPLE) {
    const body = Math.exp(-(((u - p.u) / 0.055) ** 2 + ((v - p.v - 0.08) / 0.16) ** 2) / 2);
    const head = Math.exp(-(((u - p.u) / 0.04) ** 2 + ((v - p.v + 0.17) / 0.05) ** 2) / 2);
    h = Math.max(h, 0.85 * body, 0.97 * head);
  }
  h = Math.max(h, 0.75 * Math.exp(-(((u - MUG.u) / 0.025) ** 2 + ((v - MUG.v) / 0.03) ** 2) / 2));
  return Math.min(0.999, h);
}
const color = (h) => INFERNO[Math.floor(h * INFERNO.length)];

function frame() {
  const out = [box([-0.3, -0.15, 0], [0.12, FW + 0.15, BASE], { left: T.cream2, right: T.cream3, top: T.plate })];
  for (let i = 0; i < COLS; i += 1) {
    for (let j = 0; j < ROWS; j += 1) {
      const y0 = (i / COLS) * FW;
      const y1 = ((i + 1) / COLS) * FW;
      const z1 = BASE + FH - (j / ROWS) * FH;
      const z0 = BASE + FH - ((j + 1) / ROWS) * FH;
      const c = color(heat((i + 0.5) / COLS, (j + 0.5) / ROWS));
      out.push(poly([[0, y0, z0], [0, y1, z0], [0, y1, z1], [0, y0, z1]], `fill="${c}" stroke="${c}" stroke-width="0.6"`));
    }
  }
  out.push(poly([[0, 0, BASE], [0, FW, BASE], [0, FW, FH + BASE], [0, 0, FH + BASE]], `fill="none" stroke="${T.ink}" stroke-width="1.4"`));
  return out.join('\n');
}

// Owl's layers as thin feature maps that shrink as the frame becomes features.
const CY = FW / 2;
const CZ = 2.3;
const D = 0.16;
const LAYERS = [
  { x: 2.3, w: 2.3, h: 3.4 },
  { x: 3.55, w: 1.9, h: 2.8 },
  { x: 4.8, w: 1.5, h: 2.2 },
  { x: 6.05, w: 1.1, h: 1.65 },
  { x: 7.3, w: 0.75, h: 1.1 },
];
function layer(l) {
  const y0 = CY - l.w;
  const y1 = CY + l.w;
  const z0 = CZ - l.h / 2;
  const z1 = CZ + l.h / 2;
  const x1 = l.x + D;
  const out = [box([l.x, y0, z0], [x1, y1, z1], { left: T.steel, right: T.steelLift, top: T.steel })];
  // the map's cells, on the face the viewer sees
  const n = Math.max(3, Math.round(l.w * 2.2));
  const m = Math.max(3, Math.round(l.h * 1.6));
  for (let i = 1; i < n; i += 1) {
    const y = y0 + ((y1 - y0) * i) / n;
    out.push(`<line ${lineAttrs(iso(x1, y, z0), iso(x1, y, z1))} stroke="${T.steel}" stroke-width="0.8" stroke-opacity="0.7"/>`);
  }
  for (let j = 1; j < m; j += 1) {
    const z = z0 + ((z1 - z0) * j) / m;
    out.push(`<line ${lineAttrs(iso(x1, y0, z), iso(x1, y1, z))} stroke="${T.steel}" stroke-width="0.8" stroke-opacity="0.7"/>`);
  }
  return out.join('\n');
}

// The counted room, on the floor: a point on every person, and a box with a
// name on the mug.
const ROOM = { x0: 9.6, x1: 14.4, y0: 0.4, y1: 5.2, z: 0.2 };
function cylinder(x, y, z, r, h) {
  const ring = [];
  for (let a = 0; a < 32; a += 1) {
    const t = (a / 32) * Math.PI * 2;
    ring.push([x + r * Math.cos(t), y + r * Math.sin(t)]);
  }
  // the outline of the side: the ring's front half, low, then high
  const across = ([px, py]) => px - py;
  const front = ring.filter(([px, py]) => px + py >= x + y - 1e-9).sort((a, b) => across(a) - across(b));
  const side = [...front.map(([px, py]) => [px, py, z]), ...front.slice().reverse().map(([px, py]) => [px, py, z + h])];
  return poly(side, `fill="${T.navy}"`)
    + poly(ring.map(([px, py]) => [px, py, z + h]), `fill="${T.steel}" stroke="${T.navy}" stroke-width="1"`);
}
function room() {
  const out = [box([ROOM.x0, ROOM.y0, 0], [ROOM.x1, ROOM.y1, ROOM.z], { left: T.cream2, right: T.cream3, top: T.plate })];
  const spots = PEOPLE
    .map((p) => ({ x: ROOM.x0 + 1.0 + p.v * 2.6, y: ROOM.y0 + p.u * (ROOM.y1 - ROOM.y0) }))
    .sort((a, b) => (a.x + a.y) - (b.x + b.y));
  for (const s of spots) out.push(cylinder(s.x, s.y, ROOM.z, 0.34, 1.1));
  const mug = { x: ROOM.x0 + 1.0 + MUG.v * 2.6, y: ROOM.y0 + MUG.u * (ROOM.y1 - ROOM.y0) };
  out.push(box([mug.x - 0.22, mug.y - 0.22, ROOM.z], [mug.x + 0.22, mug.y + 0.22, ROOM.z + 0.45], { left: '#a06a10', right: '#7d520b', top: T.amber }));
  return { svg: out.join('\n'), mug };
}

function arrow(a, b) {
  const [x1, y1] = iso(...a);
  const [x2, y2] = iso(...b);
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const hx = x2 - 9 * Math.cos(ang);
  const hy = y2 - 9 * Math.sin(ang);
  const l = [hx - 5 * Math.sin(ang), hy + 5 * Math.cos(ang)];
  const r = [hx + 5 * Math.sin(ang), hy - 5 * Math.cos(ang)];
  return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="${T.ink3}" stroke-width="1.4" stroke-dasharray="4 4"/>`
    + `<polygon points="${x2.toFixed(1)},${y2.toFixed(1)} ${l[0].toFixed(1)},${l[1].toFixed(1)} ${r[0].toFixed(1)},${r[1].toFixed(1)}" fill="${T.ink3}"/>`;
}

const FLOOR = { x0: -1.2, x1: 15.6, y0: -1.2, y1: 6.8 };
function floor() {
  const { x0, x1, y0, y1 } = FLOOR;
  const out = [poly([[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]], `fill="${T.paper}" fill-opacity="0.7"`)];
  for (let x = x0; x <= x1 + 1e-9; x += 1.2) out.push(`<line ${lineAttrs(iso(x, y0), iso(x, y1))} stroke="${T.rule}"/>`);
  for (let y = y0; y <= y1 + 1e-9; y += 1.2) out.push(`<line ${lineAttrs(iso(x0, y), iso(x1, y))} stroke="${T.rule}"/>`);
  return out.join('\n');
}

function text(x, y, words, cls, anchor = 'middle') {
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" class="${cls}" text-anchor="${anchor}">${words}</text>`;
}

function owlSvg() {
  const r = room();
  const parts = [floor(), frame()];
  parts.push(arrow([0.25, CY, CZ], [LAYERS[0].x - 0.1, CY, CZ]));
  LAYERS.forEach((l, i) => {
    parts.push(layer(l));
    const next = LAYERS[i + 1];
    if (next) parts.push(arrow([l.x + D + 0.1, CY, CZ], [next.x - 0.1, CY, CZ]));
  });
  const last = LAYERS[LAYERS.length - 1];
  parts.push(arrow([last.x + D + 0.15, CY, CZ - 0.3], [ROOM.x0 + 0.5, CY, ROOM.z + 0.6]));
  parts.push(r.svg);

  // Labels: the frame's above it, Owl's to the right of its first layer's top
  // corner, the room's (with the mug's) below its front corner.
  const fTop = iso(0, 0, FH + BASE);
  const [fcx] = iso(0, FW / 2, FH);
  const [ox, oy] = iso(LAYERS[0].x + D, CY - LAYERS[0].w, CZ + LAYERS[0].h / 2);
  const [rx, ry] = iso(ROOM.x1, ROOM.y1, 0);
  parts.push(text(fcx, fTop[1] - 34, 'One thermal frame', 'lab'));
  parts.push(text(fcx, fTop[1] - 14, '160 × 120 temperatures', 'note'));
  parts.push(text(ox + 26, oy - 12, 'Owl', 'lab', 'start'));
  parts.push(text(ox + 26, oy + 8, '718,550 weights, run on the sensor', 'note', 'start'));
  parts.push(text(rx, ry + 34, '3 people', 'lab'));
  parts.push(text(rx, ry + 54, 'a point on each person; the hot mug is named, not counted', 'note'));

  const corners = [iso(FLOOR.x0, FLOOR.y0), iso(FLOOR.x1, FLOOR.y0), iso(FLOOR.x1, FLOOR.y1), iso(FLOOR.x0, FLOOR.y1), fTop];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const minX = Math.min(...xs) - 16;
  const maxX = Math.max(...xs, ox + 300, rx + 230) + 16;
  const minY = Math.min(...ys, fTop[1] - 34) - 110;
  const maxY = Math.max(...ys, ry + 60) + 24;
  const cx = (minX + maxX) / 2;
  const title = text(cx, minY + 44, 'Owl counts people from heat', 'title')
    + text(cx, minY + 74, 'Every frame is read on the sensor and forgotten. Only the count leaves.', 'sub');
  return { svg: parts.join('\n') + title, box: [minX, minY, maxX - minX, maxY - minY] };
}

const body = fs.readFileSync(path.join(FRONTEND_DIR, 'src/fonts/HankenGrotesk-var.woff2')).toString('base64');
const { svg, box: vb } = owlSvg();
const W = 1120;
const H = Math.round((W * vb[3]) / vb[2]);
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face { font-family: 'Hanken Grotesk'; src: url(data:font/woff2;base64,${body}) format('woff2'); font-weight: 100 900; }
  html, body { margin: 0; background: ${T.band}; }
  svg { display: block; font-family: 'Hanken Grotesk', sans-serif; }
  .title { fill: ${T.ink}; font-size: 30px; font-weight: 700; letter-spacing: -0.01em; }
  .sub { fill: ${T.ink3}; font-size: 17px; }
  .lab { fill: ${T.ink}; font-size: 20px; font-weight: 700; }
  .note { fill: ${T.ink3}; font-size: 15px; }
</style></head><body>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${vb.map((v) => v.toFixed(1)).join(' ')}">${svg}</svg>
</body></html>`;

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const owl = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await owl.setContent(html, { waitUntil: 'load' });
  await owl.evaluate(() => document.fonts.ready);
  if (!(await owl.evaluate(() => document.fonts.check('700 20px "Hanken Grotesk"')))) throw new Error('Hanken Grotesk did not load');
  await owl.locator('svg').screenshot({ path: path.join(OUT_DIR, 'owl-3d.png') });
  console.log(`wrote .github/readme/owl-3d.png (${W * 2}x${H * 2})`);

  if (!process.argv.includes('--owl-only')) {
    const site = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
    await site.goto('https://www.flockcorp.com/ai', { waitUntil: 'networkidle' });
    await site.locator('figure.sg').first().screenshot({ path: path.join(OUT_DIR, 'starling-3d.png') });
    console.log('wrote .github/readme/starling-3d.png (from flockcorp.com/ai)');
  }
} finally {
  await browser.close();
}
