/** iOS FOCUS-ZOOM FLOOR — every focusable text control computes to >= 16px. */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const ROOT = path.join(SRC, '..');
const INDEX_CSS = path.join(SRC, 'index.css');
const INDEX_HTML = path.join(ROOT, 'public', 'index.html');

const MIN = 16;

const readFile = (p) => fs.readFileSync(p, 'utf8');

/* ── walking the tree ─────────────────────────────────────────────────── */

function collect(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
      collect(p, out);
    } else if (/\.(js|jsx|css)$/.test(entry.name)) {
      out.push(p);
    }
  }
  return out;
}

const ALL_FILES = collect(SRC);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

/* Strip /* *\/ comments so a size quoted inside prose is never read as a rule.
   The 16px FLOOR block in index.css talks about 12px and 15px in English. */
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/* Every innermost `selector { body }` pair. Good enough for flat rule sets and
   for rules nested one level inside @media, which is all this repo has. */
function rules(css) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const selector = m[1].replace(/\s+/g, ' ').trim();
    if (!selector || selector.startsWith('@')) continue;
    out.push({ selector, body: m[2] });
  }
  return out;
}

const declaration = (body, prop) => {
  const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i'));
  return m ? m[1].trim() : null;
};

const px = (value) => {
  const m = String(value).match(/^(-?\d+(?:\.\d+)?)px$/);
  return m ? parseFloat(m[1]) : null;
};

/* ── specificity ──────────────────────────────────────────────────────── */

/** (ids, classes, types) for one compound/complex selector. */
function specificity(selector) {
  let s = selector.trim();
  let ids = 0;
  let classes = 0;
  let types = 0;

  // :not(...) / :is(...) — take the argument's specificity (single-arg here).
  s = s.replace(/:(?:not|is)\(([^()]*)\)/g, (_, inner) => {
    const [i, c, t] = specificity(inner);
    ids += i;
    classes += c;
    types += t;
    return ' ';
  });
  // :where() contributes nothing.
  s = s.replace(/:where\([^()]*\)/g, ' ');

  ids += (s.match(/#[\w-]+/g) || []).length;
  s = s.replace(/#[\w-]+/g, ' ');

  classes += (s.match(/\[[^\]]*\]/g) || []).length; // attribute selectors
  s = s.replace(/\[[^\]]*\]/g, ' ');

  // Pseudo-elements count as types; remaining pseudo-classes as classes.
  const pseudoEls = s.match(/::[\w-]+/g) || [];
  types += pseudoEls.length;
  s = s.replace(/::[\w-]+/g, ' ');

  classes += (s.match(/:[\w-]+/g) || []).length;
  s = s.replace(/:[\w-]+/g, ' ');

  classes += (s.match(/\.[\w-]+/g) || []).length;
  s = s.replace(/\.[\w-]+/g, ' ');

  types += (s.match(/(^|[\s>+~])([a-zA-Z][\w-]*)/g) || []).length;

  return [ids, classes, types];
}

const spec = (selectorList) =>
  selectorList
    .split(',')
    .map((s) => specificity(s))
    .reduce((a, b) => (cmpSpec(b, a) > 0 ? b : a), [0, 0, 0]);

function cmpSpec(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/* ── the control surface ──────────────────────────────────────────────── */

const CONTROL_TAGS = ['input', 'textarea', 'select'];

/** Does this selector list target a focusable text control? */
const targetsControl = (selectorList) =>
  selectorList
    .split(',')
    .some((s) =>
      /(^|[\s>+~])(input|textarea|select)\b/i.test(s.trim()) ||
      /\[contenteditable/i.test(s)
    );

/** Selectors that carry no tag name but are applied to a control in JSX. */
function controlClassNames() {
  const names = new Set();
  for (const file of ALL_FILES) {
    if (!/\.jsx?$/.test(file)) continue;
    for (const tag of controlTags(readFile(file))) {
      const m = tag.text.match(/className\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*"([^"]*)"|\{\s*'([^']*)')/);
      const raw = m && (m[1] || m[2] || m[3] || m[4]);
      if (raw) raw.split(/\s+/).filter(Boolean).forEach((n) => names.add(n));
    }
  }
  return names;
}

/** Every <input>/<textarea>/<select> opening tag in a JS source, with line no. */
function controlTags(source) {
  const out = [];
  const re = /<(input|textarea|select|SearchInputLocal)\b/g;
  let m;
  while ((m = re.exec(source))) {
    // Walk to the '>' that closes the tag, ignoring any inside JSX braces.
    let depth = 0;
    let end = -1;
    for (let j = m.index; j < source.length; j += 1) {
      const c = source[j];
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '>' && depth === 0) {
        end = j;
        break;
      }
    }
    out.push({
      tag: m[1],
      line: source.slice(0, m.index).split('\n').length,
      text: source.slice(m.index, end < 0 ? m.index + 400 : end + 1),
    });
  }
  return out;
}

/* Rules from real .css files AND from the <style>{`...`}</style> template
   literals this app keeps in JS (AuthShell's .auth-field lives in one). */
function allStyleRules() {
  const out = [];
  for (const file of ALL_FILES) {
    const source = readFile(file);
    if (file.endsWith('.css')) {
      for (const r of rules(stripComments(source))) out.push({ file, ...r });
      continue;
    }
    for (const m of source.matchAll(/<style>\{`([\s\S]*?)`\}<\/style>/g)) {
      // Template placeholders would break brace matching; neutralise them.
      const css = stripComments(m[1]).replace(/\$\{[^}]*\}/g, 'X');
      for (const r of rules(css)) out.push({ file, ...r });
    }
  }
  return out;
}

/* Known outstanding — sub-16px sizes on controls that this agent does not own and could
   not edit. */
const KNOWN_OUTSTANDING = [
  // A deleted file cannot have a font size, and the assertion below that every entry
  // names a file that EXISTS would have gone red on the deletion.
];

const isKnown = (file) => KNOWN_OUTSTANDING.some((k) => rel(file) === k.file);


describe('viewport meta does not trade pinch zoom for a fix it cannot deliver', () => {
  const html = readFile(INDEX_HTML);
  const viewport = (html.match(/<meta\s+name="viewport"[^>]*>/i) || [])[0];

  it('declares a viewport', () => {
    expect(viewport).toBeTruthy();
  });

  it('never sets user-scalable=no or maximum-scale', () => {
    // Both fail WCAG 1.4.4 (Resize Text), and Safari has ignored them for FOCUS zoom
    // since iOS 10 — so they break the working thing and do not fix the broken one.
    expect(viewport).not.toMatch(/user-scalable/i);
    expect(viewport).not.toMatch(/maximum-scale/i);
    expect(viewport).not.toMatch(/minimum-scale/i);
  });

  it('keeps viewport-fit=cover (the safe-area contract depends on it)', () => {
    expect(viewport).toMatch(/viewport-fit\s*=\s*cover/i);
  });
});


describe('index.css re-scopes the sub-16px type roles on form controls', () => {
  const css = stripComments(readFile(INDEX_CSS));
  const controlRules = rules(css).filter((r) => targetsControl(r.selector));

  const tokenRule = controlRules.find((r) => /--t-body\s*:/.test(r.body));

  it('a control-scoped rule redefines the type tokens', () => {
    expect(tokenRule).toBeTruthy();
    for (const tag of CONTROL_TAGS) {
      expect(tokenRule.selector).toMatch(new RegExp(`(^|[\\s,>+~])${tag}\\b`));
    }
  });

  it.each(['--t-body', '--t-label', '--t-meta', '--t-micro'])(
    '%s is at least 16px on a control',
    (token) => {
      const value = px(declaration(tokenRule.body, token));
      expect(value).not.toBeNull();
      expect(value).toBeGreaterThanOrEqual(MIN);
    }
  );

  it('leaves --t-display and --t-title alone so larger fields stay larger', () => {
    // A control that asked for 19px should get 19px, not be flattened to 16.
    expect(declaration(tokenRule.body, '--t-display')).toBeNull();
    expect(declaration(tokenRule.body, '--t-title')).toBeNull();
  });

  it('the page-level roles are untouched — this is a control-only override', () => {
    // The type scale is the design; only its use on fields is overridden.
    const rootRule = rules(css).find(
      (r) => r.selector === ':root' && /--t-body\s*:/.test(r.body)
    );
    expect(px(declaration(rootRule.body, '--t-body'))).toBe(15);
    expect(px(declaration(rootRule.body, '--t-meta'))).toBe(12);
  });
});


describe('index.css floors font-size on controls that declare no size', () => {
  const css = stripComments(readFile(INDEX_CSS));
  const floorRule = rules(css).find(
    (r) => targetsControl(r.selector) && px(declaration(r.body, 'font-size')) !== null
  );

  it('exists and is at least 16px', () => {
    expect(floorRule).toBeTruthy();
    expect(px(declaration(floorRule.body, 'font-size'))).toBeGreaterThanOrEqual(MIN);
  });

  it('covers input, textarea and select', () => {
    for (const tag of CONTROL_TAGS) {
      expect(floorRule.selector).toMatch(new RegExp(`(^|[\\s,>+~])${tag}\\b`));
    }
  });

  it('exempts the control types that never trigger focus zoom', () => {
    // Forcing 16px onto a range slider or a hidden file picker changes paint for no
    // benefit — neither can zoom the viewport.
    for (const type of ['checkbox', 'radio', 'file', 'color', 'range']) {
      expect(floorRule.selector).toContain(`:not([type="${type}"])`);
    }
  });

  it('outranks a single-class rule — the :not() chain is load-bearing', () => {
    // SOURCE-DERIVED, not observed: specificity is computed by this file.
    const floor = spec(floorRule.selector);
    expect(cmpSpec(floor, [0, 1, 0])).toBeGreaterThan(0);
    expect(cmpSpec(floor, [0, 1, 1])).toBeGreaterThan(0);
  });

  it('self-check: the specificity counter agrees with hand-computed values', () => {
    // If this counter is wrong, the assertion above passes for the wrong
    // reason. These are worked out by hand against CSS Selectors L4.
    expect(specificity('input')).toEqual([0, 0, 1]);
    expect(specificity('.lpd-input')).toEqual([0, 1, 0]);
    expect(specificity('.lp-form input')).toEqual([0, 1, 1]);
    expect(specificity('input:not([type="range"])')).toEqual([0, 1, 1]);
    expect(specificity('#a .b input')).toEqual([1, 1, 1]);
    expect(specificity(':where(.x) input')).toEqual([0, 0, 1]);
  });

  it('is declared after @tailwind base, which sets font-size:100% on controls', () => {
    // Equal specificity with preflight's `input,select,textarea{font-size:100%}`,
    // so source order decides. SOURCE SCAN: index positions in the file.
    const raw = readFile(INDEX_CSS);
    expect(raw.indexOf('@tailwind base')).toBeGreaterThanOrEqual(0);
    expect(raw.indexOf(floorRule.selector.split(',')[0].trim())).toBeGreaterThan(
      raw.indexOf('@tailwind base')
    );
  });
});


describe('every var(--t-*) field in the app resolves to at least 16px', () => {
  const css = stripComments(readFile(INDEX_CSS));
  const tokenRule = rules(css).find(
    (r) => targetsControl(r.selector) && /--t-body\s*:/.test(r.body)
  );
  const rootRule = rules(css).find(
    (r) => r.selector === ':root' && /--t-body\s*:/.test(r.body)
  );

  /* Token values as they compute on a control: the control-scoped rule wins,
     otherwise the :root value is inherited. */
  const onControl = (token) => {
    const scoped = px(declaration(tokenRule.body, token));
    return scoped !== null ? scoped : px(declaration(rootRule.body, token));
  };

  const fields = [];
  for (const file of ALL_FILES) {
    if (!/\.jsx?$/.test(file)) continue;
    const source = readFile(file);
    for (const t of controlTags(source)) {
      const m = t.text.match(/fontSize\s*:\s*'var\(\s*(--t-[\w-]+)\s*\)'/);
      if (m) fields.push({ file, line: t.line, tag: t.tag, token: m[1], text: t.text });
    }
  }

  it('found the token-driven fields (guards against a broken scan)', () => {
    // If the scanner silently matches nothing, every assertion below is
    // vacuous. App.js alone carries well over a dozen of these.
    expect(fields.length).toBeGreaterThan(12);
  });

  it('resolves each one to >= 16px', () => {
    const under = fields
      .map((f) => ({ ...f, size: onControl(f.token) }))
      .filter((f) => !(f.size >= MIN));
    expect(
      under.map((f) => `${rel(f.file)}:${f.line} <${f.tag}> ${f.token} -> ${f.size}px`)
    ).toEqual([]);
  });

  it('the Birdie composer specifically — the field the bug was reported on', () => {
    const birdie = fields.find((f) => /aria-label="Ask Birdie"/.test(f.text));
    expect(birdie).toBeTruthy();
    expect(birdie.token).toBe('--t-body');
    expect(onControl(birdie.token)).toBeGreaterThanOrEqual(MIN);
  });
});


describe('no stylesheet rule puts a focusable control under 16px', () => {
  const classNames = controlClassNames();

  const offenders = allStyleRules()
    .filter((r) => {
      if (!/font-size/i.test(r.body)) return false;
      if (r.selector.split(',').every((s) => /::placeholder\s*$/.test(s.trim()))) return false;
      const hitsControl =
        targetsControl(r.selector) ||
        r.selector
          .split(',')
          .some((s) =>
            (s.match(/\.([\w-]+)/g) || []).some((c) => classNames.has(c.slice(1)))
          );
      return hitsControl;
    })
    .map((r) => ({ ...r, size: px(declaration(r.body, 'font-size')) }))
    .filter((r) => r.size !== null && r.size < MIN);

  it('SOURCE SCAN: any rule under 16px is either fixed or a known handoff', () => {
    const unexpected = offenders.filter((o) => !isKnown(o.file));
    expect(
      unexpected.map((o) => `${rel(o.file)}  ${o.selector}  ${o.size}px`)
    ).toEqual([]);
  });

  it('found rules to check (guards against a scan that matches nothing)', () => {
    const scanned = allStyleRules().filter((r) => targetsControl(r.selector));
    expect(scanned.length).toBeGreaterThan(0);
  });
});

describe('no inline style puts a focusable control under 16px', () => {
  const offenders = [];
  for (const file of ALL_FILES) {
    if (!/\.jsx?$/.test(file)) continue;
    const source = readFile(file);
    for (const t of controlTags(source)) {
      // A range/file/checkbox/radio control cannot zoom the viewport.
      if (/type\s*=\s*["'](range|file|checkbox|radio|color|submit|button)["']/.test(t.text)) continue;
      for (const m of t.text.matchAll(/fontSize\s*:\s*['"](\d+(?:\.\d+)?)px['"]/g)) {
        const size = parseFloat(m[1]);
        if (size < MIN) offenders.push({ file, line: t.line, tag: t.tag, size });
      }
    }
  }

  it('SOURCE SCAN: any literal px under 16px is a known handoff', () => {
    const unexpected = offenders.filter((o) => !isKnown(o.file));
    expect(
      unexpected.map((o) => `${rel(o.file)}:${o.line} <${o.tag}> ${o.size}px`)
    ).toEqual([]);
  });
});


describe('the known-outstanding list stays meaningful', () => {
  it('every entry names a file that exists', () => {
    for (const k of KNOWN_OUTSTANDING) {
      expect(fs.existsSync(path.join(ROOT, k.file))).toBe(true);
    }
  });

  it('every entry carries a concrete one-line fix', () => {
    for (const k of KNOWN_OUTSTANDING) {
      expect(k.fix.length).toBeGreaterThan(10);
    }
  });

  it('nothing is left that the floor cannot reach', () => {
    const unreachable = KNOWN_OUTSTANDING.filter((k) => !k.reachedByFloor);
    expect(unreachable.map((k) => k.file)).toEqual([]);
  });
});
