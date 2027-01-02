/** The website's display face is Fraunces, from the app's own file. */

const fs = require('fs');
const path = require('path');

const FRONTEND = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(FRONTEND, rel), 'utf8').replace(/\r\n/g, '\n');
const build = require('../../scripts/build-cloudflare');

const WEBSITE = path.join(FRONTEND, 'src', 'website');
const websiteCss = fs.readdirSync(WEBSITE).filter((f) => f.endsWith('.css'));
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// Every @font-face body for one family, comments out, whitespace folded.
const facesOf = (css, family) => {
  const out = [];
  const re = /@font-face\s*\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(noComments(css)))) {
    if (new RegExp(`font-family:\\s*'${family}';`).test(m[1])) out.push(m[1].replace(/\s+/g, ' ').trim());
  }
  return out;
};
const descriptor = (body, name) => {
  const m = new RegExp(`(?:^|;\\s*)${name}:\\s*([^;]+);`).exec(body);
  return m ? m[1].trim() : null;
};

// A font file in a url(): quoted either way or bare, with or without a query
// or a fragment after the name.
const FACE_FILE = /url\(\s*['"]?[^'")]*\.(?:woff2?|ttf|otf)(?:[?#][^'")]*)?['"]?\s*\)/i;

const LOCAL_SRC = "local('Times New Roman'), local('Liberation Serif'), local('DejaVu Serif'), local('Tinos')";
const TAIL = "'Iowan Old Style', Georgia, 'Times New Roman', serif";
// The faces, the size-adjust each was solved at, and the weights each covers
// (LandingPage.css, the note at the top).
const FACES = [
  ['Fraunces Fallback 144', '95.05%', '100 900'],
  ['Fraunces Fallback', '115.6%', '100 900'],
  ['Fraunces Fallback Narrow', '119.5%', '100 900'],
  ['Fraunces Fallback 36', '114.65%', '100 900'],
  ['Fraunces Fallback 9', '115%', '100 500'],
  ['Fraunces Fallback 9', '118.3%', '501 900'],
];

describe('the website sets its display type in Fraunces', () => {
  test('small headings are Hanken Grotesk on every page, and the start page\'s title is not', () => {
    const wrong = websiteCss.flatMap((file) => [...noComments(read(`src/website/${file}`)).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /font-family:[^;]*(?:--font-display|Fraunces)/.test(body))
      .flatMap(([, selectors]) => selectors.split(',').map((s) => s.trim()).filter((s) => /(?:^|[\s>])(?:h[3-6]|dt)$|step-title$/.test(s)))
      .map((selector) => `${file} ${selector}`));
    expect(wrong).toEqual([]);
    expect(read('src/website/GuestInvite.css')).toMatch(/\.gi-start h1 \{\n  font-family: 'Fraunces', Georgia, serif;\n  font-weight: 600;/);
  });

  test('the Pages build preloads the name webpack emits for it', () => {
    expect(build.DISPLAY_FONT.test('/static/media/Fraunces-var.252d721d4b7469f6889f.woff2')).toBe(true);
    expect(build.DISPLAY_FONT.test('/static/media/HankenGrotesk-var.442fd9727f3ba8156605.woff2')).toBe(false);
  });

  test('each cut puts Fraunces first, then the fallback matched to it', () => {
    const landing = read('src/website/LandingPage.css');
    for (const [variable, family] of [
      ['--font-display', 'Fraunces Fallback'],
      ['--font-display-144', 'Fraunces Fallback 144'],
      ['--font-display-36', 'Fraunces Fallback 36'],
      ['--font-display-9', 'Fraunces Fallback 9'],
    ]) {
      expect(landing).toContain(`  ${variable}: 'Fraunces', '${family}', ${TAIL};\n`);
    }
    // The reading cut on a phone, where its h2s are 27 to 31px.
    expect(landing).toMatch(new RegExp(`@media \\(max-width: 479\\.98px\\) \\{\\n  \\.lp \\{ --font-display: 'Fraunces', 'Fraunces Fallback Narrow', ${TAIL.replace(/[()]/g, '\\$&')}; \\}\\n\\}`));
    expect(read('src/website/TapPage.css')).toContain(`  --font-display-144: 'Fraunces', 'Fraunces Fallback 144', ${TAIL};\n`);
  });

  test('each fallback is Times scaled to its cut, its overrides Fraunces\' own 0.98 / 0.26 em over that scale', () => {
    const landing = read('src/website/LandingPage.css');
    for (const [family, sizeAdjust, weight] of FACES) {
      const body = facesOf(landing, family).find((b) => descriptor(b, 'font-weight') === weight);
      expect(`${family} ${weight}: ${body !== undefined}`).toBe(`${family} ${weight}: true`);
      expect(descriptor(body, 'src')).toBe(LOCAL_SRC);
      expect(descriptor(body, 'size-adjust')).toBe(sizeAdjust);
      const s = parseFloat(sizeAdjust) / 100;
      const pct = (em) => `${Math.round((em / s) * 10000) / 100}%`;
      expect(`${family}: ${descriptor(body, 'ascent-override')}`).toBe(`${family}: ${pct(0.98)}`);
      expect(`${family}: ${descriptor(body, 'descent-override')}`).toBe(`${family}: ${pct(0.26)}`);
      expect(descriptor(body, 'line-gap-override')).toBe('0%');
    }
    // One face per family, but the text cut's two weights.
    expect(facesOf(landing, 'Fraunces Fallback 9')).toHaveLength(2);
    for (const family of ['Fraunces Fallback', 'Fraunces Fallback 144', 'Fraunces Fallback Narrow', 'Fraunces Fallback 36']) {
      expect(`${family}: ${facesOf(landing, family).length}`).toBe(`${family}: 1`);
    }
  });

  test('the face-file pattern sees a url() however it is written', () => {
    // The first version wanted ".woff2)" straight after the name, so it never
    // matched the quoted url('...') every @font-face here is written with.
    for (const css of [
      "src: url('../fonts/Literata-Display-600.woff2') format('woff2');",
      'src: url("../fonts/Literata-Display-600.woff2") format("woff2");',
      'src: url(../fonts/Literata-Display-600.woff2) format(woff2);',
      "src: url( '../fonts/Face.woff' );",
      "src: url('../fonts/Face.woff2?v=2#face') format('woff2');",
      "src: url('../fonts/Face.ttf') format('truetype'), url('../fonts/Face.otf');",
    ]) {
      expect(`${css} ${FACE_FILE.test(css)}`).toBe(`${css} true`);
    }
    for (const css of [
      "background: url('../art/bird.png') no-repeat;",
      "src: local('Times New Roman'), local('Liberation Serif'), local('DejaVu Serif');",
    ]) {
      expect(`${css} ${FACE_FILE.test(css)}`).toBe(`${css} false`);
    }
  });

  test('no website stylesheet declares a face file of its own', () => {
    for (const file of websiteCss) {
      const css = noComments(fs.readFileSync(path.join(WEBSITE, file), 'utf8'));
      expect(`${file}: ${FACE_FILE.test(css)}`).toBe(`${file}: false`);
      expect(`${file}: ${/Literata/.test(css)}`).toBe(`${file}: false`);
    }
  });

  test('every rule that fixes an optical size waits in the fallback solved for that size', () => {
    // A label at opsz 9 left in the reading cut's chain waits in a face set
    // for 30px headlines, and gains a line when Fraunces lands.
    const seen = [];
    for (const file of websiteCss) {
      const css = noComments(read(`src/website/${file}`));
      const re = /([^{}]+)\{([^{}]*font-variation-settings:\s*'opsz'\s*(\d+)[^{}]*)\}/g;
      let m;
      while ((m = re.exec(css))) {
        const [, selector, body, opsz] = m;
        const family = /font-family:\s*([^;]+);/.exec(body);
        const where = `${file} ${selector.trim()} (opsz ${opsz})`;
        expect(`${where}: ${family && family[1].trim()}`).toBe(`${where}: var(--font-display-${opsz})`);
        seen.push(`${selector.trim()} ${opsz}`);
      }
    }
    // The rules this is about, so a regex that stopped matching cannot pass.
    for (const rule of ['.lp h1 144', '.tap h1 144', '.lp-beat-when 9', '.ab-role 9', '.ab-when 9', '.rs-paper-kicker 9', '.rs-paper-title 36', '.rs-row-label small 9']) {
      expect(seen).toContain(rule);
    }
  });
});
