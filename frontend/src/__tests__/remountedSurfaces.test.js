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

/* The three, the props object each is handed, the file it moved to, and the file plus
   function that now HOSTS it: builds its props object and mounts it. */
const MOVED = [
  { component: 'EditProfileForm', file: 'EditProfileForm.js', props: 'editProfileFormProps',
    host: ['screens', 'ProfileSettings.js'], hostFn: 'ProfileSettings' },
  { component: 'NewDmModal', file: 'NewDmModal.js', props: 'newDmModalProps',
    host: ['App.js'], hostFn: 'FlockAppInner' },
  { component: 'VerifyEmailSheet', file: 'VerifyEmailSheet.js', props: 'verifyEmailSheetProps',
    host: ['App.js'], hostFn: 'FlockAppInner' },
];

const APP_SOURCE = read('App.js');
const APP_AST = parse(APP_SOURCE);

const FILE_SOURCES = Object.fromEntries(
  MOVED.map((m) => [m.component, read('components', m.file)])
);
const FILE_ASTS = Object.fromEntries(
  MOVED.map((m) => [m.component, parse(FILE_SOURCES[m.component])])
);

/* A host file is read and parsed once even when two components share it, which App.js
   does for NewDmModal and VerifyEmailSheet. */

const HOST_CACHE = {};
function hostData(hostPath) {
  const key = hostPath.join('/');
  if (HOST_CACHE[key]) return HOST_CACHE[key];
  const source = read(...hostPath);
  const ast = parse(source);
  let moduleBindings = null;
  traverse(ast, { Program(p) { moduleBindings = p.scope.bindings; } });
  HOST_CACHE[key] = { source, ast, moduleBindings };
  return HOST_CACHE[key];
}

/** The scope of the named hosting function inside a host AST. */
function hostFunctionScope(ast, name) {
  let scope = null;
  traverse(ast, {
    VariableDeclarator(p) {
      if (p.node.id.type === 'Identifier' && p.node.id.name === name
          && p.node.init && ['ArrowFunctionExpression', 'FunctionExpression'].includes(p.node.init.type)) {
        scope = p.get('init').scope;
      }
    },
    FunctionDeclaration(p) {
      if (p.node.id && p.node.id.name === name) scope = p.scope;
    },
  });
  return scope;
}

/** The `const <propsName> = { ... }` object in a host AST, described the same
 *  way readAppShape used to describe it. */
function propsObjectIn(ast, propsName) {
  let out = null;
  traverse(ast, {
    VariableDeclarator(p) {
      if (p.node.id.type !== 'Identifier' || p.node.id.name !== propsName) return;
      if (!p.node.init || p.node.init.type !== 'ObjectExpression') return;
      out = p.node.init.properties.map((prop) => ({
        key: prop.type === 'ObjectProperty' && prop.key.type === 'Identifier' ? prop.key.name : null,
        shorthand: prop.type === 'ObjectProperty' && prop.shorthand === true,
        valueName: prop.type === 'ObjectProperty' && prop.value.type === 'Identifier'
          ? prop.value.name
          : null,
        line: prop.loc.start.line,
      }));
    },
  });
  return out;
}

/* Everything the sections below need, per component. */
const HOSTED = Object.fromEntries(MOVED.map((m) => {
  const h = hostData(m.host);
  return [m.component, {
    hostSource: h.source,
    moduleBindings: h.moduleBindings,
    fnScope: hostFunctionScope(h.ast, m.hostFn),
    propsObject: propsObjectIn(h.ast, m.props),
  }];
}));

/** FlockAppInner's own path, kept for section 4, which is about what is still
 *  declared inside App.js's render regardless of where these three now live. */
const FLOCK_APP_INNER = (() => {
  let innerPath = null;
  traverse(APP_AST, {
    VariableDeclarator(p) {
      if (p.node.id.type === 'Identifier' && p.node.id.name === 'FlockAppInner') {
        innerPath = p.get('init');
      }
    },
  });
  return innerPath;
})();

/** The destructured parameter names of a component file's default export. */
function componentParameters(ast, name) {
  let out = null;
  traverse(ast, {
    Program(p) {
      const binding = p.scope.getBinding(name);
      if (!binding) return;
      const init = binding.path.node.init;
      if (!init || !init.params || init.params.length === 0) return;
      const first = init.params[0];
      if (first.type !== 'ObjectPattern') return;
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
  traverse(ast, { Program(p) { out = Object.keys(p.scope.globals).sort(); } });
  return out;
}

/* ── 0. the file did not scan nothing ────────────────────────────────────── */

describe('this suite is reading the code it claims to read', () => {
  it('found each hosting function and all three props objects', () => {
    // An anchor that misses returns undefined, and every loop below a missing anchor
    // iterates zero times and reports success.
    expect(FLOCK_APP_INNER).not.toBeNull();
    MOVED.forEach(({ component }) => {
      const H = HOSTED[component];
      expect(H.fnScope).not.toBeNull();
      expect(H.propsObject).not.toBeNull();
      expect(H.propsObject.length).toBeGreaterThan(0);
    });
  });

  it('each moved file is a real file with a component in it', () => {
    MOVED.forEach(({ component }) => {
      expect(FILE_SOURCES[component].length).toBeGreaterThan(500);
      expect(componentParameters(FILE_ASTS[component], component)).not.toBeNull();
    });
  });
});

/* ── 1. bound at module scope, mounted with its props ────────────────────── */

describe('the three are stable component types now', () => {
  MOVED.forEach(({ component, props }) => {
    it(`${component} is imported at its host's module scope, not declared in the render`, () => {
      // A module binding has one identity for the life of the page.
      const H = HOSTED[component];
      expect(Object.keys(H.moduleBindings)).toContain(component);
      // Compared as a list of NAMES, not as the binding object.
      expect(Object.keys(H.fnScope.bindings).filter((n) => n === component))
        .toEqual([]);
    });

    it(`${component} is mounted as an element with a spread props object`, () => {
      expect(HOSTED[component].hostSource).toContain(`<${component} {...${props}} />`);
    });
  });
});

/* ── 2. the handover is exact, and nothing in it can go stale ────────────── */

describe('what App.js hands over is exactly what the component takes', () => {
  MOVED.forEach(({ component, props }) => {
    it(`${component} declares every name ${props} passes, and no others`, () => {
      const passedNames = HOSTED[component].propsObject.map((p) => p.key).sort();
      const paramNames = componentParameters(FILE_ASTS[component], component)
        .map((p) => p.name)
        .sort();
      expect(paramNames).toEqual(passedNames);
    });

    it(`no ${component} parameter carries a default value`, () => {
      const withDefault = componentParameters(FILE_ASTS[component], component)
        .filter((p) => p.hasDefault)
        .map((p) => p.name);
      expect(withDefault).toEqual([]);
    });

    it(`every property of ${props} is object shorthand`, () => {
      const notShorthand = HOSTED[component].propsObject
        .filter((p) => !p.shorthand)
        .map((p) => `${p.key} (line ${p.line})`);
      expect(notShorthand).toEqual([]);
    });

    it(`every name in ${props} binds to something that is never reassigned`, () => {
      // A closure read a live binding.
      const H = HOSTED[component];
      const bad = [];
      for (const prop of H.propsObject) {
        const name = prop.valueName || prop.key;
        const binding = H.fnScope.getBinding(name);
        if (!binding) {
          bad.push(`${name}: no binding found in the host`);
          continue;
        }
        if (!['const', 'module', 'param'].includes(binding.kind)) {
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

const PLATFORM_GLOBALS = new Set([
  'Array', 'Blob', 'Boolean', 'Date', 'Error', 'File', 'FileReader', 'Infinity',
  'Intl', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'RegExp',
  'Set', 'String', 'Symbol', 'URL', 'URLSearchParams', 'WeakMap', 'WeakSet',
  'cancelAnimationFrame', 'clearInterval', 'clearTimeout', 'console',
  'decodeURIComponent', 'document', 'encodeURIComponent', 'fetch', 'isFinite',
  'isNaN', 'localStorage', 'navigator', 'parseFloat', 'parseInt',
  'requestAnimationFrame', 'sessionStorage', 'setInterval', 'setTimeout',
  'undefined', 'window',
]);

describe('every name a moved component reads has somewhere to come from', () => {
  MOVED.forEach(({ component }) => {
    it(`${component} reaches for no global outside the platform list`, () => {
      const stray = freeIdentifiers(FILE_ASTS[component])
        .filter((name) => !PLATFORM_GLOBALS.has(name));
      expect(stray).toEqual([]);
    });

    it(`${component} reaches no name through a string`, () => {
      // Scope analysis is blind to eval, to Function(), and to a lookup built
      // from a string.
      const src = FILE_SOURCES[component];
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toMatch(/new\s+Function\s*\(/);
      expect(src).not.toMatch(/\b(?:window|globalThis|self)\s*\[/);
    });
  });
});

/* ── 4. the general rule, over whatever is still declared in the render ──── */

/**
 * Every component whose binding lives inside `FlockAppInner` and which is MOUNTED as a
 * JSX element somewhere in that same component.
 */
function componentsDeclaredInRenderAndMounted() {
  const names = new Set();
  FLOCK_APP_INNER.traverse({
    JSXOpeningElement(p) {
      const tag = p.node.name;
      if (tag.type !== 'JSXIdentifier') return;
      if (!/^[A-Z]/.test(tag.name)) return;
      const binding = p.scope.getBinding(tag.name);
      if (!binding) return;
      let scope = binding.scope;
      while (scope) {
        if (scope.path.node === FLOCK_APP_INNER.node) { names.add(tag.name); return; }
        scope = scope.parent;
      }
    },
  });
  return [...names].sort();
}

/**
 * Every component whose binding lives inside `FlockAppInner` and which FlockAppInner
 * HANDS to a screen rather than mounting itself.
 */
function componentsHandedToAScreen() {
  const names = new Set();
  FLOCK_APP_INNER.traverse({
    VariableDeclarator(p) {
      const id = p.node.id;
      if (id.type !== 'Identifier' || !/Props$/.test(id.name)) return;
      if (!p.node.init || p.node.init.type !== 'ObjectExpression') return;
      for (const prop of p.node.init.properties) {
        if (prop.type !== 'ObjectProperty' || prop.key.type !== 'Identifier') continue;
        const name = prop.key.name;
        if (!/^[A-Z]/.test(name)) continue;
        const binding = p.scope.getBinding(name);
        if (!binding) continue;
        let scope = binding.scope;
        let insideInner = false;
        while (scope) {
          if (scope.path.node === FLOCK_APP_INNER.node) { insideInner = true; break; }
          scope = scope.parent;
        }
        if (!insideInner) continue;
        const init = binding.path.node.init;
        if (init && ['ArrowFunctionExpression', 'FunctionExpression'].includes(init.type)) {
          names.add(name);
        }
        // Bound through useCallback: one identity until its dependencies change, which is
        // the stable type the header asks for by other means.
        if (boundFunctionOf(init)) names.add(name);
      }
    },
  });
  return [...names].sort();
}

/** The function a `useCallback(fn, deps)` initialiser binds, or null. */
function boundFunctionOf(init) {
  if (!init || init.type !== 'CallExpression') return null;
  const callee = init.callee;
  const isUseCallback = (callee.type === 'Identifier' && callee.name === 'useCallback')
    || (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'React'
      && callee.property.type === 'Identifier' && callee.property.name === 'useCallback');
  const fn = init.arguments[0];
  return isUseCallback && fn && ['ArrowFunctionExpression', 'FunctionExpression'].includes(fn.type) ? fn : null;
}

/** The declaration path of a name bound anywhere inside FlockAppInner. */
function declarationInsideInner(name) {
  let found = null;
  FLOCK_APP_INNER.traverse({
    VariableDeclarator(p) {
      if (found) return;
      if (p.node.id.type === 'Identifier' && p.node.id.name === name) found = p;
    },
  });
  return found;
}

/** `SearchInputLocal` holds the typed value and a debounce timer it clears on unmount. */
const STATEFUL_CHILDREN = new Set(['SearchInputLocal', 'DialogBehavior']);
const UNCONTROLLED_FIELDS = new Set(['input', 'textarea', 'select']);

describe('nothing still declared in the render owns anything a remount destroys', () => {
  const mountedHere = componentsDeclaredInRenderAndMounted();
  const handedOver = componentsHandedToAScreen();
  const mounted = [...new Set([...mountedHere, ...handedOver])].sort();

  it('the scan found components, so the rule below is being applied to something', () => {
    // The trap this closes: a walk that matches nothing reports every rule as satisfied.
    expect(mounted.length).toBeGreaterThanOrEqual(3);
    // The JSX walk itself is proven on the tags it CAN see: capitalised components
    // FlockAppInner mounts that are bound outside it.
    let outsideTags = 0;
    FLOCK_APP_INNER.traverse({
      JSXOpeningElement(p) {
        if (p.node.name.type === 'JSXIdentifier' && /^[A-Z]/.test(p.node.name.name)) outsideTags += 1;
      },
    });
    expect(outsideTags).toBeGreaterThan(10);
    expect(mountedHere).toEqual([]);
    expect(handedOver.length).toBeGreaterThan(0);
  });

  it('none of the three fixed ones is in that set any more', () => {
    MOVED.forEach(({ component }) => expect(mounted).not.toContain(component));
  });

  mounted.forEach((name) => {
    it(`${name} holds no state, no effect and no uncontrolled field of its own`, () => {
      const decl = declarationInsideInner(name);
      expect(decl).not.toBeNull();
      const findings = [];
      // For one bound with useCallback, the function it binds: the useCallback call
      // itself is the binding, not a hook the component calls when it renders.
      const target = boundFunctionOf(decl.node.init) ? decl.get('init.arguments.0') : decl;
      target.traverse({
        CallExpression(p) {
          const callee = p.node.callee;
          const text = callee.type === 'Identifier'
            ? callee.name
            : (callee.type === 'MemberExpression'
              && callee.object.type === 'Identifier'
              && callee.object.name === 'React'
              && callee.property.type === 'Identifier'
                ? `React.${callee.property.name}`
                : '');
          if (/^(?:React\.)?use[A-Z]/.test(text)) {
            findings.push(`calls ${text} at line ${p.node.loc.start.line}`);
          }
        },
        JSXOpeningElement(p) {
          const tag = p.node.name;
          if (tag.type !== 'JSXIdentifier') return;
          if (STATEFUL_CHILDREN.has(tag.name)) {
            findings.push(`renders <${tag.name}> at line ${tag.loc.start.line}`);
            return;
          }
          if (!UNCONTROLLED_FIELDS.has(tag.name)) return;
          // A field the parent drives is safe: its value comes back from state that
          // outlives the remount.
          const controlled = p.node.attributes.some((a) => (
            a.type === 'JSXAttribute'
            && a.name.type === 'JSXIdentifier'
            && (a.name.name === 'value' || a.name.name === 'checked')
          ));
          if (!controlled) {
            findings.push(`renders an uncontrolled <${tag.name}> at line ${tag.loc.start.line}`);
          }
        },
      });
      // If this goes red, the fix is not to relax the rule.
      expect(findings).toEqual([]);
    });
  });
});

/* ── 5. the two mechanisms that made the remount visible ─────────────────── */

describe('the helpers whose correct behaviour the remount weaponised', () => {
  it('SearchInputLocal still drops its pending debounce on unmount', () => {
    // This is right, and it is why a remounting parent lost the search. Pinned
    // so a future reader does not "fix" the wrong end of it.
    const at = APP_SOURCE.indexOf('const SearchInputLocal = React.memo(');
    expect(at).toBeGreaterThan(-1);
    const body = APP_SOURCE.slice(at, at + 1600);
    expect(body.length).toBe(1600);
    expect(body).toContain('React.useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);');
  });

  it('DialogBehavior still moves focus into the sheet on mount, and never onto a text field', () => {
    // Also right, and also why a remounting sheet stole the caret.
    const at = APP_SOURCE.indexOf('const DialogBehavior = ({ onClose, label, modal = true }) => {');
    expect(at).toBeGreaterThan(-1);
    const body = APP_SOURCE.slice(at, at + 3200);
    expect(body).toContain('((first && !isTextField) ? first : node).focus({ preventScroll: true });');
    expect(body).toMatch(/first\.tagName === 'TEXTAREA'/);
    expect(body).toMatch(/first\.tagName === 'INPUT'/);
  });

  it('the New Message sheet receives both of them as props', () => {
    // The two are module scope in App.js and are not exported, so the sheet
    // reads them the way AddFriends does.
    const params = componentParameters(FILE_ASTS.NewDmModal, 'NewDmModal').map((p) => p.name);
    expect(params).toContain('SearchInputLocal');
    expect(params).toContain('DialogBehavior');
  });
});

/* ── 6. Edit Profile can now finish a save ───────────────────────────────── */

describe('the save that could never report itself', () => {
  const form = FILE_SOURCES.EditProfileForm;

  it('the form seeds its own state from props and keeps it in the component', () => {
    // Local state is the whole point: it survives a parent render now, which
    // is what stops the typing being erased.
    expect(form).toContain('const [editName, setEditName] = React.useState(profileName);');
    expect(form).toContain('const [editBio, setEditBio] = React.useState(profileBio);');
    expect(form).toContain("const [editSuccess, setEditSuccess] = React.useState('');");
  });

  it('the success message is set after the write and rendered from that state', () => {
    const at = form.indexOf('const handleSaveProfile = async () => {');
    expect(at).toBeGreaterThan(-1);
    const save = form.slice(at, form.indexOf('const pwFieldStyle', at));
    expect(save.length).toBeGreaterThan(1000);
    const setName = save.indexOf('setProfileName(data.user.name);');
    const setSuccess = save.indexOf("setEditSuccess('Profile updated successfully!');");
    expect(setName).toBeGreaterThan(-1);
    expect(setSuccess).toBeGreaterThan(setName);
    expect(form).toContain('{editSuccess && (');
  });
});
