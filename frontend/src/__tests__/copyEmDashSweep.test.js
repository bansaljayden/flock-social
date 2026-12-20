// The long design notes in `LandingPage.css`, the safe area contract in `index.css`, the
// reasoning blocks above half the functions in `App.js`.

const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

// Written as an escape, not as the character.
const EM_DASH = '\u2014';
const FRONTEND = path.resolve(__dirname, '..', '..');
// The three roots that ship.
const ROOTS = ['src', 'api', 'public'];

const PARSE_OPTIONS = {
  sourceType: 'module',
  plugins: [
    'jsx',
    'classProperties',
    'optionalChaining',
    'nullishCoalescingOperator',
    'objectRestSpread',
    'dynamicImport',
  ],
};

function listSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      listSourceFiles(path.join(dir, entry.name), out);
      continue;
    }
    if (!entry.name.endsWith('.js')) continue;
    if (entry.name.endsWith('.test.js')) continue; // a test NAME is not copy
    out.push(path.join(dir, entry.name));
  }
  return out;
}

/** Path as this suite names it: `src/App.js`, `api/invite-preview.js`. */
const relative = (file) => path.relative(FRONTEND, file).split(path.sep).join('/');

/** True when this template literal sits inside a `<style>` element. */
function isInsideStyleElement(templatePath) {
  let p = templatePath.parentPath;
  while (p) {
    if (p.node.type === 'JSXElement') {
      const name = p.node.openingElement && p.node.openingElement.name;
      return !!(name && name.type === 'JSXIdentifier' && name.name === 'style');
    }
    p = p.parentPath;
  }
  return false;
}

const stripCssComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');

// A character that renders as a word, so a lone glyph next to it is prose
// punctuation, not a placeholder.
const HAS_WORD = /[A-Za-z0-9]/;

/**
 * True when a lone-glyph StringLiteral has a WORD sitting immediately beside it, which is
 * the case the whole-glyph allowance must NOT cover.
 */
function wordSitsBeside(p) {
  const parent = p.parent;
  if (parent && parent.type === 'BinaryExpression' && parent.operator === '+') {
    return true;
  }
  if (parent && parent.type === 'JSXExpressionContainer') {
    const container = p.parentPath;
    const host = container.parentPath;
    const siblings = (host && host.node && host.node.children) || [];
    for (const sib of siblings) {
      if (sib === container.node) continue;
      if (sib.type === 'JSXText' && HAS_WORD.test(sib.value)) return true;
      if (
        sib.type === 'JSXExpressionContainer' &&
        sib.expression &&
        sib.expression.type === 'StringLiteral' &&
        HAS_WORD.test(sib.expression.value)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Every user-visible string in one file, plus a count of every string node the walk
 * looked at.
 */
function collect(code, rel) {
  const ast = parser.parse(code, PARSE_OPTIONS); // throws on purpose
  const strings = [];
  let inspected = 0;

  const keep = (value, line, kind, allowLoneGlyph) => {
    inspected += 1;
    if (allowLoneGlyph && value === EM_DASH) return;
    strings.push({ rel, line, kind, value });
  };

  traverse(ast, {
    StringLiteral(p) {
      // The whole-glyph allowance is narrowed here, not removed.
      const allowLoneGlyph = !wordSitsBeside(p);
      keep(p.node.value, p.node.loc.start.line, 'string', allowLoneGlyph);
    },
    JSXText(p) {
      keep(p.node.value, p.node.loc.start.line, 'jsx text', false);
    },
    TemplateLiteral(p) {
      if (isInsideStyleElement(p)) {
        const joined = p.node.quasis.map((q) => q.value.raw).join(' ');
        keep(stripCssComments(joined), p.node.loc.start.line, 'style css', false);
        return;
      }
      for (const quasi of p.node.quasis) {
        const value = quasi.value.cooked != null ? quasi.value.cooked : quasi.value.raw;
        // NO lone glyph allowance here, and that is the whole point of the carve-out
        // being about a WHOLE string.
        keep(value, quasi.loc.start.line, 'template', false);
      }
    },
  });

  return { strings, inspected };
}

const readStrings = (file) => collect(fs.readFileSync(file, 'utf8'), relative(file));

const files = [];
const filesPerRoot = {};
for (const root of ROOTS) {
  const found = listSourceFiles(path.join(FRONTEND, root));
  filesPerRoot[root] = found.length;
  files.push(...found);
}

const parseFailures = [];
const allStrings = [];
let inspectedCount = 0;

for (const file of files) {
  try {
    const { strings, inspected } = readStrings(file);
    allStrings.push(...strings);
    inspectedCount += inspected;
  } catch (err) {
    parseFailures.push(`${relative(file)}: ${err.message}`);
  }
}

// Real copy from six files, one per area of the app.
const ANCHORS = [
  ['src/App.js', 'Sent. Check your inbox, and your spam folder.'],
  // Any real string in the file proves what this list is for, which is that the sweep is
  // reading the file at all rather than passing on an empty read.
  ['src/screens/ChatDetail.js', 'Your share is marked unpaid again'],
  // "Matches the number you typed" went with the fine print on 2026-11-28.
  ['src/screens/AddFriends.js', 'Nobody on Flock has that number, or they have not turned on being found by it.'],
  ['src/screens/VenueDashboard.js', 'Set your live crowd number, on any plan'],
  ['src/components/PaywallSheet.js', 'Get more out of every night out'],
  ['src/website/LandingPage.js', 'Everyone said yes. Then the chat went quiet.'],
  ['api/invite-preview.js', 'Flock is a free app for sorting out where a group is going.'],
  ['api/marketing-page.js', 'Flock brings friends together and venues to life.'],
  ['public/firebase-messaging-sw.js', 'Flock'],
];

describe('the sweep is actually looking at the app', () => {
  test('every .js file in the three roots parsed, and none was skipped', () => {
    expect(parseFailures).toEqual([]);
  });

  test('the walk found the whole source tree, not a corner of it', () => {
    expect(files.length).toBeGreaterThanOrEqual(44);
  });

  test('each root was reached on its own, not covered by the total', () => {
    expect(filesPerRoot.src).toBeGreaterThanOrEqual(40);
    expect(filesPerRoot.api).toBeGreaterThanOrEqual(3);
    expect(filesPerRoot.public).toBeGreaterThanOrEqual(1);
  });

  test('the parse inspected a real number of strings', () => {
    expect(inspectedCount).toBeGreaterThan(25000);
  });

  test.each(ANCHORS)('%s: its copy reached the sweep', (file, copy) => {
    const seen = allStrings.some((s) => s.rel === file && s.value.includes(copy));
    expect(seen).toBe(true);
  });
});

describe('house rules A2: no em dash in any user-visible string the frontend ships', () => {
  test('not one, in src/ or api/ or public/', () => {
    const offenders = allStrings
      .filter((s) => s.value.includes(EM_DASH))
      .map((s) => `${s.rel}:${s.line} (${s.kind}) ${JSON.stringify(s.value.trim().slice(0, 120))}`);

    // Listed rather than counted, because the useful failure names the line to
    // rewrite. Periods, commas, or restructure the sentence.
    expect(offenders).toEqual([]);
  });

  test('the carve-outs are exactly as wide as they claim', () => {
    // The carve-outs are the only place a real em dash can hide, so they are measured
    // with the collector rather than described.
    const G = EM_DASH;
    // The interpolation in the chunk case is assembled rather than typed out.
    const hole = (name) => `$${'{'}${name}}`;
    const source = [
      `// a source comment with a ${G} in it`,
      `const placeholder = '${G}';`,
      `const spaced = 'two words ${G} apart';`,
      'const chunk = `' + hole('a') + G + hole('b') + '`;',
      `const styled = <style>{\`.x{color:red} /* note ${G} note */\`}</style>;`,
      `const jsx = <p>{x} ${G} {y}</p>;`,
    ].join('\n');

    const flagged = collect(source, 'synthetic.js').strings
      .filter((str) => str.value.includes(EM_DASH))
      .map((str) => str.kind)
      .sort();

    // The comment and the whole-glyph placeholder are allowed.
    expect(flagged).toEqual(['jsx text', 'string', 'template']);
  });

  test('a lone glyph loses its allowance when a word sits beside it', () => {
    // Written with escapes so this file never holds the character.
    const G = EM_DASH;
    const kinds = (src) => collect(src, 'synthetic.js').strings
      .filter((str) => str.value.includes(EM_DASH))
      .map((str) => str.kind);

    // 1. Concatenation. The glyph is a `+` operand between two worded strings.
    expect(kinds("const a = 'Invited 3 people ' + '" + G + "' + ' tonight';"))
      .toEqual(['string']);

    // 2. Adjacent JSX expression containers. Same sentence, built out of
    //    siblings: {'Sold '}{glyph}{' out'}.
    expect(kinds("const b = <p>{'Sold '}{'" + G + "'}{' out'}</p>;"))
      .toEqual(['string']);

    // And the moderation placeholder stays legal in BOTH the shapes it ships in, because
    // no word STRING sits beside the glyph in either.
    expect(kinds("const c = <b>{name || '" + G + "'}</b>;")).toEqual([]);
    expect(kinds("const d = cond ? '" + G + "' : fmt(x);")).toEqual([]);
    // A standalone attribute value is a placeholder as well, not adjacent copy.
    expect(kinds("const e = <td title={'" + G + "'} />;")).toEqual([]);
  });

  test('the style carve-out strips comments and keeps the CSS', () => {
    // The half the test above cannot see.
    const G = EM_DASH;
    const kinds = (src) => collect(src, 'synthetic.js').strings
      .filter((str) => str.value.includes(EM_DASH))
      .map((str) => str.kind);

    // A dash in a CSS comment: allowed, for the same reason a `//` line is.
    expect(kinds('const a = <style>{`/* note ' + G + ' note */ .x{color:red}`}</style>;')).toEqual([]);
    // A dash in the CSS itself: caught. `content` renders, and a strip wide
    // enough to swallow this is a carve-out that has stopped carving.
    expect(kinds('const b = <style>{`.x::after{content:"a ' + G + ' b"}`}</style>;')).toEqual(['style css']);
    // Two comments with a rule between them.
    expect(kinds('const c = <style>{`/* one */ .x::after{content:"a ' + G + ' b"} /* two */`}</style>;')).toEqual(['style css']);
    // A comment that opens and never closes is not a comment span, so nothing after it is
    // stripped.
    expect(kinds('const d = <style>{`/* opened .x::after{content:"a ' + G + ' b"}`}</style>;')).toEqual(['style css']);
    // And the style template still reaches the collector at all.
    const seen = collect('const e = <style>{`.y{margin:0}`}</style>;', 'synthetic.js').strings;
    expect(seen.some((str) => str.kind === 'style css' && str.value.includes('margin:0'))).toBe(true);
  });
});
