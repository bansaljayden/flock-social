/**
 * /flux and /ai: what they say, what they show, and the slider that builds
 * the Flux case.
 *
 *   1. THE SLIDER. One number places every part (website/flux/fluxData.js).
 *      Its first stop has to be the exploded layout the labelled render was
 *      made from, its last the finished box on its stand, and every stop
 *      needs the render the bar shows where the 3D does not run.
 *   2. THE FILES. Each picture is written at two widths (scripts/
 *      flux_assets.py, and the pitch figures by hand); every srcset width is
 *      checked against the file's own header, AVIF and WebP both. The model
 *      is gzipped GLB, and the button that loads it states its size.
 *   3. THE COPY. Flux is a prototype, its door counter has never been read,
 *      Owl has not run in a venue, and neither page quotes an accuracy
 *      figure (those live on /research, with their limits). The sensor work
 *      asked for no battery life, no working 4G, no decibels and nothing that
 *      reads as surveillance; the site's legal wording asks for no "not a
 *      camera" and no "no tracking".
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false fluxPages
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const FRONTEND = path.join(__dirname, '..', '..');
const PUBLIC = path.join(FRONTEND, 'public');
const WEBSITE = path.join(__dirname, '..', 'website');

const data = require('../website/flux/fluxData');
const { MODEL_URL, MODEL_MB } = require('../website/flux/fluxModel');
const { IMAGES } = require('../website/FluxPage');
const { FIGURES } = require('../website/AiPage');

function webpWidth(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') throw new Error('not WebP');
  const fourcc = buf.toString('ascii', 12, 16);
  if (fourcc === 'VP8X') return (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
  if (fourcc === 'VP8 ') return ((buf[27] << 8) | buf[26]) & 0x3fff;
  if (fourcc === 'VP8L') return 1 + (((buf[22] & 0x3f) << 8) | buf[21]);
  throw new Error(`unexpected WebP container ${fourcc}`);
}

// AVIF is an ISO-BMFF file; the image's size is in its 'ispe' property box.
function avifWidth(buf) {
  if (buf.toString('ascii', 4, 8) !== 'ftyp') throw new Error('not AVIF');
  const at = buf.indexOf('ispe');
  if (at < 0) throw new Error('no ispe box');
  return buf.readUInt32BE(at + 8);
}

function checkPair(base, one, two) {
  const out = [];
  for (const [suffix, width] of [['', one], ['@2x', two]]) {
    for (const [ext, read] of [['webp', webpWidth], ['avif', avifWidth]]) {
      const rel = `${base}${suffix}.${ext}`;
      const file = path.join(PUBLIC, rel);
      if (!fs.existsSync(file)) { out.push(`${rel} missing`); continue; }
      const got = read(fs.readFileSync(file));
      if (got !== width) out.push(`${rel} is ${got}w, page says ${width}w`);
    }
  }
  return out;
}

// What reaches a reader: the server render's text and every alt.
function readerText(Page) {
  const html = renderToStaticMarkup(React.createElement(Page));
  const alts = [...html.matchAll(/alt="([^"]*)"/g)].map((m) => m[1]);
  const text = html.replace(/<[^>]+>/g, ' ');
  return `${text} ${alts.join(' ')}`.replace(/&#x27;|&#39;/g, '’').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
}

describe('the slider builds the case from the exploded layout to the stand', () => {
  const names = Object.keys(data.LOOK);

  test('stop 0 is the exploded render: every listed part at its offset, the inserts hidden', () => {
    for (const name of names) {
      const { offset, visible } = data.partAt(name, 0);
      if (name.startsWith('Stand')) {
        expect([name, visible]).toEqual([name, false]);
        continue;
      }
      expect([name, offset]).toEqual([name, data.EXPLODED[name] || [0, 0, 0]]);
      expect([name, visible]).toEqual([name, name !== 'Brass M3 inserts (8)']);
    }
    expect(data.poseAt(0)).toEqual({ tilt: 0, lift: 0 });
  });

  test('the last stop is the finished box: everything in place, leaning 12 degrees on its stand', () => {
    for (const name of names) {
      expect([name, data.partAt(name, data.LAST)]).toEqual([name, { visible: true, offset: [0, 0, 0] }]);
    }
    for (const cable of ['Cable: battery to PD board', 'Cable: back USB port to Pi USB', 'Cable: LINK light']) {
      expect(data.partAt(cable, data.LAST)).toEqual({ visible: true, offset: [0, 0, 0] });
    }
    expect(data.poseAt(data.LAST)).toEqual({ tilt: 12, lift: 20.46 });
  });

  test('every part moves continuously: no jump bigger than a few millimetres between close positions', () => {
    for (const name of names) {
      let last = data.partAt(name, 0).offset;
      for (let u = 0.01; u <= data.LAST + 1e-9; u += 0.01) {
        const { offset } = data.partAt(name, u);
        const jump = Math.hypot(offset[0] - last[0], offset[1] - last[1], offset[2] - last[2]);
        expect(jump).toBeLessThan(6);
        last = offset;
      }
    }
  });

  test('each step names itself, and the mark on its parts is zero at every stop', () => {
    expect(data.STEPS).toHaveLength(8);
    expect(data.stepAt(0)).toBe(0);
    expect(data.stepAt(0.4)).toBe(1);
    expect(data.stepAt(1)).toBe(1);
    expect(data.stepAt(6.5)).toBe(7);
    expect(data.stepAt(data.LAST)).toBe(data.LAST);
    for (let k = 0; k <= data.LAST; k += 1) {
      for (const name of names) expect(data.markAt(name, k)).toBe(0);
    }
    expect(data.markAt('7 inch touchscreen', 1.5)).toBeCloseTo(1);
    expect(data.markAt('7 inch touchscreen', 3.5)).toBe(0);
  });

  test('the camera starts at the exploded render\'s angle and ends at the finished box\'s', () => {
    const near = (got, want) => {
      got.dir.forEach((v, i) => expect(v).toBeCloseTo(want.dir[i], 9));
      expect(got.fov).toBeCloseTo(want.fov, 9);
      expect(got.zoom).toBeCloseTo(want.zoom, 9);
    };
    // The repo viewer's "Exploded" and "Assembled" views.
    near(data.viewAt(0), { dir: [1.0, -0.42, 0.42], fov: 26, zoom: 0.9 });
    near(data.viewAt(data.LAST), { dir: [0.62, -1.0, 0.42], fov: 32, zoom: 1 });
  });

  test('every stop has its render, at the widths the viewer asks for', () => {
    expect(data.STEPS[0].still).toBe('flux-exploded');
    expect(data.STEPS[data.LAST].still).toBe('flux-assembled');
    const problems = data.STEPS.flatMap((s) => (s.still === 'flux-exploded'
      ? checkPair(`/sensor/${s.still}`, 1100, 2200)
      : checkPair(`/sensor/${s.still}`, 700, 1400)));
    expect(problems).toEqual([]);
  });
});

describe('the files the pages name', () => {
  test('every picture on /flux and /ai exists at the widths its srcset claims', () => {
    const problems = [...Object.values(IMAGES), ...Object.values(FIGURES)]
      .flatMap((img) => checkPair(img.base, img.one, img.two));
    expect(problems).toEqual([]);
  });

  test('the model is gzipped GLB holding every part the slider places, and none of the wall', () => {
    const file = path.join(PUBLIC, MODEL_URL);
    const gz = fs.readFileSync(file);
    expect([gz[0], gz[1]]).toEqual([0x1f, 0x8b]);
    const glb = zlib.gunzipSync(gz);
    expect(glb.toString('ascii', 0, 4)).toBe('glTF');
    expect(glb.readUInt32LE(4)).toBe(2);
    const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
    const nodes = json.nodes.map((n) => n.name);
    for (const name of Object.keys(data.LOOK)) expect(nodes).toContain(name);
    expect(nodes.filter((n) => /CAMVATE|Arm screw|Wall/.test(n))).toEqual([]);
    // Decoded without WebAssembly: the site's CSP has no 'wasm-unsafe-eval'.
    expect(json.extensionsUsed || []).not.toContain('KHR_draco_mesh_compression');
    expect(json.extensionsUsed || []).not.toContain('EXT_meshopt_compression');
    // The button that loads it on Save-Data says what it costs.
    expect(`${(gz.length / 1048576).toFixed(1)} MB`).toBe(MODEL_MB);
  });

  test('no folder is named like a page, which would shadow the route on a static host', () => {
    for (const route of ['flux', 'ai']) expect(fs.existsSync(path.join(PUBLIC, route))).toBe(false);
  });

  test('the case renders, the model and the reel photographs are asked for with a version that moves with their bytes', () => {
    // /sensor/ is cached for a day with a week of stale-while-revalidate, so a
    // remade picture under an unchanged URL reaches returning visitors late
    // (on 2026-10-29 the first visit after a publish still got the old box).
    // So every URL to a file rewritten under its own name carries a ?v=, and
    // a hash ties each version to the files' bytes: rewrite them
    // (scripts/flux_assets.py, the reel photographs) and this fails until the
    // version is bumped and the new hash is written down here.
    const crypto = require('crypto');
    const hashOf = (urls) => {
      const h = crypto.createHash('sha256');
      for (const u of urls) h.update(fs.readFileSync(path.join(PUBLIC, u)));
      return h.digest('hex').slice(0, 16);
    };
    const { RENDER_QUERY } = require('../website/flux/fluxModel');
    expect(RENDER_QUERY).toMatch(/^\?v=\d+$/);

    // Pictures made once and given a new name when remade need no version.
    const FIXED = ['flux-inside-mockup', 'flux-tables-illustration', 'flux-tables-room', 'tables-tab-desktop-v2', 'tables-tab-phone-v2'];
    const page = renderToStaticMarkup(React.createElement(require('../website/FluxPage').default));
    const urls = [...page.matchAll(/\/sensor\/([^\s",?@.]+)[^\s",?]*(\?v=\d+)?/g)];
    expect(urls.length).toBeGreaterThan(20);
    expect(urls.filter((m) => !m[2] && !FIXED.includes(m[1])).map((m) => m[0])).toEqual([]);
    expect(urls.filter((m) => m[2] && m[2] !== RENDER_QUERY).map((m) => m[0])).toEqual([]);
    const viewer = fs.readFileSync(path.join(WEBSITE, 'flux', 'FluxViewer.js'), 'utf8');
    expect(viewer).toContain('fetchModel(MODEL_URL + RENDER_QUERY');

    const bases = [...new Set([
      ...data.STEPS.map((s) => `/sensor/${s.still}`),
      ...Object.values(IMAGES).filter((img) => img.q).map((img) => img.base),
    ])].sort();
    const renders = bases.flatMap((b) => ['.webp', '@2x.webp', '.avif', '@2x.avif'].map((x) => b + x)).concat(MODEL_URL);
    const RENDERS_AT = { '?v=3': '3b906a5a7a38cea8' };
    expect(`${RENDER_QUERY} ${hashOf(renders)}`).toBe(`${RENDER_QUERY} ${RENDERS_AT[RENDER_QUERY]}`);

    const HeroReel = require('../website/HeroReel').default;
    const { REEL } = require('../website/reelShots');
    const reel = renderToStaticMarkup(React.createElement(HeroReel, { shots: REEL }));
    const photos = [...reel.matchAll(/(\/sensor\/flux-real-[a-z]+(?:@2x)?\.webp)(\?v=\d+)?/g)];
    expect(photos.length).toBeGreaterThan(0);
    const photoQ = [...new Set(photos.map((m) => m[2] || 'none'))];
    expect(photoQ).toHaveLength(1);
    expect(photoQ[0]).toMatch(/^\?v=\d+$/);
    const PHOTOS_AT = { '?v=2': '665528a54e0dd11e' };
    const photoFiles = [...new Set(photos.map((m) => m[1]))].sort();
    expect(`${photoQ[0]} ${hashOf(photoFiles)}`).toBe(`${photoQ[0]} ${PHOTOS_AT[photoQ[0]]}`);
  });

  // three.js is about 150 KB gzipped. One static import anywhere else would put
  // it on the path of every page, with nothing looking any different.
  test('three is imported by the viewer\'s scene alone, and the viewer loads that on demand', () => {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === '__tests__' ? [] : walk(full);
      return /\.(js|jsx)$/.test(e.name) ? [full] : [];
    });
    const importsThree = /(?:from|import|require)\s*\(?\s*['"]three(?:\/[^'"]*)?['"]/;
    const users = walk(path.join(__dirname, '..'))
      .filter((f) => importsThree.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(path.join(__dirname, '..'), f));
    expect(users).toEqual([path.join('website', 'flux', 'fluxScene.js')]);
    const viewer = fs.readFileSync(path.join(WEBSITE, 'flux', 'FluxViewer.js'), 'utf8');
    expect(viewer).toMatch(/import\(\s*\/\* webpackChunkName: "flux-scene" \*\/\s*'\.\/fluxScene'\s*\)/);
    expect(viewer).not.toMatch(/^import[^;]*['"]\.\/fluxScene['"]/m);
    expect(fs.readFileSync(path.join(WEBSITE, 'FluxPage.js'), 'utf8')).not.toMatch(/fluxScene|['"]three['"]/);
  });
});

describe('what the two pages say', () => {
  const FluxPage = require('../website/FluxPage').default;
  const AiPage = require('../website/AiPage').default;
  // The server render shows the slider's first stop; the other stops'
  // captions and the 3D view's part names reach readers too, so every rule
  // below reads them as well.
  const flux = [readerText(FluxPage), ...data.STEPS.flatMap((s) => [s.title, s.caption]), ...Object.values(data.LABELS)].join(' ');
  const ai = readerText(AiPage);

  test('Flux says once where it stands, and claims no venue', () => {
    // Until 2026-11-27 the page carried one "hasn’t ... yet" line per part. It now
    // states the stage once, as what exists: a working unit on the bench and
    // a case designed in 3D. Nothing on either page says Flux runs in a venue.
    expect(flux).toContain('We’re building it now.');
    expect(flux).toContain('A working unit runs on our bench, and the case on this page is its 3D design.');
    expect(flux).not.toMatch(/runs in (a|your|every) venue|installed in/i);
    // The doorway sensor has never counted real people. It was wired and
    // reading at the sensor session's check of 2026-10-21, and the page said
    // so until 2026-11-26; since the bench session of 2026-11-24 it is switched
    // off on the Pi (DOOR_SENSOR=off) until shorter wires arrive.
    expect(flux).toContain('It looks down at a doorway from under the case to count people walking in and out.');
    expect(flux).not.toContain('wired up and reading');
    expect(flux).not.toContain('It hasn’t been wired up yet.');
    expect(flux).toContain('Venue trials come next.');
    // /ai states only what has been done (2026-11-28, the papers are final).
    expect(ai).not.toMatch(/come next/);
    // The pictures that are not of a real unit say so. Since 2026-11-28 the
    // qualifier is in each picture's alt text, where the captions under them
    // carried it before.
    expect(flux).toContain('A mockup of the planned Flux build with its back sheet off');
    expect(flux).toContain('Owl’s path through one frame of generated heat');
    expect(flux).toContain('A dining room in generated heat');
    expect(flux).toContain('The Tables tab on a computer, with demo data');
  });

  test('the table camera says what the privacy policy says, no more, and speaks of fitting it in the future', () => {
    // The camera went into the case design and into the privacy policy's
    // "Table camera (optional, off by default)" on 2026-10-28. The page
    // describes it in the policy's own terms and stops there.
    const privacy = fs.readFileSync(path.join(WEBSITE, 'PrivacyPolicy.js'), 'utf8');
    expect(privacy).toContain('Table camera (optional, off by default)');
    expect(flux).toContain('A small color camera, connected by USB, in the pill beside the heat camera.');
    expect(flux).toContain('off unless the venue turns it on');
    expect(flux).toContain('a cover sits over its lens except during a check');
    expect(flux).toContain('Once the table camera is fitted, a venue will be able to turn it');
    expect(flux).toContain('blacks out anything warm and deletes it on the box');
    expect(flux).toContain('the venue sees the log on its Tables tab');
    expect(flux).toContain('No images, video or identities leave it.');
    // A room check sends how many tables it found; their outlines stay in the
    // unit's zones file (flock-sensor main.py: tables are N:P:S:A[:C]).
    expect(flux).toContain('how many tables it found and how many chairs each has');
    // The page and the policy say the same things in the same words.
    const policy = privacy.replace(/\s+/g, ' ').toLowerCase();
    const page = flux.replace(/\s+/g, ' ').toLowerCase();
    for (const phrase of ['off unless the venue turns it on', 'a cover sits over its lens except during a check',
      'blacks out anything warm', 'whether each table is clear', 'how many tables it found', 'how many chairs',
      'at most once a day', 'empty for ten minutes']) {
      expect(`${phrase}: ${policy.includes(phrase)} ${page.includes(phrase)}`).toBe(`${phrase}: true true`);
    }
    // Never kept, sent or shown, as the policy promises: in either voice and
    // with any word between, unless the sentence says it never happens.
    const PICTURE = '(?:pictures?|photos?|images?|video|footage)';
    const KEEP = '(?:stor(?:e|es|ed|ing)|sav(?:e|es|ed|ing)|keeps?|kept|keeping|sends?|sent|sending|uploads?|uploaded|uploading|shows?|shown|showing|records?|recorded|recording)';
    const claims = (text) => [...text.matchAll(new RegExp(`\\b${KEEP}\\b[^.,;:]{0,24}?\\b${PICTURE}\\b|\\b${PICTURE}\\b[^.,;:]{0,24}?\\b${KEEP}\\b`, 'gi'))]
      .filter((m) => !/\b(?:never|not|no|nothing)\b/i.test(text.slice(Math.max(0, m.index - 30), m.index) + m[0]))
      .map((m) => m[0]);
    expect(claims(flux)).toEqual([]);
    for (const bad of ['Pictures are stored on the box for a day.', 'Photos are uploaded to Flock.', 'It saves each picture to the card.',
      'It sends table photos to the dashboard.', 'It records video of the room.']) {
      expect(`${bad} ${claims(bad).length}`).toBe(`${bad} 1`);
    }
    expect(claims('Pictures are examined on the unit and deleted. They are never saved, shown to anyone, or sent.')).toEqual([]);
    // Spelled the way the policy spells it.
    expect(flux).not.toMatch(/\bcolour\b/i);
  });

  test('no accuracy figure, no decibels, no battery life, no working cellular link', () => {
    for (const [name, text] of [['flux', flux], ['ai', ai]]) {
      expect(`${name}: ${(text.match(/\d+(\.\d+)?\s?%/) || [''])[0]}`).toBe(`${name}: `);
      // The microphone gives a relative level and the decibel meter the case
      // is designed around isn't fitted. The page may say exactly that, but
      // never print a reading in decibels or say the box measures them.
      expect(text).not.toMatch(/\d\s?(dB|decibels?)\b/i);
      expect(text).not.toMatch(/\b(measures|reads|reports|shows|gives) (the |a )?(noise |sound )?(level )?(in )?decibels\b/i);
      expect(text).not.toMatch(/battery life|on (a|one) charge|hours? of battery/i);
      expect(text).not.toMatch(/\b(cellular|LTE|mobile data)\b/i);
      expect(text).not.toMatch(/4G (works|connects|sends|link)/i);
    }
  });

  test('none of the wording the records rule out', () => {
    for (const text of [flux, ai]) {
      expect(text).not.toMatch(/not a camera|no tracking|facial|face recognition|identif(y|ies) (people|faces)|fever/i);
      expect(text).not.toMatch(/surveil|watch(es)? (people|customers|guests)/i);
      expect(text).not.toMatch(/\b(installed|deployed) (in|at) /i);
      expect(text).not.toMatch(/—/);
    }
  });

  test('the "106 inputs" line stays out, and Owl on the Pi keeps its limits', () => {
    // Owl runs on the Pi inside Flux as of the sensor log of 2026-10-21 (10:21
    // EDT), so both pages say so; it has not run in a venue, and both say venue
    // trials come next. Its training data is the 28 public sets in models/NOTICE.md.
    // "Runs on the sensor", the figure line C-112 ruled out, stays out.
    expect(flux).toContain('It runs on the Raspberry Pi inside Flux, so each frame is counted on the box that took it.');
    // The meter is bought and designed in, and not yet plugged in (checked on
    // the Pi 2026-10-21: nothing answers at its address, the log says sound=mic).
    expect(flux).toContain('A small decibel meter, built into the case design, measures how loud the room is.');
    expect(flux).toContain('The working unit listens through a microphone today.');
    expect(flux).toContain('Venue trials come next.');
    for (const text of [flux, ai]) {
      expect(text).not.toMatch(/\b106\b/);
      expect(text).not.toMatch(/runs on the sensor/i);
      expect(text).toMatch(/runs on\s+the Raspberry Pi inside/);
      expect(text).toContain('28 public thermal datasets');
      expect(text).not.toMatch(/(five|six) public/);
    }
  });

  test('no two neighbouring sections share a background', () => {
    // A band is a <section> with its classes, or AiPage's <Band tone="...">.
    const bands = (src) => [...src.matchAll(/<section className="([^"]+)"|<Band [^>]*tone="(\w+)"/g)].map(([, cls, tone]) => {
      if (tone) return tone === 'navy' || tone === 'sand' || tone === 'paper' ? tone : `unknown:${tone}`;
      if (/\b(lp-sec-navy|lp-cta)\b/.test(cls)) return 'navy';
      if (/\blp-sec-sand\b/.test(cls)) return 'sand';
      if (/\blp-sec-paper\b/.test(cls)) return 'paper';
      return `unknown:${cls}`;
    });
    for (const file of ['FluxPage.js', 'AiPage.js']) {
      const seq = bands(fs.readFileSync(path.join(WEBSITE, file), 'utf8'));
      expect(seq.length).toBeGreaterThan(4);
      expect(seq.filter((b) => b.startsWith('unknown'))).toEqual([]);
      for (let i = 1; i < seq.length; i += 1) {
        expect(`${file} ${i}: ${seq[i - 1]} -> ${seq[i]}`).not.toMatch(/: (\w+) -> \1$/);
      }
    }
  });

  test('the page stylesheets keep to the token block and move nothing but opacity and colour', () => {
    for (const file of ['FluxPage.css', 'AiPage.css']) {
      const css = fs.readFileSync(path.join(WEBSITE, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const tokens = /\.fx \{[\s\S]*?\}/.exec(css);
      const rest = tokens ? css.replace(tokens[0], '') : css;
      expect(`${file}: ${(rest.match(/#[0-9a-fA-F]{3,8}\b/g) || []).join(' ')}`).toBe(`${file}: `);
      for (const t of css.match(/transition:[^;]+;/g) || []) {
        expect(t).not.toMatch(/\b(width|height|top|left|right|bottom|margin|padding|all)\b/);
      }
      expect(css).not.toMatch(/box-shadow|gradient\(/);
      const tracks = css.match(/grid-template-columns:([^;]+);/g) || [];
      const bare = tracks.filter((t) => /(^|[\s:])1fr\b/.test(t.replace(/minmax\([^()]*(\([^()]*\))?[^()]*\)/g, 'M')));
      expect(bare).toEqual([]);
    }
  });
});
