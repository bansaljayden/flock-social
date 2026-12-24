/** App.js has two things called `colors`. */

const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const SRC = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(SRC, 'App.js'), 'utf8');
const CSS = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');

const AST = parser.parse(APP, {
  sourceType: 'module',
  plugins: ['jsx', 'classProperties', 'optionalChaining', 'nullishCoalescingOperator', 'objectRestSpread', 'dynamicImport'],
});

const lineOf = (node) => (node && node.loc ? node.loc.start.line : -1);

function topLevelDeclaration(p) {
  const top = p.findParent((q) => q.parentPath && q.parentPath.isProgram());
  if (top && (top.isExportNamedDeclaration() || top.isExportDefaultDeclaration()) && top.node.declaration) {
    return top.get('declaration');
  }
  return top;
}

/** Every function-level read of the module-scope `colors`, with the name of
 *  the top-level declaration it sits in. */
function moduleColorsReadsInsideFunctions() {
  const hits = [];
  traverse(AST, {
    Identifier(p) {
      if (p.node.name !== 'colors') return;
      if (!p.isReferencedIdentifier()) return;
      const binding = p.scope.getBinding('colors');
      // No binding would be a global; there is none in a browser, and
      // treating it as a hit keeps a deleted constant from passing silently.
      const isModule = !binding || binding.scope.path.isProgram();
      if (!isModule) return;
      if (!p.getFunctionParent()) return; // top-level code, e.g. a static styles object
      const top = topLevelDeclaration(p);
      let owner = '(unknown)';
      if (top && top.isVariableDeclaration()) owner = top.node.declarations.map((d) => d.id.name).join(', ');
      else if (top && top.isFunctionDeclaration() && top.node.id) owner = top.node.id.name;
      hits.push({ owner, line: lineOf(p.node) });
    },
  });
  return hits;
}

/** Custom properties declared across every top-level block whose selector is
 *  exactly `selector` (index.css opens :root more than once). */
function tokenBlock(selector) {
  const out = {};
  let from = 0;
  let found = 0;
  for (;;) {
    const open = CSS.indexOf(`\n${selector} {`, from);
    if (open === -1) break;
    const close = CSS.indexOf('}', open);
    const block = CSS.slice(open, close);
    for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    found += 1;
    from = close;
  }
  expect(found).toBeGreaterThan(0);
  return out;
}

const luminance = (hex) => {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('no function reads the light-only module palette', () => {
  test('the module constant is still the light palette, so this check means something', () => {
    expect(APP).toMatch(/\nconst colors = colorsLight;/);
    expect(APP).toMatch(/const colors = useMemo\(\(\) => isDark \? colorsDark : colorsLight, \[isDark\]\);/);
  });

  test('every `colors` read inside a function binds to a parameter or the live palette', () => {
    const hits = moduleColorsReadsInsideFunctions();
    // A failure names the declaration.
    expect(hits.map((h) => `${h.owner} (App.js:${h.line})`)).toEqual([]);
  });
});

describe('the switch tokens separate on from off in both themes', () => {
  const light = tokenBlock(':root');
  const dark = tokenBlock('[data-theme="dark"]');

  test('on and off are not the same colour, and are measurably apart', () => {
    // Dark was 1.00:1 (both #2d5a87). The knob position also carries the
    // state, so this floor is for the fill as a second cue, not the only one.
    expect(contrast(light['--toggle-on'], light['--toggle-off'])).toBeGreaterThanOrEqual(2);
    expect(contrast(dark['--toggle-on'], dark['--toggle-off'])).toBeGreaterThanOrEqual(2);
  });

  test('an on switch clears 3:1 against the card it sits on', () => {
    expect(contrast(light['--toggle-on'], light['--bg-card-solid'])).toBeGreaterThanOrEqual(3);
    expect(contrast(dark['--toggle-on'], dark['--bg-card-solid'])).toBeGreaterThanOrEqual(3);
  });
});
