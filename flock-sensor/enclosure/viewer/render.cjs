// Renders the build sheet's pictures from the 3D viewer.
//
//   node viewer/render.cjs
//
// Serves viewer/index.html with preview/flux-assembly.glb beside it on a local
// port, opens it in headless Chrome through Playwright (the copy the frontend
// already installs, or the one FLUX_PLAYWRIGHT names), and saves one PNG per
// view into preview/. It also prints the paper check to
// paper/flux-paper-check.pdf, at its exact size.
const http = require('http');
const fs = require('fs');
const path = require('path');

const HERE = path.resolve(__dirname, '..');
const PW = process.env.FLUX_PLAYWRIGHT || path.resolve(HERE, '..', '..', 'frontend', 'node_modules', 'playwright');
const { chromium } = require(PW);

const FILES = {
  '/': path.join(__dirname, 'index.html'),
  '/index.html': path.join(__dirname, 'index.html'),
  '/flux-assembly.glb': path.join(HERE, 'preview', 'flux-assembly.glb'),
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.glb': 'model/gltf-binary' };

const VIEWS = [
  ['Assembled', 'flux-assembled'], ['Front', 'flux-front'], ['Back', 'flux-back'], ['Inside', 'flux-inside'],
  ['Step 1', 'flux-step1'], ['Step 2', 'flux-step2'], ['Step 3', 'flux-step3'],
  ['Step 4', 'flux-step4'], ['Step 5', 'flux-step5'], ['Step 6', 'flux-step6'], ['Step 7', 'flux-step7'],
  ['On the wall', 'flux-arm'], ['From below', 'flux-below'],
];

(async () => {
  const server = http.createServer((req, res) => {
    const file = FILES[req.url.split('#')[0].split('?')[0]];
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    // FLUX_ANGLE=d3d11 (or metal) draws on the graphics card: the software
    // renderer lets a hairline of the posts through the front's face.
    args: ['--use-gl=angle', `--use-angle=${process.env.FLUX_ANGLE || 'swiftshader'}`, '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1050 }, deviceScaleFactor: 1 });
    page.on('console', m => { if (m.type() === 'error') console.error('page:', m.text()); });
    await page.goto(`http://127.0.0.1:${port}/index.html#render`);
    await page.waitForFunction(() => window.fluxReady === true, null, { timeout: 120000 });
    for (const [view, name] of VIEWS) {
      await page.evaluate(v => window.fluxShow(v), view);
      await page.waitForTimeout(400);
      await page.locator('canvas').screenshot({ path: path.join(HERE, 'preview', `${name}.png`) });
      console.log(`preview/${name}.png`);
    }
    // The exploded view with its part names, 2400 px wide: drawn by the page
    // itself (window.fluxLabelled) because the names are not in the 3D scene.
    const big = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
    big.on('console', m => { if (m.type() === 'error') console.error('page:', m.text()); });
    await big.goto(`http://127.0.0.1:${port}/index.html#render`);
    await big.waitForFunction(() => window.fluxReady === true, null, { timeout: 120000 });
    await big.evaluate(() => window.fluxShow('Exploded'));
    await big.waitForTimeout(600);
    const url = await big.evaluate(() => window.fluxLabelled());
    fs.writeFileSync(path.join(HERE, 'preview', 'flux-exploded.png'), Buffer.from(url.split(',')[1], 'base64'));
    console.log('preview/flux-exploded.png');
    const paper = await browser.newPage();
    await paper.goto('file://' + path.join(HERE, 'paper', 'flux-paper-check.html').replace(/\\/g, '/'));
    await paper.pdf({ path: path.join(HERE, 'paper', 'flux-paper-check.pdf'), preferCSSPageSize: true });
    console.log('paper/flux-paper-check.pdf');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
