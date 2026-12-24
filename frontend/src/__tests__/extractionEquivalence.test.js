/**
 * Each is now a separate component that receives an explicit props object built in
 * `renderScreen`.
 */

const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');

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
const parse = (code) => parser.parse(code, PARSE_OPTIONS);

/* The ten screens and the two overlays, the props object each one is handed, and the
   component name it exports. */
const SCREENS = [
  { component: 'ChatDetail', file: 'ChatDetail.js', props: 'chatDetailProps' },
  { component: 'AddFriends', file: 'AddFriends.js', props: 'addFriendsProps' },
  { component: 'VenueDashboard', file: 'VenueDashboard.js', props: 'venueDashboardProps' },
  { component: 'DmDetail', file: 'DmDetail.js', props: 'dmDetailProps' },
  { component: 'ProfileSettings', file: 'ProfileSettings.js', props: 'profileSettingsProps' },
  { component: 'RevenueScreen', file: 'RevenueScreen.js', props: 'revenueScreenProps' },
  { component: 'VenueOnboarding', file: 'VenueOnboarding.js', props: 'venueOnboardingProps' },
  { component: 'FlockDetail', file: 'FlockDetail.js', props: 'flockDetailProps' },
  { component: 'CreateScreen', file: 'CreateScreen.js', props: 'createScreenProps' },
  { component: 'PastFlocksScreen', file: 'PastFlocksScreen.js', props: 'pastFlocksProps' },
  { component: 'EventDetailOverlay', dir: 'components', file: 'EventDetailOverlay.js', props: 'eventDetailOverlayProps' },
  { component: 'SearchResultsOverlay', dir: 'components', file: 'SearchResultsOverlay.js', props: 'searchResultsOverlayProps' },
  { component: 'BirdiePanel', dir: 'components/birdie', file: 'BirdiePanel.js', props: 'birdiePanelProps' },
];

const APP_SOURCE = read('App.js');
const APP_AST = parse(APP_SOURCE);

/* ── App.js: the props objects and FlockAppInner's scope ──────────────────── */

function readAppShape() {
  const objects = {};
  let innerPath = null;
  traverse(APP_AST, {
    VariableDeclarator(p) {
      const id = p.node.id;
      if (id.type !== 'Identifier') return;
      if (id.name === 'FlockAppInner') innerPath = p.get('init');
      if (!SCREENS.some((s) => s.props === id.name)) return;
      objects[id.name] = p.node.init.properties.map((prop) => ({
        key: prop.type === 'ObjectProperty' && prop.key.type === 'Identifier' ? prop.key.name : null,
        shorthand: prop.type === 'ObjectProperty' && prop.shorthand === true,
        valueName: prop.type === 'ObjectProperty' && prop.value.type === 'Identifier'
          ? prop.value.name
          : null,
        line: prop.loc.start.line,
      }));
    },
  });
  return { objects, innerPath };
}

const { objects: PROPS_OBJECTS, innerPath: FLOCK_APP_INNER } = readAppShape();

/** The destructured parameter names of a screen's default export. */
function screenParameters(ast) {
  let out = null;
  traverse(ast, {
    ExportDefaultDeclaration(p) {
      const fn = p.node.declaration;
      const first = fn.params[0];
      out = first.properties.map((prop) => ({
        name: prop.type === 'ObjectProperty' ? prop.key.name : `...${prop.argument.name}`,
        hasDefault: prop.type === 'ObjectProperty' && prop.value.type === 'AssignmentPattern',
      }));
    },
  });
  return out;
}

/** Every identifier a file references and never declares, imports or receives. */
function freeIdentifiers(ast) {
  let out = [];
  traverse(ast, {
    Program(p) {
      out = Object.keys(p.scope.globals).sort();
    },
  });
  return out;
}

const SCREEN_SOURCES = Object.fromEntries(
  SCREENS.map((s) => [s.component, read(s.dir || 'screens', s.file)])
);
const SCREEN_ASTS = Object.fromEntries(
  SCREENS.map((s) => [s.component, parse(SCREEN_SOURCES[s.component])])
);

/* ── 1. the props object and the parameter list are the same set ─────────── */

describe('what App.js hands over is exactly what the screen takes', () => {
  SCREENS.forEach(({ component, props }) => {
    it(`${component} declares every name ${props} passes, and no others`, () => {
      const passed = PROPS_OBJECTS[props];
      expect(passed).toBeDefined();
      const params = screenParameters(SCREEN_ASTS[component]);
      const passedNames = passed.map((p) => p.key).sort();
      const paramNames = params.map((p) => p.name).sort();
      expect(paramNames).toEqual(passedNames);
    });

    it(`no ${component} parameter carries a default value`, () => {
      const withDefault = screenParameters(SCREEN_ASTS[component])
        .filter((p) => p.hasDefault)
        .map((p) => p.name);
      expect(withDefault).toEqual([]);
    });
  });
});

/* ── 2. no prop can be stale ─────────────────────────────────────────────── */

describe('no prop is a copy of something that moves', () => {
  SCREENS.forEach(({ props }) => {
    it(`every property of ${props} is object shorthand`, () => {
      // A plain name does not freeze anything a const cannot already be trusted to hold
      // still.
      const notShorthand = PROPS_OBJECTS[props]
        .filter((p) => !p.shorthand)
        .map((p) => `${p.key} (line ${p.line})`);
      expect(notShorthand).toEqual([]);
    });

    it(`every name in ${props} binds to something that is never reassigned`, () => {
      // The stale prop check, and the reason this file exists.
      const bad = [];
      for (const prop of PROPS_OBJECTS[props]) {
        const name = prop.valueName || prop.key;
        const binding = FLOCK_APP_INNER.scope.getBinding(name);
        if (!binding) {
          bad.push(`${name}: no binding found in App.js`);
          continue;
        }
        // `param` is FlockAppInner's own two arguments, authUser and onLogout.
        if (!['const', 'module', 'param', 'hoisted'].includes(binding.kind)) {
          bad.push(`${name}: declared as ${binding.kind}`);
        }
        if (binding.constantViolations.length > 0) {
          const lines = binding.constantViolations.map((v) => v.node.loc.start.line);
          bad.push(`${name}: reassigned at line(s) ${lines.join(', ')}`);
        }
      }
      expect(bad).toEqual([]);
    });
  });
});

/* ── 3. nothing resolves to a browser global by accident ─────────────────── */

/** The platform names the screens are allowed to reach for. */
const PLATFORM_GLOBALS = new Set([
  'AbortController', 'Array', 'Blob', 'Boolean', 'Date', 'Error', 'File', 'FileReader', 'Infinity',
  'Intl', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'RegExp',
  'Set', 'String', 'Symbol', 'URL', 'URLSearchParams', 'WeakMap', 'WeakSet',
  'cancelAnimationFrame', 'clearInterval', 'clearTimeout', 'console',
  'decodeURIComponent', 'document', 'encodeURIComponent', 'fetch', 'isFinite',
  'isNaN', 'localStorage', 'navigator', 'parseFloat', 'parseInt',
  'requestAnimationFrame', 'sessionStorage', 'setInterval', 'setTimeout',
  'undefined', 'window',
  // process.env.REACT_APP_PURCHASES, which the build replaces with a string
  // (lib/purchasesBuild.js). No prop is ever called process.
  'process',
]);

describe('every name a screen reads has somewhere to come from', () => {
  SCREENS.forEach(({ component }) => {
    it(`${component} reaches for no global outside the platform list`, () => {
      const stray = freeIdentifiers(SCREEN_ASTS[component])
        .filter((name) => !PLATFORM_GLOBALS.has(name));
      // A name here is either a prop the extraction missed, or a module level helper in
      // App.js that never travelled.
      expect(stray).toEqual([]);
    });

    it(`${component} reaches no name through a string`, () => {
      const src = SCREEN_SOURCES[component];
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toMatch(/new\s+Function\s*\(/);
      expect(src).not.toMatch(/\b(?:window|globalThis|self)\s*\[/);
    });
  });
});

/* ── 4. mounting them cannot remount them ────────────────────────────────── */

describe('the moved screens are stable component types', () => {
  /** The names App.js binds at module scope. */
  const moduleBindings = (() => {
    let out = null;
    traverse(APP_AST, { Program(p) { out = p.scope.bindings; } });
    return out;
  })();

  SCREENS.forEach(({ component }) => {
    it(`${component} is bound at App.js module scope, not inside FlockAppInner`, () => {
      expect(Object.keys(moduleBindings)).toContain(component);
      const insideInner = FLOCK_APP_INNER.scope.bindings[component];
      expect(insideInner).toBeUndefined();
    });
  });

  it('each of them is mounted as an element with a spread props object', () => {
    // Pins the shape the rest of this file reasons about.
    SCREENS.forEach(({ component, props }) => {
      expect(APP_SOURCE).toContain(`<${component} {...${props}} />`);
    });
  });
});

/* ── 5. a chunk that failed can be asked for again ───────────────────────── */

describe('the lazily fetched screen can be retried', () => {
  /** Module level bindings whose initialiser is React.lazy(...). */
  const lazyNames = (() => {
    const out = [];
    traverse(APP_AST, {
      Program(p) {
        for (const [name, binding] of Object.entries(p.scope.bindings)) {
          const init = binding.path.node.init;
          if (!init || init.type !== 'CallExpression') continue;
          const callee = init.callee;
          const isLazy = (callee.type === 'MemberExpression'
            && callee.object.name === 'React' && callee.property.name === 'lazy')
            || (callee.type === 'Identifier' && callee.name === 'lazy');
          if (isLazy) out.push({ name, binding });
        }
      },
    });
    return out;
  })();

  it('there is at least one, so this describe block is not scanning nothing', () => {
    expect(lazyNames.map((l) => l.name)).toContain('VenueDashboard');
  });

  lazyNames.forEach(({ name, binding }) => {
    it(`${name} is re-armed somewhere rather than held for the life of the page`, () => {
      // For a chunk that failed to download that is permanent, and the crash screen's
      // "Try again" would be a button that can never work.
      expect(binding.constantViolations.length).toBeGreaterThan(0);
    });
  });

  it('both ways out of the screen crash fallback re-arm', () => {
    // Try again calls it directly.
    expect(APP_SOURCE).toContain('onClick={() => { rearmLazyScreens(); reset(); }}');
    const exit = APP_SOURCE.slice(
      APP_SOURCE.indexOf('const leaveCrashedScreen = () => {'),
      APP_SOURCE.indexOf('const screenCrashFallback = ')
    );
    expect(exit).toContain('rearmLazyScreens();');
  });
});

/* ── 6. the bird floor, which no sweep covers for these files any more ───── */

describe('birds in the moved screens keep the size floor', () => {
  // birdBrandMoments owns this rule and reads App.js, ChatDetail and VenueDashboard.
  SCREENS.forEach(({ component }) => {
    it(`${component} renders no still bird below 40px`, () => {
      const src = SCREEN_SOURCES[component];
      const tags = [
        ...(src.match(/<BirdieStill\b[^>]*>/g) || []),
        ...(src.match(/<BirdNote\b[\s\S]*?\/>/g) || []),
      ];
      const tooSmall = tags
        .map((tag) => tag.match(/size=\{(\d+)\}/))
        .filter((m) => m && Number(m[1]) < 40)
        .map((m) => m[0]);
      // No size prop defaults to 96 on BirdieStill and 64 on BirdNote, and
      // both clear the floor, so an absent size is not a finding.
      expect(tooSmall).toEqual([]);
    });
  });
});
