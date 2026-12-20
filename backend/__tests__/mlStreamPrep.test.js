// Nothing about that may change a number.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const TRAIN_DIR = path.join(__dirname, '..', 'scripts', 'ml', 'train');

const PY = (() => {
  for (const bin of ['python', 'python3']) {
    const probe = spawnSync(bin, ['-c', 'import pandas, numpy'], { encoding: 'utf8' });
    if (probe.status === 0) return bin;
  }
  return null;
})();

// spawnSync blocks the event loop, so the test's own timeout cannot fire while
// it runs: the child gets its own, and the test a minute more to report it.
const RUN_MS = 600000;

test('test_stream_prep.py passes: the streamed preparation equals the in-memory one',
  { skip: PY ? false : 'python with pandas not available', timeout: RUN_MS + 60000 }, (t) => {
    const r = spawnSync(PY, ['test_stream_prep.py'], {
      cwd: TRAIN_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: RUN_MS,
    });
    const stdout = r.stdout || '';
    assert.equal(r.status, 0, [
      `status ${r.status}, signal ${r.signal}${r.error ? `, error ${r.error.message}` : ''}`,
      stdout, (r.stderr || '').slice(-4000)].join('\n'));
    for (const line of stdout.match(/^SKIP .*$/gm) || []) t.diagnostic(line);
    const summary = stdout.match(/(\d+)\/(\d+) passed/);
    assert.ok(summary, stdout);
    assert.equal(summary[1], summary[2]);
    assert.ok(Number(summary[2]) >= 12, `only ${summary[2]} checks ran`);
  });
