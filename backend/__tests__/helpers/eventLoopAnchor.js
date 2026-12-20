'use strict';
// Hold the event loop open across an await that only an UNREF'D timer will end.

/**
 * Await `fn()` with the event loop held open, so an unref'd timer inside the code under
 * test can still be the thing that settles it.
 */
async function withEventLoopHeldOpen(fn) {
  const anchor = setInterval(() => {}, 60000);
  try {
    return await fn();
  } finally {
    clearInterval(anchor);
  }
}

module.exports = { withEventLoopHeldOpen };
