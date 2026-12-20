'use strict';
// THE RULE. EPERM, EBUSY and ENOTEMPTY mean the directory is still held. They
// print one warning and leave the directory to sweepOrphans.js, which removes
// stale flock-<name>-pg-* directories from the temp folder when the next
// `npm test` starts. Any other error still throws: it means the hook itself is
// wrong (a bad path, a bad argument), and a busy machine does not explain it.
const fs = require('node:fs');

const STILL_HELD = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY']);

/** Remove a suite's embedded-Postgres data directory. */
function removeTempDir(dir, label) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (err) {
    if (!STILL_HELD.has(err && err.code)) throw err;
    console.warn(`[${label}] temp data directory left for the sweep: ${err.code}`);
  }
}

module.exports = { removeTempDir };
