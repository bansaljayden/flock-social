// The app says "Sign in" and "Sign out": the sign-in button, every session message App.js
// shows after one ends, "Sign out everywhere".

const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const FRONTEND = path.resolve(__dirname, '..', '..');
const REPO = path.resolve(FRONTEND, '..');

const PARSE_OPTIONS = {
  sourceType: 'unambiguous',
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
    if (!entry.name.endsWith('.js') || entry.name.endsWith('.test.js')) continue;
    out.push(path.join(dir, entry.name));
  }
  return out;
}

const relative = (file) => path.relative(REPO, file).split(path.sep).join('/');

function copyIn(file) {
  const ast = parser.parse(fs.readFileSync(file, 'utf8'), PARSE_OPTIONS);
  const out = [];
  traverse(ast, {
    StringLiteral(p) { out.push({ line: p.node.loc.start.line, value: p.node.value }); },
    JSXText(p) { out.push({ line: p.node.loc.start.line, value: p.node.value }); },
    TemplateElement(p) {
      const v = p.node.value.cooked != null ? p.node.value.cooked : p.node.value.raw;
      out.push({ line: p.node.loc.start.line, value: v });
    },
  });
  return out;
}

const FILES = [
  ...['src', 'api', 'public'].flatMap((root) => listSourceFiles(path.join(FRONTEND, root))),
  path.join(REPO, 'backend', 'routes', 'auth.js'),
  path.join(REPO, 'backend', 'routes', 'safety.js'),
];
const COPY = FILES.flatMap((file) => copyIn(file).map((s) => ({ ...s, file: relative(file) })));

// "Log in", "log out", "Logged out", "log-in".
const LOG_VERB = /\blog(ged)?[ -](in|out)\b/i;

describe('the sweep is reading the app', () => {
  test('it sees real copy, so a clean result is not an empty read', () => {
    const values = COPY.map((s) => s.value.trim());
    expect(values.includes('Sign out everywhere')).toBe(true);
    expect(values.some((v) => /Trusted contacts/.test(v))).toBe(true);
    expect(COPY.length).toBeGreaterThan(20000);
  });
});

describe('sign in and sign out, everywhere', () => {
  test('no user-visible string says log in or log out', () => {
    const hits = COPY
      .filter((s) => LOG_VERB.test(s.value))
      .map((s) => `${s.file}:${s.line} ${JSON.stringify(s.value.trim().slice(0, 100))}`);
    expect(hits).toEqual([]);
  });
});

describe('the Safety screen has one name for its list', () => {
  test('no string sends anyone to "Safety settings" or calls the list "Emergency Contacts"', () => {
    const hits = COPY
      .filter((s) => /Safety settings|Emergency Contacts/.test(s.value))
      .map((s) => `${s.file}:${s.line} ${JSON.stringify(s.value.trim().slice(0, 100))}`);
    expect(hits).toEqual([]);
  });

  test('nothing a person reads sends them to a Safety row or screen that is no longer there', () => {
    const hits = COPY
      .filter((s) => /\bthen Safety\b|\bthe Safety screen\b/.test(s.value))
      .map((s) => `${s.file}:${s.line} ${JSON.stringify(s.value.trim().slice(0, 100))}`);
    expect(hits).toEqual([]);
    const said = COPY.filter((s) => /under You, then SOS and safety\./.test(s.value)).map((s) => s.file);
    expect(said.filter((f) => f === 'frontend/src/App.js')).toHaveLength(2);
    expect(said.filter((f) => f === 'backend/routes/safety.js')).toHaveLength(2);
    expect(COPY.filter((s) => /the SOS and safety screen/.test(s.value)).map((s) => s.file).sort())
      .toEqual(['frontend/api/marketing-page.js', 'frontend/api/marketing-page.js', 'frontend/src/website/PrivacyPolicy.js', 'frontend/src/website/PrivacyPolicy.js']);
  });
});

// The Maestro flows under frontend/.maestro find controls by their visible label, and no
// other test reads them.

const MAESTRO = path.join(FRONTEND, '.maestro');

function listFlows(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { listFlows(path.join(dir, entry.name), out); continue; }
    if (entry.name.endsWith('.yaml')) out.push(path.join(dir, entry.name));
  }
  return out;
}

// The quoted selector on each command line that finds something by its label.
// Comment lines are skipped; they are where old labels are quoted on purpose.
const SELECTOR_LINE = /^\s*(?:-\s*)?(tapOn|text|element|visible|notVisible|assertVisible|assertNotVisible):\s*"((?:[^"\\]|\\.)*)"/;

function selectorsIn(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line, i) => {
    if (/^\s*#/.test(line)) return [];
    const m = line.match(SELECTOR_LINE);
    if (!m) return [];
    return [{
      file: path.relative(MAESTRO, file).split(path.sep).join('/'),
      line: i + 1,
      key: m[1],
      value: m[2].replace(/\\(.)/g, '$1'),
    }];
  });
}

const asMaestro = (selector) => new RegExp(`^(?:${selector})$`, 'i');
const FLOWS = listFlows(MAESTRO);
const APP_COPY = COPY
  .filter((s) => s.file.startsWith('frontend/src/'))
  .map((s) => s.value.replace(/\s+/g, ' ').trim())
  .filter(Boolean);

describe('the review recording taps the words the app shows', () => {
  test('it found the flows and the sign-out part', () => {
    const names = FLOWS.map((f) => path.relative(MAESTRO, f).split(path.sep).join('/'));
    expect(names).toEqual(expect.arrayContaining([
      'apple-2-1.yaml',
      'apple-2-1-cleanup.yaml',
      'parts/login.yaml',
      'parts/logout.yaml',
      'parts/signup-to-login.yaml',
    ]));
    expect(FLOWS.flatMap(selectorsIn).length).toBeGreaterThan(100);
  });

  test('no selector in any flow says log in or log out', () => {
    const hits = FLOWS.flatMap(selectorsIn)
      .filter((s) => LOG_VERB.test(s.value))
      .map((s) => `${s.file}:${s.line} ${JSON.stringify(s.value)}`);
    expect(hits).toEqual([]);
  });

  test('parts/logout.yaml scrolls to and taps the You tab\'s "Sign out", and only that', () => {
    const logout = selectorsIn(path.join(MAESTRO, 'parts', 'logout.yaml'));
    const scroll = logout.filter((s) => s.key === 'element');
    const tap = logout.filter((s) => s.key === 'tapOn' && /sign/i.test(s.value));
    expect(scroll.map((s) => s.value)).toEqual(['Sign out']);
    expect(tap.map((s) => s.value)).toEqual(['Sign out']);

    const settings = copyIn(path.join(FRONTEND, 'src', 'screens', 'ProfileSettings.js'))
      .map((s) => s.value.replace(/\s+/g, ' ').trim());
    // "Sign out everywhere" sits directly above and revokes every session the
    // account has; the recording must not be able to land on it.
    expect(settings).toContain('Sign out everywhere');
    for (const s of [...scroll, ...tap]) {
      const matched = [...new Set(settings.filter((v) => asMaestro(s.value).test(v)))];
      expect(matched).toEqual(['Sign out']);
    }
  });

  test('every label the sign-in and sign-out parts wait for or tap exists in the app', () => {
    // The iOS permission alerts are drawn by the system, not by this app.
    const SYSTEM = new Set(['Allow While Using App|Allow Once', 'Allow']);
    const parts = ['logout.yaml', 'login.yaml', 'signup-to-login.yaml'];
    const missing = parts
      .flatMap((p) => selectorsIn(path.join(MAESTRO, 'parts', p)))
      // A selector built from a flow variable is the account's own address,
      // typed by the flow, not a label.
      .filter((s) => !SYSTEM.has(s.value) && !/\$\{/.test(s.value))
      .filter((s) => !APP_COPY.some((v) => asMaestro(s.value).test(v)))
      .map((s) => `${s.file}:${s.line} ${JSON.stringify(s.value)}`);
    expect(missing).toEqual([]);
  });
});
