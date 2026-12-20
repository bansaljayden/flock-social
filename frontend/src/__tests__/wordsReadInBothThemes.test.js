/** Words written in a fixed colour have to be readable on the card of both themes, or sit on a
 *  ground of their own that does not change with the theme. */
const fs = require('fs');
const path = require('path');
const { crowdChipFor } = require('../lib/crowd');

const SRC = path.join(__dirname, '..');
const filesIn = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  if (['__tests__', 'website'].includes(e.name)) return [];
  const at = path.join(dir, e.name);
  return e.isDirectory() ? filesIn(at) : (at.endsWith('.js') ? [at] : []);
});

const channels = (hex) => (hex.length === 4 ? hex.slice(1).split('').map((c) => c + c) : hex.slice(1).match(/../g))
  .map((c) => parseInt(c, 16) / 255)
  .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const light = (hex) => { const [r, g, b] = channels(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

const CSS = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');
/** A token's value in light, then in dark. */
const token = (name) => [...CSS.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`, 'g'))].map((m) => m[1]);
const [CARD_LIGHT, CARD_DARK] = token('bg-card-solid');

// Fixed colours on a fixed ground: the full-screen navy pages and headers, and the cream note box.
const NAVY = '#16283d';
const NOTE = '#FEF3C7';
const OWN_GROUND = { '#f1ede0': NAVY, '#f0ead8': NAVY, '#fca5a5': NAVY, '#86EFAC': NAVY, '#10b981': NAVY, '#92400E': NOTE, '#78350F': NOTE };

/** Every style object that sets a size and a fixed colour for words, and no ground. */
const fixedWords = (source) => {
  const found = [];
  for (const m of source.matchAll(/(?<![A-Za-z-])color: ('#[0-9a-fA-F]{3,6}'|[^,{}\n]*\? ?'#[0-9a-fA-F]{3,6}'[^,{}\n]*|[^,{}\n]*: ?'#[0-9a-fA-F]{3,6}')/g)) {
    const style = source.slice(source.lastIndexOf('{', m.index), source.indexOf('}', m.index));
    if (!/fontSize:/.test(style) || /background(Color)?:|isDark|\bdark\b/.test(style)) continue;
    for (const hex of m[1].match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g)) {
      if (!/^#fff(fff)?$/i.test(hex)) found.push({ hex, line: source.slice(0, m.index).split('\n').length });
    }
  }
  return found;
};

test('the search sees a fixed colour, and not a token, a ground of its own or a drawing', () => {
  expect(fixedWords("<p style={{ fontSize: 'x', color: '#b0b0b0' }}>").map((f) => f.hex)).toEqual(['#b0b0b0']);
  expect(fixedWords("<p style={{ fontSize: 'x', color: on ? navy : '#b0b0b0' }}>").map((f) => f.hex)).toEqual(['#b0b0b0']);
  expect(fixedWords("<p style={{ fontSize: 'x', color: 'var(--text-tertiary)' }}>")).toEqual([]);
  expect(fixedWords("<p style={{ fontSize: 'x', background: '#fff', color: '#1f1f1f' }}>")).toEqual([]);
  expect(fixedWords("icon({ color: '#F59E0B' })")).toEqual([]);
});

test('no words on a card are written in a colour that fails in light or in dark', () => {
  const faint = filesIn(SRC).flatMap((file) => fixedWords(fs.readFileSync(file, 'utf8'))
    .filter(({ hex }) => {
      const own = Object.keys(OWN_GROUND).find((k) => k.toLowerCase() === hex.toLowerCase());
      if (own) return contrast(hex, OWN_GROUND[own]) < 4.5;
      return contrast(hex, CARD_LIGHT) < 4.5 || contrast(hex, CARD_DARK) < 4.5;
    })
    .map(({ hex, line }) => `${path.relative(SRC, file).replace(/\\/g, '/')}:${line} ${hex}`));
  expect(faint).toEqual([]);
});

test('a crowd percentage is readable on its chip, whatever it says', () => {
  for (const [score, hue] of [[10, 'green'], [39, 'green'], [40, 'amber'], [84, 'amber'], [85, 'red'], [100, 'red']]) {
    expect(crowdChipFor(score)).toEqual({ backgroundColor: `var(--accent-${hue}-bg)`, color: `var(--accent-${hue}-text)` });
    const [ink, inkDark] = token(`accent-${hue}-text`);
    expect(contrast(ink, token(`accent-${hue}-bg`)[0])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(inkDark, CARD_DARK)).toBeGreaterThanOrEqual(4.5);
  }
});
