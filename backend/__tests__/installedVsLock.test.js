'use strict';
// tools/hooks/installed-vs-lock.js: the push hook refuses when node_modules is not the lockfile's.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'tools', 'hooks', 'installed-vs-lock.js');

function check(packages, installed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-installed-'));
  try {
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages: { '': { name: 'x' }, ...packages } }));
    for (const [key, version] of Object.entries(installed)) {
      fs.mkdirSync(path.join(dir, key), { recursive: true });
      fs.writeFileSync(path.join(dir, key, 'package.json'), JSON.stringify({ version }));
    }
    const run = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
    return { code: run.status, said: run.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const A = 'node_modules/a';

test('it passes when the disk holds what the lockfile lists', () => {
  const listed = { [A]: { version: '1.2.3' }, 'node_modules/other-system': { version: '9.0.0', optional: true } };
  assert.deepStrictEqual(check(listed, { [A]: '1.2.3' }), { code: 0, said: '' });
});

test('an older package on disk, or none at all, is refused by name', () => {
  const old = check({ [A]: { version: '1.2.4' } }, { [A]: '1.2.3' });
  assert.strictEqual(old.code, 1);
  assert.match(old.said, /node_modules\/a is 1\.2\.3, the lockfile says 1\.2\.4/);
  const none = check({ [A]: { version: '1.2.4' } }, {});
  assert.strictEqual(none.code, 1);
  assert.match(none.said, /node_modules\/a is not installed/);
});
