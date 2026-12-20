// The imports frontend/src/services/socket.js needs, for a backend suite that runs the
// real client module in node.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CLIENT_DIR = path.join(__dirname, '..', '..', '..', 'frontend', 'src');
const SOCKET_FILE = path.join(CLIENT_DIR, 'services', 'socket.js');

// The names a module imports, from `import { a, b as c } from '...'` lines.
function importedNames(src, file) {
  const names = [];
  for (const m of src.matchAll(/^import\s+([\s\S]*?)\s+from\s+'[^']*';/gm)) {
    const clause = m[1].trim();
    assert.ok(/^\{[\s\S]*\}$/.test(clause),
      `${file} has an import this loader cannot bind (${clause}); only named imports are supported`);
    for (const part of clause.slice(1, -1).split(',')) {
      const spec = part.trim();
      if (!spec) continue;
      const local = spec.split(/\s+as\s+/).pop().trim();
      names.push(local);
    }
  }
  return names;
}

// Evaluate an import-free ESM module and return the named bindings.
function loadPureModule(rel, wanted) {
  const src = fs.readFileSync(path.join(CLIENT_DIR, rel), 'utf8');
  assert.deepStrictEqual(importedNames(src, rel), [],
    `${rel} gained an import, so it can no longer be loaded on its own here`);
  const body = src.replace(/^export /gm, '');
  return new Function(`${body}\nreturn { ${wanted.join(', ')} };`)();
}

function clientSocketImports({ io, getToken, BASE_URL }) {
  const src = fs.readFileSync(SOCKET_FILE, 'utf8');
  const { travelFields } = loadPureModule(path.join('lib', 'travel.js'), ['travelFields']);
  const { sameSignIn } = loadPureModule(path.join('lib', 'sessionIdentity.js'), ['sameSignIn']);
  const { dropGooglePhotoLinks } = loadPureModule(path.join('lib', 'avatarImage.js'), ['dropGooglePhotoLinks']);
  const { noteChange } = loadPureModule(path.join('lib', 'readUntilQuiet.js'), ['noteChange']);
  const provided = {
    io,
    getToken,
    BASE_URL,
    storedSessionIsThisTabs: () => true,
    travelFields,
    sameSignIn,
    dropGooglePhotoLinks,
    noteChange,
  };
  const needed = importedNames(src, 'services/socket.js');
  const missing = needed.filter((n) => !(n in provided));
  assert.deepStrictEqual(missing, [],
    `services/socket.js imports ${missing.join(', ')}, which __tests__/helpers/clientSocketImports.js does not provide`);
  return { names: needed, values: needed.map((n) => provided[n]) };
}

module.exports = { clientSocketImports, importedNames };
